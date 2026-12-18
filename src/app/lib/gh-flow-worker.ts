import type { ParsedGrasshopper } from "parser/src/types";
import type {
	DiffComparisonResolution,
	DiffMatchMode,
} from "../duckerweb/gh-diff";
import type {
	DuckerwebWorkerImportResult,
	FlowResult,
	GhFlowWorkerRequest,
	GhFlowWorkerResponse,
	GhFlowWorkerResultMap,
	GhFlowWorkerTaskPayload,
	MetricsAndFlowResult,
	ScriptMetrics,
} from "./gh-flow-worker-tasks";

export type {
	DuckerwebWorkerImportResult,
	FlowResult,
	MetricsAndFlowResult,
	ScriptMetrics,
};

export interface WorkerLike {
	postMessage(message: GhFlowWorkerRequest): void;
	terminate(): void;
	addEventListener(
		type: "message",
		listener: (event: { data: GhFlowWorkerResponse }) => void
	): void;
	addEventListener(
		type: "error",
		listener: (event: { message?: string; error?: unknown }) => void
	): void;
	addEventListener(type: "messageerror", listener: () => void): void;
}

export type WorkerFactory = () => WorkerLike;

export type TaskFallback = <T extends GhFlowWorkerTaskPayload>(
	payload: T
) => Promise<GhFlowWorkerResultMap[T["type"]]>;

export function createWorkerAbortError(): DOMException {
	return new DOMException("Worker task cancelled", "AbortError");
}

export function isWorkerAbortError(error: unknown): boolean {
	return (
		(error instanceof DOMException || error instanceof Error) &&
		error.name === "AbortError"
	);
}

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

async function defaultFallback<T extends GhFlowWorkerTaskPayload>(
	payload: T
): Promise<GhFlowWorkerResultMap[T["type"]]> {
	const { executeGhFlowWorkerTaskAsync } =
		await import("./gh-flow-worker-tasks");
	return executeGhFlowWorkerTaskAsync(payload);
}

function defaultWorkerFactory(): WorkerLike | null {
	if (typeof Worker === "undefined") return null;
	return new Worker(new URL("./gh-flow.worker.ts", import.meta.url), {
		type: "module",
	}) as unknown as WorkerLike;
}

type PendingJob = {
	retry: () => void;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
	cleanupAbort?: () => void;
};

export interface GhFlowWorkerLaneOptions {
	createWorker?: () => WorkerLike | null;
	fallback?: TaskFallback;
	idleTimeoutMs?: number;
}

/**
 * Manages a single reusable Web Worker lane with request-ID correlation,
 * AbortSignal cancellation (terminating the worker when no non-aborted work
 * remains so stale parses stop immediately), crash recovery, and an async
 * main-thread fallback when Web Workers are unavailable.
 */
export class GhFlowWorkerLane {
	private worker: WorkerLike | null = null;
	private nextRequestId = 1;
	private pending = new Map<number, PendingJob>();
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly createWorker: () => WorkerLike | null;
	private readonly fallback: TaskFallback;
	private readonly idleTimeoutMs: number;

	constructor(options: GhFlowWorkerLaneOptions = {}) {
		this.createWorker = options.createWorker ?? defaultWorkerFactory;
		this.fallback = options.fallback ?? defaultFallback;
		this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
	}

	run<T extends GhFlowWorkerTaskPayload>(
		payload: T,
		signal?: AbortSignal
	): Promise<GhFlowWorkerResultMap[T["type"]]> {
		if (signal?.aborted) {
			return Promise.reject(createWorkerAbortError());
		}

		const worker = this.ensureWorker();
		if (!worker) {
			return this.runFallback(payload, signal);
		}

		this.clearIdleTimer();

		const id = this.nextRequestId++;
		return new Promise<GhFlowWorkerResultMap[T["type"]]>((resolve, reject) => {
			let cleanupAbort: (() => void) | undefined;
			if (signal) {
				const onAbort = () => {
					const job = this.pending.get(id);
					if (!job) return;
					this.pending.delete(id);
					job.cleanupAbort?.();
					reject(createWorkerAbortError());
					// Stop burning CPU on stale XML parses if no other job needs this worker.
					if (this.pending.size === 0) {
						this.disposeWorker();
					}
				};
				signal.addEventListener("abort", onAbort, { once: true });
				cleanupAbort = () => signal.removeEventListener("abort", onAbort);
			}

			this.pending.set(id, {
				retry: () => {
					void this.runFallback(payload, signal).then(resolve, reject);
				},
				resolve: resolve as (value: unknown) => void,
				reject,
				cleanupAbort,
			});

			try {
				worker.postMessage({ ...payload, id });
			} catch (error) {
				this.pending.delete(id);
				cleanupAbort?.();
				if (!this.pending.size) this.disposeWorker();
				reject(
					error instanceof Error
						? error
						: new Error("Failed to dispatch worker task")
				);
			}
		});
	}

	dispose(): void {
		this.clearIdleTimer();
		const jobs = Array.from(this.pending.values());
		this.pending.clear();
		this.disposeWorker();
		for (const job of jobs) {
			job.cleanupAbort?.();
			job.reject(createWorkerAbortError());
		}
	}

	private async runFallback<T extends GhFlowWorkerTaskPayload>(
		payload: T,
		signal?: AbortSignal
	): Promise<GhFlowWorkerResultMap[T["type"]]> {
		if (signal?.aborted) {
			throw createWorkerAbortError();
		}
		const result = await this.fallback(payload);
		if (signal?.aborted) {
			throw createWorkerAbortError();
		}
		return result;
	}

	private ensureWorker(): WorkerLike | null {
		if (this.worker) return this.worker;

		let created: WorkerLike | null = null;
		try {
			created = this.createWorker();
		} catch {
			return null;
		}
		if (!created) return null;

		let started = false;
		created.addEventListener("message", (event) => {
			if (this.worker !== created) return;
			started = true;
			const response = event.data;
			if (!response || typeof response.id !== "number") return;

			const job = this.pending.get(response.id);
			if (!job) return;

			this.pending.delete(response.id);
			job.cleanupAbort?.();

			if (response.ok) {
				job.resolve(response.result);
			} else {
				job.reject(new Error(response.error || "Worker task failed"));
			}

			this.scheduleIdleDispose();
		});

		const handleFailure = (message: string, retry = false) => {
			if (this.worker !== created) return;
			const jobs = Array.from(this.pending.values());
			this.pending.clear();
			this.disposeWorker();
			const error = new Error(message);
			for (const job of jobs) {
				job.cleanupAbort?.();
				if (retry) job.retry();
				else job.reject(error);
			}
		};

		created.addEventListener("error", (event) => {
			const message =
				event.error instanceof Error
					? event.error.message
					: event.message || "Worker encountered an unexpected error";
			handleFailure(message, !started);
		});

		created.addEventListener("messageerror", () => {
			handleFailure("Worker message could not be deserialized");
		});

		this.worker = created;
		return created;
	}

	private disposeWorker(): void {
		this.clearIdleTimer();
		if (!this.worker) return;
		const current = this.worker;
		this.worker = null;
		try {
			current.terminate();
		} catch {
			/* ignore terminate errors */
		}
	}

	private scheduleIdleDispose(): void {
		if (this.pending.size > 0 || this.idleTimeoutMs <= 0) return;
		this.clearIdleTimer();
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			if (this.pending.size === 0) {
				this.disposeWorker();
			}
		}, this.idleTimeoutMs);
	}

	private clearIdleTimer(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}
}

// Separate lanes so interactive graph parsing never blocks public Copy or Add
// compression/preview work, and cancelling a stale graph parse can immediately
// terminate only the graph worker.
const flowWorkerLane = new GhFlowWorkerLane();
const utilityWorkerLane = new GhFlowWorkerLane();

export function computeScriptMetricsAndFlow(
	xml: string,
	options: { includeParsed?: boolean; signal?: AbortSignal } = {}
): Promise<MetricsAndFlowResult> {
	return flowWorkerLane.run(
		{
			type: "metricsAndFlow",
			xml,
			includeParsed: options.includeParsed ?? false,
		},
		options.signal
	);
}

export function computeFlowData(
	xml: string,
	options: { includeParsed?: boolean; signal?: AbortSignal } = {}
): Promise<FlowResult> {
	return flowWorkerLane.run(
		{
			type: "flow",
			xml,
			includeParsed: options.includeParsed ?? false,
		},
		options.signal
	);
}

export function parseGhXmlInWorker(
	xml: string,
	options: { signal?: AbortSignal } = {}
): Promise<ParsedGrasshopper> {
	return utilityWorkerLane.run(
		{
			type: "parse",
			xml,
		},
		options.signal
	);
}

export function normalizeGhXmlForClipboardInWorker(
	xml: string,
	options: { signal?: AbortSignal } = {}
): Promise<string> {
	return utilityWorkerLane.run(
		{
			type: "normalizeClipboard",
			xml,
		},
		options.signal
	);
}

export function compressGhXmlInWorker(
	xml: string,
	options: { signal?: AbortSignal } = {}
): Promise<Uint8Array<ArrayBuffer>> {
	return utilityWorkerLane.run(
		{
			type: "compress",
			xml,
		},
		options.signal
	);
}

export function importDuckerwebXmlInWorker(
	xml: string,
	options: {
		source: "clipboard" | "file";
		includeFlow?: boolean;
		normalize?: boolean;
		signal?: AbortSignal;
	}
): Promise<DuckerwebWorkerImportResult> {
	return flowWorkerLane.run(
		{
			type: "duckerwebImportXml",
			xml,
			source: options.source,
			includeFlow: options.includeFlow ?? true,
			normalize: options.normalize,
		},
		options.signal
	);
}

export function importDuckerwebFileInWorker(
	buffer: ArrayBuffer,
	fileName: string,
	options: { includeFlow?: boolean; signal?: AbortSignal } = {}
): Promise<DuckerwebWorkerImportResult> {
	return flowWorkerLane.run(
		{
			type: "duckerwebImportFile",
			buffer,
			fileName,
			includeFlow: options.includeFlow ?? true,
		},
		options.signal
	);
}

export function computeDuckerwebDiffInWorker(
	before: ParsedGrasshopper,
	after: ParsedGrasshopper,
	mode: DiffMatchMode,
	options: { signal?: AbortSignal } = {}
): Promise<DiffComparisonResolution> {
	return flowWorkerLane.run(
		{
			type: "duckerwebDiff",
			before,
			after,
			mode,
		},
		options.signal
	);
}

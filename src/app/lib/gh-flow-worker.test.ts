import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { decompress } from "../utils/gzip";
import {
	executeGhFlowWorkerTask,
	executeGhFlowWorkerTaskAsync,
	type GhFlowWorkerRequest,
	type GhFlowWorkerResponse,
} from "./gh-flow-worker-tasks";
import {
	GhFlowWorkerLane,
	isWorkerAbortError,
	type WorkerLike,
} from "./gh-flow-worker";

const sampleXml = readFileSync("parser/sand/xmls/csharp-component.xml", "utf8");

class FakeWorker implements WorkerLike {
	readonly posted: GhFlowWorkerRequest[] = [];
	terminated = false;
	throwOnPost = false;
	private messageListeners = new Set<
		(event: { data: GhFlowWorkerResponse }) => void
	>();
	private errorListeners = new Set<
		(event: { message?: string; error?: unknown }) => void
	>();
	private messageErrorListeners = new Set<() => void>();

	postMessage(message: GhFlowWorkerRequest) {
		if (this.throwOnPost) {
			throw new Error("postMessage failed");
		}
		this.posted.push(message);
	}

	terminate() {
		this.terminated = true;
	}

	addEventListener(
		type: "message" | "error" | "messageerror",
		listener: (...args: never[]) => void
	) {
		if (type === "message") {
			this.messageListeners.add(
				listener as (event: { data: GhFlowWorkerResponse }) => void
			);
		} else if (type === "error") {
			this.errorListeners.add(
				listener as (event: { message?: string; error?: unknown }) => void
			);
		} else if (type === "messageerror") {
			this.messageErrorListeners.add(listener as () => void);
		}
	}

	emitMessage(data: GhFlowWorkerResponse) {
		for (const listener of this.messageListeners) {
			listener({ data });
		}
	}

	emitError(event: { message?: string; error?: unknown }) {
		for (const listener of this.errorListeners) {
			listener(event);
		}
	}

	emitMessageError() {
		for (const listener of this.messageErrorListeners) {
			listener();
		}
	}
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("executeGhFlowWorkerTask", () => {
	test("computes metrics and flow and omits parsed when includeParsed is false", () => {
		const result = executeGhFlowWorkerTask({
			type: "metricsAndFlow",
			xml: sampleXml,
			includeParsed: false,
		});

		expect(result.metrics.componentsCount).toBeGreaterThan(0);
		expect(result.metrics.uniqueCount).toBeGreaterThan(0);
		expect(result.metrics.GhVersion).toBeTruthy();
		expect(result.nodes.length).toBe(result.metrics.componentsCount);
		expect(result.parsed).toBeUndefined();
	});

	test("includes parsed data when includeParsed is true", () => {
		const result = executeGhFlowWorkerTask({
			type: "metricsAndFlow",
			xml: sampleXml,
			includeParsed: true,
		});

		expect(result.parsed).toBeDefined();
		expect(Object.keys(result.parsed!.components).length).toBe(
			result.metrics.componentsCount
		);
	});

	test("computes flow preview with optional parsed payload", () => {
		const withoutParsed = executeGhFlowWorkerTask({
			type: "flow",
			xml: sampleXml,
		});
		const withParsed = executeGhFlowWorkerTask({
			type: "flow",
			xml: sampleXml,
			includeParsed: true,
		});

		expect(withoutParsed.nodes.length).toBeGreaterThan(0);
		expect(withoutParsed.parsed).toBeUndefined();
		expect(withParsed.parsed).toBeDefined();
	});

	test("normalizes Definition archives for clipboard and leaves Clipboard archives intact", () => {
		expect(
			executeGhFlowWorkerTask({
				type: "normalizeClipboard",
				xml: sampleXml,
			})
		).toBe(sampleXml);

		const definitionXml = sampleXml
			.replace('<chunks count="1">', '<chunks count="2">')
			.replace('<chunk name="Clipboard">', '<chunk name="Definition">')
			.replace(
				"  </chunks>\n</Archive>",
				'    <chunk name="Thumbnail"><items count="0"></items></chunk>\n  </chunks>\n</Archive>'
			);
		const normalized = executeGhFlowWorkerTask({
			type: "normalizeClipboard",
			xml: definitionXml,
		});
		expect(normalized).toContain('<chunk name="Clipboard">');
		expect(normalized).not.toContain('name="Thumbnail"');
	});

	test("compresses XML into valid gzip bytes", async () => {
		const compressed = executeGhFlowWorkerTask({
			type: "compress",
			xml: sampleXml,
		});
		expect(compressed).toBeInstanceOf(Uint8Array);
		const decompressed = await decompress(
			compressed.buffer.slice(
				compressed.byteOffset,
				compressed.byteOffset + compressed.byteLength
			) as ArrayBuffer
		);
		expect(new TextDecoder().decode(decompressed)).toBe(sampleXml);
	});

	test("throws on invalid Grasshopper XML", () => {
		expect(() =>
			executeGhFlowWorkerTask({
				type: "flow",
				xml: "<NotArchive />",
			})
		).toThrow(/Missing Archive root/i);
	});
});

describe("GhFlowWorkerLane", () => {
	test("correlates out-of-order responses by request ID", async () => {
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});

		const first = lane.run({ type: "normalizeClipboard", xml: "first" });
		const second = lane.run({ type: "normalizeClipboard", xml: "second" });

		expect(workers).toHaveLength(1);
		expect(workers[0].posted).toHaveLength(2);
		const [req1, req2] = workers[0].posted;

		workers[0].emitMessage({
			id: req2.id,
			ok: true,
			type: "normalizeClipboard",
			result: "normalized-second",
		});
		workers[0].emitMessage({
			id: req1.id,
			ok: true,
			type: "normalizeClipboard",
			result: "normalized-first",
		});

		await expect(first).resolves.toBe("normalized-first");
		await expect(second).resolves.toBe("normalized-second");
	});

	test("terminates worker when the sole in-flight job is aborted and respawns for next job", async () => {
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});

		const controller = new AbortController();
		const stale = lane.run(
			{ type: "normalizeClipboard", xml: "stale" },
			controller.signal
		);
		controller.abort();

		await expect(stale).rejects.toSatisfy(isWorkerAbortError);
		expect(workers[0].terminated).toBe(true);

		const fresh = lane.run({ type: "normalizeClipboard", xml: "fresh" });
		expect(workers).toHaveLength(2);
		expect(workers[1].terminated).toBe(false);
		workers[1].emitMessage({
			id: workers[1].posted[0].id,
			ok: true,
			type: "normalizeClipboard",
			result: "ok-fresh",
		});

		await expect(fresh).resolves.toBe("ok-fresh");
	});

	test("keeps worker alive when one of two concurrent jobs is aborted and ignores late stale response", async () => {
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});

		const controller1 = new AbortController();
		const job1 = lane.run(
			{ type: "normalizeClipboard", xml: "one" },
			controller1.signal
		);
		const job2 = lane.run({ type: "normalizeClipboard", xml: "two" });

		controller1.abort();
		await expect(job1).rejects.toSatisfy(isWorkerAbortError);
		expect(workers[0].terminated).toBe(false);

		const [req1, req2] = workers[0].posted;
		// Late response for cancelled job1 is safely ignored.
		workers[0].emitMessage({
			id: req1.id,
			ok: true,
			type: "normalizeClipboard",
			result: "stale-one",
		});
		workers[0].emitMessage({
			id: req2.id,
			ok: true,
			type: "normalizeClipboard",
			result: "live-two",
		});

		await expect(job2).resolves.toBe("live-two");
	});

	test("propagates task errors and recovers after worker crashes", async () => {
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});

		const taskErr = lane.run({ type: "flow", xml: "bad" });
		workers[0].emitMessage({
			id: workers[0].posted[0].id,
			ok: false,
			error: "Invalid XML",
		});
		await expect(taskErr).rejects.toThrow("Invalid XML");
		expect(workers[0].terminated).toBe(false);

		const crashJob = lane.run({ type: "flow", xml: "crash" });
		workers[0].emitError({ message: "Worker OOM" });
		await expect(crashJob).rejects.toThrow("Worker OOM");
		expect(workers[0].terminated).toBe(true);

		const recovered = lane.run({ type: "normalizeClipboard", xml: "next" });
		expect(workers).toHaveLength(2);
		workers[1].emitMessage({
			id: workers[1].posted[0].id,
			ok: true,
			type: "normalizeClipboard",
			result: "recovered",
		});
		await expect(recovered).resolves.toBe("recovered");
	});

	test("handles messageerror and postMessage throws by resetting the worker", async () => {
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});

		const job = lane.run({ type: "flow", xml: "x" });
		workers[0].emitMessageError();
		await expect(job).rejects.toThrow(/deserialized/i);
		expect(workers[0].terminated).toBe(true);

		const lane2 = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				w.throwOnPost = true;
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 0,
		});
		await expect(lane2.run({ type: "flow", xml: "y" })).rejects.toThrow(
			"postMessage failed"
		);
		expect(workers[workers.length - 1].terminated).toBe(true);
	});

	test("a failed dispatch leaves other requests alive", async () => {
		const worker = new FakeWorker();
		const lane = new GhFlowWorkerLane({
			createWorker: () => worker,
			idleTimeoutMs: 0,
		});
		const first = lane.run({ type: "normalizeClipboard", xml: "first" });
		worker.throwOnPost = true;
		await expect(lane.run({ type: "flow", xml: "second" })).rejects.toThrow();
		worker.emitMessage({
			id: worker.posted[0].id,
			ok: true,
			type: "normalizeClipboard",
			result: "first",
		});
		await expect(first).resolves.toBe("first");
		lane.dispose();
	});
	test("uses fallback when the worker script fails to load", async () => {
		const worker = new FakeWorker();
		const lane = new GhFlowWorkerLane({
			createWorker: () => worker,
			idleTimeoutMs: 0,
		});
		const first = lane.run({ type: "normalizeClipboard", xml: "<Archive/>" });
		worker.emitError({ message: "Blocked script" });
		await expect(first).resolves.toBe("<Archive/>");
		lane.dispose();
	});
	test("rejects pre-aborted signals without spawning a worker", async () => {
		const createWorker = vi.fn();
		const lane = new GhFlowWorkerLane({ createWorker });
		const controller = new AbortController();
		controller.abort();

		await expect(
			lane.run({ type: "flow", xml: "x" }, controller.signal)
		).rejects.toSatisfy(isWorkerAbortError);
		expect(createWorker).not.toHaveBeenCalled();
	});

	test("falls back asynchronously when Workers are unavailable or fail to construct", async () => {
		const fallback = vi.fn(async () => "fallback-result");
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				throw new Error("Workers blocked");
			},
			fallback: fallback as never,
		});

		await expect(
			lane.run({ type: "normalizeClipboard", xml: "<Archive />" })
		).resolves.toBe("fallback-result");
		expect(fallback).toHaveBeenCalledOnce();

		const controller = new AbortController();
		const deferredFallback = vi.fn(
			() =>
				new Promise<string>((resolve) => {
					controller.abort();
					resolve("too-late");
				})
		);
		const lane2 = new GhFlowWorkerLane({
			createWorker: () => null,
			fallback: deferredFallback as never,
		});

		await expect(
			lane2.run(
				{ type: "normalizeClipboard", xml: "<Archive />" },
				controller.signal
			)
		).rejects.toSatisfy(isWorkerAbortError);
	});

	test("terminates idle workers after idleTimeoutMs and dispose() aborts pending work", async () => {
		vi.useFakeTimers();
		const workers: FakeWorker[] = [];
		const lane = new GhFlowWorkerLane({
			createWorker: () => {
				const w = new FakeWorker();
				workers.push(w);
				return w;
			},
			idleTimeoutMs: 1_000,
		});

		const job = lane.run({ type: "normalizeClipboard", xml: "a" });
		workers[0].emitMessage({
			id: workers[0].posted[0].id,
			ok: true,
			type: "normalizeClipboard",
			result: "a",
		});
		await expect(job).resolves.toBe("a");
		expect(workers[0].terminated).toBe(false);

		vi.advanceTimersByTime(1_000);
		expect(workers[0].terminated).toBe(true);

		const pending = lane.run({ type: "normalizeClipboard", xml: "b" });
		lane.dispose();
		await expect(pending).rejects.toSatisfy(isWorkerAbortError);
		expect(workers[1].terminated).toBe(true);
	});

	test("handles DuckerWeb XML, file, and diff tasks in the worker pipeline", async () => {
		const imported = executeGhFlowWorkerTask({
			type: "duckerwebImportXml",
			xml: sampleXml,
			source: "clipboard",
			includeFlow: true,
		});
		expect(imported.ok).toBe(true);
		if (!imported.ok) return;
		expect(imported.nodes.length).toBeGreaterThan(0);

		const comparisonOnly = executeGhFlowWorkerTask({
			type: "duckerwebImportXml",
			xml: sampleXml,
			source: "clipboard",
			includeFlow: false,
		});
		expect(comparisonOnly.ok).toBe(true);
		if (!comparisonOnly.ok) return;
		expect(comparisonOnly.nodes).toEqual([]);
		expect(comparisonOnly.edges).toEqual([]);

		const diff = executeGhFlowWorkerTask({
			type: "duckerwebDiff",
			before: imported.parsedData,
			after: comparisonOnly.parsedData,
			mode: "instance",
		});
		expect(diff.result).not.toBeNull();
		expect(diff.result?.counts.modified).toBe(0);

		const nativeBytes = readFileSync(
			new URL("../utils/__fixtures__/native.gh", import.meta.url)
		);
		const buffer = nativeBytes.buffer.slice(
			nativeBytes.byteOffset,
			nativeBytes.byteOffset + nativeBytes.byteLength
		);
		const fileImported = await executeGhFlowWorkerTaskAsync({
			type: "duckerwebImportFile",
			buffer,
			fileName: "native.gh",
			includeFlow: true,
		});
		expect(fileImported.ok).toBe(true);
		if (!fileImported.ok) return;
		expect(fileImported.xml).toContain('<chunk name="Clipboard">');
		expect(fileImported.nodes.length).toBeGreaterThan(0);

		const invalidFile = await executeGhFlowWorkerTaskAsync({
			type: "duckerwebImportFile",
			buffer: new ArrayBuffer(4),
			fileName: "notes.txt",
			includeFlow: true,
		});
		expect(invalidFile.ok).toBe(false);
	});
});

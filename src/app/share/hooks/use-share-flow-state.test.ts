import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Edge } from "@xyflow/react";
import { describe, expect, test, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { GetSharedPost } from "@/types/types";
import type { GHNode } from "../../duckerweb/types/type";
import type { FlowResult } from "../../lib/gh-flow-worker";
import { compress } from "../../utils/gzip";
import { ShareAccessError } from "../share-access";
import { startShareFlowLoad } from "./use-share-flow-state";

vi.mock("@clerk/tanstack-react-start", () => ({
	Show: ({ children }: { children?: ReactNode }) => children ?? null,
	SignUpButton: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) =>
		createElement("a", null, children),
}));

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const samplePost: NonNullable<GetSharedPost> = {
	post: {
		name: "LargeDefinition",
		description: "Test snippet",
		tags: ["gh"],
	},
	sharedToken: "token-1",
	shareToken: "token-1",
	expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
};

function makeCallbacks() {
	return {
		onSharedPost: vi.fn(),
		onDecodedXml: vi.fn(),
		onFlowData: vi.fn(),
		onFlowError: vi.fn(),
		onAccessError: vi.fn(),
		onDone: vi.fn(),
	};
}

describe("startShareFlowLoad", () => {
	test("reports an unexpected network abort before access is granted", async () => {
		const callbacks = makeCallbacks();
		const task = startShareFlowLoad("token", callbacks, {
			requestSnippet: async () => {
				throw new DOMException("Aborted", "AbortError");
			},
		});
		await task.promise;
		expect(callbacks.onAccessError).toHaveBeenCalledOnce();
		expect(callbacks.onDone).toHaveBeenCalledOnce();
	});
	test("unlocks decodedXml before worker flow generation completes", async () => {
		const callbacks = makeCallbacks();
		const flowJob = deferred<FlowResult>();
		let capturedSignal: AbortSignal | undefined;

		const xml = '<Archive><chunks count="0" /></Archive>';
		const task = startShareFlowLoad("token-1", callbacks, {
			requestSnippet: async () => ({
				status: "ok",
				sharedPost: samplePost,
				downloadUrl: "https://storage.invalid/snippet",
			}),
			fetchPayload: async () => new Response(compress(xml)),
			computeFlow: async (_decoded, { signal }) => {
				capturedSignal = signal;
				return flowJob.promise;
			},
		});

		await vi.waitFor(() =>
			expect(callbacks.onDecodedXml).toHaveBeenCalledWith(xml)
		);
		// Copy is already unlocked while graph generation is still running.
		expect(callbacks.onFlowData).not.toHaveBeenCalled();
		expect(callbacks.onDone).not.toHaveBeenCalled();
		expect(capturedSignal?.aborted).toBe(false);

		const nodes = [
			{
				id: "n1",
				position: { x: 0, y: 0 },
				data: { label: "Panel", type: "panel", inputs: [], outputs: [] },
			},
		] as GHNode[];
		const edges: Edge[] = [];
		flowJob.resolve({ nodes, edges });
		await task.promise;

		expect(callbacks.onFlowData).toHaveBeenCalledWith(nodes, edges);
		expect(callbacks.onFlowError).not.toHaveBeenCalled();
		expect(callbacks.onDone).toHaveBeenCalledOnce();
	});

	test("keeps decodedXml unlocked even when graph parsing fails", async () => {
		const callbacks = makeCallbacks();
		const xml = "<Archive>corrupt-graph</Archive>";

		const task = startShareFlowLoad("token-2", callbacks, {
			requestSnippet: async () => ({
				status: "ok",
				sharedPost: samplePost,
				downloadUrl: "https://storage.invalid/snippet",
			}),
			fetchPayload: async () => new Response(compress(xml)),
			computeFlow: async () => {
				throw new Error("Invalid XML: Missing Archive root");
			},
		});

		await task.promise;

		expect(callbacks.onDecodedXml).toHaveBeenCalledWith(xml);
		expect(callbacks.onFlowError).toHaveBeenCalledWith(
			"Invalid XML: Missing Archive root"
		);
		expect(callbacks.onAccessError).not.toHaveBeenCalled();
		expect(callbacks.onDone).toHaveBeenCalledOnce();
	});

	test("preserves rate-limit ShareAccessError and skips download/worker", async () => {
		const callbacks = makeCallbacks();
		const fetchPayload = vi.fn();
		const computeFlow = vi.fn();

		const task = startShareFlowLoad("token-429", callbacks, {
			now: () => 10_000,
			requestSnippet: async () => {
				throw new ShareAccessError("Too many requests.", 45);
			},
			fetchPayload,
			computeFlow,
		});

		await task.promise;

		expect(callbacks.onAccessError).toHaveBeenCalledWith(
			"Too many requests.",
			55_000
		);
		expect(callbacks.onFlowError).not.toHaveBeenCalled();
		expect(fetchPayload).not.toHaveBeenCalled();
		expect(computeFlow).not.toHaveBeenCalled();
		expect(callbacks.onDone).toHaveBeenCalledOnce();
	});

	test("handles expired 404 tokens cleanly without downloading", async () => {
		const callbacks = makeCallbacks();
		const fetchPayload = vi.fn();

		const task = startShareFlowLoad("expired", callbacks, {
			requestSnippet: async () => null,
			fetchPayload,
		});

		await task.promise;

		expect(callbacks.onSharedPost).toHaveBeenCalledWith(null);
		expect(fetchPayload).not.toHaveBeenCalled();
		expect(callbacks.onDone).toHaveBeenCalledOnce();
	});

	test("cancelling aborts the worker signal and suppresses stale callbacks", async () => {
		const callbacks = makeCallbacks();
		const flowJob = deferred<FlowResult>();
		let workerSignal: AbortSignal | undefined;

		const xml = "<Archive />";
		const task = startShareFlowLoad("token-cancel", callbacks, {
			requestSnippet: async () => ({
				status: "ok",
				sharedPost: samplePost,
				downloadUrl: "https://storage.invalid/snippet",
			}),
			fetchPayload: async () => new Response(compress(xml)),
			computeFlow: async (_decoded, { signal }) => {
				workerSignal = signal;
				return flowJob.promise;
			},
		});

		await vi.waitFor(() => expect(workerSignal).toBeDefined());
		task.cancel();
		expect(workerSignal!.aborted).toBe(true);

		flowJob.resolve({ nodes: [], edges: [] });
		await task.promise;

		expect(callbacks.onFlowData).not.toHaveBeenCalled();
		expect(callbacks.onDone).not.toHaveBeenCalled();
	});
});

describe("GhFlowView", () => {
	test("renders loading, error, and empty states without eagerly rendering canvas", async () => {
		const { GhFlowView } = await import("../../components/gh-flow-view");

		expect(
			renderToStaticMarkup(
				createElement(GhFlowView, { nodes: [], edges: [], loading: true })
			)
		).toContain("Loading flow...");

		expect(
			renderToStaticMarkup(
				createElement(GhFlowView, {
					nodes: [],
					edges: [],
					errorMessage: "Worker failed",
				})
			)
		).toContain("Worker failed");

		expect(
			renderToStaticMarkup(
				createElement(GhFlowView, {
					nodes: [],
					edges: [],
					emptyMessage: "Nothing here",
				})
			)
		).toContain("Nothing here");
	});
});

describe("GhShareCard", () => {
	test("unlocks Copy GhXml as soon as decodedXml is available, even while flow is loading or errored", async () => {
		const { default: GhShareCard } = await import("../components/share-card");

		const whileDownloading = renderToStaticMarkup(
			createElement(
				TooltipProvider,
				null,
				createElement(GhShareCard, {
					sharedPost: samplePost,
					flowNodes: [],
					flowEdges: [],
					flowLoading: true,
					flowError: null,
					decodedXml: undefined,
				})
			)
		);
		expect(whileDownloading).toMatch(
			/<button[^>]*disabled=""[^>]*>.*Copy GhXml/
		);

		const whileGraphBuilding = renderToStaticMarkup(
			createElement(
				TooltipProvider,
				null,
				createElement(GhShareCard, {
					sharedPost: samplePost,
					flowNodes: [],
					flowEdges: [],
					flowLoading: true,
					flowError: null,
					decodedXml: "<Archive />",
				})
			)
		);
		expect(whileGraphBuilding).toContain("Loading flow...");
		expect(whileGraphBuilding).not.toMatch(
			/<button[^>]*disabled=""[^>]*>.*Copy GhXml/
		);
		expect(whileGraphBuilding).toContain("Copy GhXml");

		const whenGraphErrored = renderToStaticMarkup(
			createElement(
				TooltipProvider,
				null,
				createElement(GhShareCard, {
					sharedPost: samplePost,
					flowNodes: [],
					flowEdges: [],
					flowLoading: false,
					flowError: "Parse failed",
					decodedXml: "<Archive />",
				})
			)
		);
		expect(whenGraphErrored).toContain("Parse failed");
		expect(whenGraphErrored).not.toMatch(
			/<button[^>]*disabled=""[^>]*>.*Copy GhXml/
		);
	});
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Edge } from "@xyflow/react";
import type { ParsedGrasshopper } from "parser/src/types";
import { describe, expect, test, vi } from "vitest";
import type { GHNode } from "../duckerweb/types/type";
import { cancelledGhRead } from "../lib/gh-xml-client";
import {
	createWorkerAbortError,
	type MetricsAndFlowResult,
} from "../lib/gh-flow-worker";

vi.mock("./use-fetch-gh-xml", () => ({
	useFetchGhXml: () => ({ downloadData: vi.fn() }),
}));
vi.mock("./use-save-preview", () => ({
	useSavePreview: () => vi.fn(),
}));

import {
	createScriptMetricsRunner,
	useScriptMetrics,
	type ScriptMetrics,
} from "./use-script-metrics";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function makeResult(label: string, withParsed = false): MetricsAndFlowResult {
	const metrics: ScriptMetrics = {
		GhVersion: "1.0.0",
		componentsCount: 1,
		uniqueCount: 1,
		ghLibs: [],
	};
	const nodes = [
		{
			id: label,
			position: { x: 0, y: 0 },
			data: { label, type: "component", inputs: [], outputs: [] },
		},
	] as GHNode[];
	const edges: Edge[] = [];
	const parsed: ParsedGrasshopper | undefined = withParsed
		? { version: "1.0.0", components: {}, wires: [] }
		: undefined;
	return { metrics, nodes, edges, ...(parsed ? { parsed } : {}) };
}

function createHarness() {
	const state = {
		loading: false,
		error: null as string | null,
		metrics: null as ScriptMetrics | null,
		nodes: [] as GHNode[],
		edges: [] as Edge[],
	};
	const downloadData = vi.fn();
	const computeMetricsAndFlow = vi.fn();
	const savePreview = vi.fn();

	const runner = createScriptMetricsRunner({
		downloadData,
		computeMetricsAndFlow,
		savePreview,
		onStateChange: {
			setLoading: (loading) => {
				state.loading = loading;
			},
			setError: (error) => {
				state.error = error;
			},
			setMetrics: (metrics) => {
				state.metrics = metrics;
			},
			setNodes: (nodes) => {
				state.nodes = nodes;
			},
			setEdges: (edges) => {
				state.edges = edges;
			},
		},
	});

	return { state, downloadData, computeMetricsAndFlow, savePreview, runner };
}

describe("createScriptMetricsRunner", () => {
	test("skips requesting parsed payload and skips savePreview when hasPreview is true", async () => {
		const { state, downloadData, computeMetricsAndFlow, savePreview, runner } =
			createHarness();
		downloadData.mockResolvedValue("<Archive />");
		computeMetricsAndFlow.mockResolvedValue(makeResult("node-a", false));

		await runner.loadMetrics({ postId: "p1", bucketKey: "k1" }, true);

		expect(computeMetricsAndFlow).toHaveBeenCalledWith(
			"<Archive />",
			expect.objectContaining({ includeParsed: false })
		);
		expect(savePreview).not.toHaveBeenCalled();
		expect(state.loading).toBe(false);
		expect(state.error).toBeNull();
		expect(state.nodes[0].id).toBe("node-a");
	});

	test("requests parsed payload and forwards it to savePreview when hasPreview is false", async () => {
		const { downloadData, computeMetricsAndFlow, savePreview, runner } =
			createHarness();
		const result = makeResult("node-a", true);
		downloadData.mockResolvedValue("<Archive />");
		computeMetricsAndFlow.mockResolvedValue(result);

		await runner.loadMetrics({ postId: "p1", bucketKey: "k1" }, false);

		expect(computeMetricsAndFlow).toHaveBeenCalledWith(
			"<Archive />",
			expect.objectContaining({ includeParsed: true })
		);
		expect(savePreview).toHaveBeenCalledWith("k1", result.parsed, false);
	});

	test("cancels stale worker work and ignores late resolutions or errors from superseded loads", async () => {
		const { state, downloadData, computeMetricsAndFlow, savePreview, runner } =
			createHarness();
		const workerA = deferred<MetricsAndFlowResult>();
		const workerB = deferred<MetricsAndFlowResult>();
		const signals: AbortSignal[] = [];

		downloadData
			.mockResolvedValueOnce("<Archive>A</Archive>")
			.mockResolvedValueOnce("<Archive>B</Archive>");
		computeMetricsAndFlow.mockImplementation(
			(_xml: string, options: { signal: AbortSignal }) => {
				signals.push(options.signal);
				return signals.length === 1 ? workerA.promise : workerB.promise;
			}
		);

		const loadA = runner.loadMetrics({ postId: "a", bucketKey: "ka" }, false);
		// Let downloadData(A) resolve and start worker A.
		await vi.waitFor(() => expect(signals).toHaveLength(1));

		// Start loading snippet B before A finishes.
		const loadB = runner.loadMetrics({ postId: "b", bucketKey: "kb" }, true);
		expect(signals[0].aborted).toBe(true);
		expect(state.loading).toBe(true);

		// Late resolution from stale A must be ignored and must not turn off loading.
		workerA.resolve(makeResult("stale-a", true));
		await loadA;
		expect(state.loading).toBe(true);
		expect(state.nodes).toEqual([]);
		expect(savePreview).not.toHaveBeenCalled();

		// Finish B.
		await vi.waitFor(() => expect(signals).toHaveLength(2));
		workerB.resolve(makeResult("fresh-b", false));
		await loadB;

		expect(state.loading).toBe(false);
		expect(state.error).toBeNull();
		expect(state.nodes.map((n) => n.id)).toEqual(["fresh-b"]);
	});

	test("preserves authorization errors without invoking the worker", async () => {
		const { state, downloadData, computeMetricsAndFlow, runner } =
			createHarness();
		downloadData.mockRejectedValue(
			new Error("This snippet is no longer available")
		);

		await runner.loadMetrics({ postId: "p1", bucketKey: "k1" }, true);

		expect(computeMetricsAndFlow).not.toHaveBeenCalled();
		expect(state.loading).toBe(false);
		expect(state.error).toBe("This snippet is no longer available");
	});

	test("swallows cancelled reads without setting an error", async () => {
		const { state, downloadData, runner } = createHarness();
		downloadData.mockRejectedValue(cancelledGhRead());

		await runner.loadMetrics({ postId: "p1", bucketKey: "k1" }, true);

		expect(state.loading).toBe(false);
		expect(state.error).toBeNull();
	});

	test("dispose aborts active worker work and suppresses subsequent state mutations", async () => {
		const { state, downloadData, computeMetricsAndFlow, runner } =
			createHarness();
		const worker = deferred<MetricsAndFlowResult>();
		let capturedSignal: AbortSignal | undefined;

		downloadData.mockResolvedValue("<Archive />");
		computeMetricsAndFlow.mockImplementation(
			(_xml: string, options: { signal: AbortSignal }) => {
				capturedSignal = options.signal;
				return worker.promise;
			}
		);

		const load = runner.loadMetrics({ postId: "p1", bucketKey: "k1" }, true);
		await vi.waitFor(() => expect(capturedSignal).toBeDefined());

		runner.dispose();
		expect(capturedSignal!.aborted).toBe(true);

		worker.reject(createWorkerAbortError());
		await load;
		expect(state.error).toBeNull();
		expect(state.nodes).toEqual([]);
	});
});

describe("useScriptMetrics contract", () => {
	test("preserves loadMetrics and removes unused parsedData and reset", () => {
		let capturedKeys: string[] = [];
		let loadMetricsType = "";

		function Probe() {
			const state = useScriptMetrics();
			capturedKeys = Object.keys(state).sort();
			loadMetricsType = typeof state.loadMetrics;
			return createElement("div");
		}

		renderToStaticMarkup(createElement(Probe));

		expect(capturedKeys).toEqual([
			"edges",
			"error",
			"loadMetrics",
			"loading",
			"metrics",
			"nodes",
		]);
		expect(capturedKeys).not.toContain("parsedData");
		expect(capturedKeys).not.toContain("reset");
		expect(loadMetricsType).toBe("function");
	});
});

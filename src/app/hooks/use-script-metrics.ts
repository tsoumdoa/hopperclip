import { useCallback, useEffect, useRef, useState } from "react";
import type { Edge } from "@xyflow/react";
import type { ParsedGrasshopper } from "parser/src/types";
import type { GHNode } from "../duckerweb/types/type";
import {
	computeScriptMetricsAndFlow,
	isWorkerAbortError,
	type MetricsAndFlowResult,
	type ScriptMetrics,
} from "../lib/gh-flow-worker";
import { isCancelledGhRead, type GhXmlTarget } from "../lib/gh-xml-client";
import { useFetchGhXml } from "./use-fetch-gh-xml";
import { useSavePreview } from "./use-save-preview";

export type { ScriptMetrics };

interface ScriptMetricsState {
	metrics: ScriptMetrics | null;
	nodes: GHNode[];
	edges: Edge[];
	loading: boolean;
	error: string | null;
	loadMetrics: (target: GhXmlTarget, hasPreview?: boolean) => Promise<void>;
}

export interface ScriptMetricsRunnerDeps {
	downloadData: (target: GhXmlTarget) => Promise<string>;
	computeMetricsAndFlow: (
		xml: string,
		options: { includeParsed: boolean; signal: AbortSignal }
	) => Promise<MetricsAndFlowResult>;
	savePreview: (
		storageKey: string,
		source: string | ParsedGrasshopper,
		hasPreview?: boolean
	) => void;
	onStateChange: {
		setLoading: (loading: boolean) => void;
		setError: (error: string | null) => void;
		setMetrics: (metrics: ScriptMetrics | null) => void;
		setNodes: (nodes: GHNode[]) => void;
		setEdges: (edges: Edge[]) => void;
	};
}

export function createScriptMetricsRunner(deps: ScriptMetricsRunnerDeps) {
	let disposed = false;
	let requestId = 0;
	let activeController: AbortController | null = null;

	const loadMetrics = async (target: GhXmlTarget, hasPreview?: boolean) => {
		if (disposed) return;

		activeController?.abort();
		const controller = new AbortController();
		activeController = controller;
		const currentRequestId = ++requestId;
		const isCurrent = () => !disposed && currentRequestId === requestId;

		deps.onStateChange.setLoading(true);
		deps.onStateChange.setError(null);
		deps.onStateChange.setMetrics(null);
		deps.onStateChange.setNodes([]);
		deps.onStateChange.setEdges([]);

		try {
			const decoded = await deps.downloadData(target);
			if (!isCurrent()) return;

			const result = await deps.computeMetricsAndFlow(decoded, {
				includeParsed: !hasPreview,
				signal: controller.signal,
			});
			if (!isCurrent()) return;

			if (!hasPreview && result.parsed) {
				deps.savePreview(target.bucketKey, result.parsed, hasPreview);
			}

			deps.onStateChange.setMetrics(result.metrics);
			deps.onStateChange.setNodes(result.nodes);
			deps.onStateChange.setEdges(result.edges);
		} catch (e) {
			if (!isCurrent()) return;
			if (isCancelledGhRead(e) || isWorkerAbortError(e)) return;
			deps.onStateChange.setError(
				e instanceof Error ? e.message : "Failed to load script metrics"
			);
		} finally {
			if (activeController === controller) {
				activeController = null;
			}
			if (isCurrent()) {
				deps.onStateChange.setLoading(false);
			}
		}
	};

	const dispose = () => {
		disposed = true;
		requestId += 1;
		activeController?.abort();
		activeController = null;
	};

	return { loadMetrics, dispose };
}

export function useScriptMetrics(): ScriptMetricsState {
	const [metrics, setMetrics] = useState<ScriptMetrics | null>(null);
	const [nodes, setNodes] = useState<GHNode[]>([]);
	const [edges, setEdges] = useState<Edge[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const savePreview = useSavePreview();
	const { downloadData } = useFetchGhXml();

	const depsRef = useRef({ downloadData, savePreview });
	depsRef.current = { downloadData, savePreview };

	const runnerRef = useRef<ReturnType<typeof createScriptMetricsRunner> | null>(
		null
	);

	const ensureRunner = useCallback(() => {
		if (!runnerRef.current) {
			runnerRef.current = createScriptMetricsRunner({
				downloadData: (target) => depsRef.current.downloadData(target),
				computeMetricsAndFlow: computeScriptMetricsAndFlow,
				savePreview: (storageKey, source, hasPreview) =>
					depsRef.current.savePreview(storageKey, source, hasPreview),
				onStateChange: {
					setLoading,
					setError,
					setMetrics,
					setNodes,
					setEdges,
				},
			});
		}
		return runnerRef.current;
	}, []);

	useEffect(() => {
		const runner = ensureRunner();
		return () => {
			runner.dispose();
			if (runnerRef.current === runner) {
				runnerRef.current = null;
			}
		};
	}, [ensureRunner]);

	const loadMetrics = useCallback(
		async (target: GhXmlTarget, hasPreview?: boolean) => {
			await ensureRunner().loadMetrics(target, hasPreview);
		},
		[ensureRunner]
	);

	return {
		metrics,
		nodes,
		edges,
		loading,
		error,
		loadMetrics,
	};
}

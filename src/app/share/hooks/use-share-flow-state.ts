import { useEffect, useState } from "react";
import type { Edge } from "@xyflow/react";
import type { GetSharedPost } from "@/types/types";
import type { GHNode } from "../../duckerweb/types/type";
import { computeFlowData, type FlowResult } from "../../lib/gh-flow-worker";
import { decompress, readGhDownload } from "../../utils/gzip";
import { requestSharedSnippet, ShareAccessError } from "../share-access";

export interface ShareFlowPipelineDeps {
	requestSnippet?: typeof requestSharedSnippet;
	fetchPayload?: typeof fetch;
	readDownload?: typeof readGhDownload;
	decompressPayload?: typeof decompress;
	computeFlow?: (
		xml: string,
		options: { signal: AbortSignal }
	) => Promise<FlowResult>;
	downloadTimeoutMs?: number;
	now?: () => number;
}

export interface ShareFlowPipelineCallbacks {
	onSharedPost: (post: GetSharedPost | null) => void;
	onDecodedXml: (xml: string) => void;
	onFlowData: (nodes: GHNode[], edges: Edge[]) => void;
	onFlowError: (error: string) => void;
	onAccessError: (error: string, retryAt: number) => void;
	onDone: () => void;
}

export function startShareFlowLoad(
	shareToken: string,
	callbacks: ShareFlowPipelineCallbacks,
	deps: ShareFlowPipelineDeps = {}
) {
	const requestSnippet = deps.requestSnippet ?? requestSharedSnippet;
	const fetchPayload = deps.fetchPayload ?? globalThis.fetch;
	const readDownload = deps.readDownload ?? readGhDownload;
	const decompressPayload = deps.decompressPayload ?? decompress;
	const computeFlow = deps.computeFlow ?? computeFlowData;
	const downloadTimeoutMs = deps.downloadTimeoutMs ?? 120_000;
	const now = deps.now ?? Date.now;

	let cancelled = false;
	let downloadTimeout: ReturnType<typeof setTimeout> | undefined;
	const downloadController = new AbortController();
	const workerController = new AbortController();

	const promise = (async () => {
		let hasAccess = false;
		try {
			const result = await requestSnippet(
				shareToken,
				downloadController.signal
			);
			if (cancelled) return;
			callbacks.onSharedPost(result?.sharedPost ?? null);
			if (!result) return;
			hasAccess = true;

			downloadTimeout = setTimeout(() => {
				downloadController.abort(
					new DOMException("Snippet download timed out", "TimeoutError")
				);
			}, downloadTimeoutMs);

			const res = await fetchPayload(result.downloadUrl, {
				signal: downloadController.signal,
				cache: "no-store",
				headers: {
					"Content-Encoding": "gzip",
					"Content-Type": "application/gzip",
				},
			});

			if (!res.ok) {
				throw new Error(`HTTP error! status: ${res.status}`);
			}

			const payload = await readDownload(res);
			clearTimeout(downloadTimeout);
			downloadTimeout = undefined;
			if (cancelled) return;

			const uncompressed = await decompressPayload(payload);
			if (cancelled) return;

			const decoded = new TextDecoder().decode(uncompressed);
			// Unlock public Copy as soon as the snippet payload is decoded,
			// independent of graph parsing and canvas rendering.
			callbacks.onDecodedXml(decoded);

			const flowData = await computeFlow(decoded, {
				signal: workerController.signal,
			});
			if (cancelled) return;

			callbacks.onFlowData(flowData.nodes, flowData.edges);
		} catch (e) {
			if (!cancelled) {
				if (hasAccess) {
					callbacks.onFlowError(
						e instanceof Error ? e.message : "Failed to load flow data"
					);
				} else {
					callbacks.onAccessError(
						e instanceof ShareAccessError
							? e.message
							: "This snippet could not be loaded. Please try again.",
						now() +
							(e instanceof ShareAccessError ? e.retryAfterSeconds * 1000 : 0)
					);
				}
			}
		} finally {
			clearTimeout(downloadTimeout);
			if (!cancelled) callbacks.onDone();
		}
	})();

	const cancel = () => {
		cancelled = true;
		clearTimeout(downloadTimeout);
		downloadController.abort();
		workerController.abort();
	};

	return { cancel, promise };
}

export function useShareFlowState(shareToken: string) {
	const [sharedPost, setSharedPost] = useState<GetSharedPost | undefined>();
	const [accessError, setAccessError] = useState<string | null>(null);
	const [retryAt, setRetryAt] = useState(0);
	const [attempt, setAttempt] = useState(0);
	const [nodes, setNodes] = useState<GHNode[]>([]);
	const [edges, setEdges] = useState<Edge[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [decodedXml, setDecodedXml] = useState<string | undefined>();

	useEffect(() => {
		setLoading(true);
		setSharedPost(undefined);
		setAccessError(null);
		setRetryAt(0);
		setError(null);
		setDecodedXml(undefined);
		setNodes([]);
		setEdges([]);

		const task = startShareFlowLoad(shareToken, {
			onSharedPost: setSharedPost,
			onDecodedXml: setDecodedXml,
			onFlowData: (nextNodes, nextEdges) => {
				setNodes(nextNodes);
				setEdges(nextEdges);
			},
			onFlowError: setError,
			onAccessError: (message, nextRetryAt) => {
				setAccessError(message);
				setRetryAt(nextRetryAt);
			},
			onDone: () => setLoading(false),
		});

		return () => {
			task.cancel();
		};
	}, [shareToken, attempt]);

	return {
		sharedPost,
		accessError,
		retryAt,
		retry: () => setAttempt((value) => value + 1),
		nodes,
		edges,
		decodedXml,
		loading,
		error,
	};
}

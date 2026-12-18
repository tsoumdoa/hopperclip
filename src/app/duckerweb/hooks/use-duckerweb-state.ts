import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ParsedGrasshopper } from "parser/src/types";
import { validateAndParseGhXml } from "../../utils/gh-xml";
import { GhFileError } from "../../utils/gh-file";
import { generateFlowData } from "../gh-flow-generator";
import { formatOverlapRejection, type DiffMatchMode } from "../gh-diff";
import {
	computeDuckerwebDiffInWorker,
	importDuckerwebFileInWorker,
	importDuckerwebXmlInWorker,
	isWorkerAbortError,
} from "../../lib/gh-flow-worker";
import type {
	DuckerwebActions,
	DuckerwebImportResult,
	DuckerwebState,
	GHDiffResult,
	GHNode,
	ViewMode,
} from "../types/type";
import type { Edge } from "@xyflow/react";

export function prepareDuckerwebImport(
	xml: string,
	source: "clipboard" | "file"
): DuckerwebImportResult {
	const result = validateAndParseGhXml(xml, { includeVisuals: true });

	if (!result.ok) {
		return {
			ok: false,
			error:
				result.kind === "validation"
					? `${source === "file" ? "Selected" : "Pasted"} GhXml is not valid: \n${result.errorMsg}`
					: `Failed to parse XML: ${result.errorMsg}`,
		};
	}

	const flowData = generateFlowData(result.parsedData);

	return {
		ok: true,
		parsedData: result.parsedData,
		nodes: flowData.nodes as GHNode[],
		edges: flowData.edges,
	};
}

export function resolveDuckerwebPasteTarget(
	viewMode: ViewMode
): "original" | "comparison" {
	return viewMode === "diff" ? "comparison" : "original";
}

export function resolveDuckerwebImportView(
	currentView: ViewMode,
	source: "clipboard" | "file"
): ViewMode {
	switch (source) {
		case "clipboard":
		case "file":
			return "flow";
		default:
			return currentView;
	}
}

const DEFAULT_FILE_NAME = "Clipboard GhXml";

const initialState: DuckerwebState = {
	xmlData: undefined,
	isValidXml: false,
	xmlError: "",
	parsedData: null,
	viewMode: "flow",
	nodes: [],
	edges: [],
	error: "",
	isImporting: false,
	comparisonData: null,
	diffResult: null,
	diffError: "",
	isDiffing: false,
	fileName: "",
	comparisonFileName: "",
	comparisonRejected: false,
	matchByTypeGuid: false,
	diffNotice: "",
};

type DuckerwebAction =
	// Clear the original-import errors before a new paste/file read begins.
	| { type: "importStart" }
	| { type: "importError"; message: string }
	| {
			type: "ingestOriginal";
			xml: string;
			source: "clipboard" | "file";
			parsedData: ParsedGrasshopper;
			nodes: GHNode[];
			edges: Edge[];
			name?: string;
	  }
	// Clear the diff errors before a new comparison paste/file read begins.
	| { type: "comparisonStart" }
	| { type: "comparisonError"; message: string }
	| { type: "startComparisonView"; name?: string }
	| {
			type: "comparisonApplied";
			after: ParsedGrasshopper;
			result: GHDiffResult;
			notice: string;
	  }
	| { type: "comparisonRejected"; after: ParsedGrasshopper; message: string }
	| { type: "clearComparison" }
	| { type: "setViewMode"; value: SetStateAction<ViewMode> }
	| { type: "setMatchByTypeGuid"; enabled: boolean }
	| { type: "clearDiffNotice" }
	| { type: "reset" };

function duckerwebReducer(
	state: DuckerwebState,
	action: DuckerwebAction
): DuckerwebState {
	switch (action.type) {
		case "importStart":
			return { ...state, xmlError: "", error: "", isImporting: true };
		case "importError":
			return { ...state, xmlError: action.message, isImporting: false };
		case "ingestOriginal":
			return {
				...state,
				xmlData: action.xml,
				isValidXml: true,
				xmlError: "",
				parsedData: action.parsedData,
				viewMode: resolveDuckerwebImportView(state.viewMode, action.source),
				nodes: action.nodes,
				edges: action.edges,
				error: "",
				isImporting: false,
				comparisonData: null,
				diffResult: null,
				diffError: "",
				isDiffing: false,
				fileName: action.name ?? DEFAULT_FILE_NAME,
				comparisonFileName: "",
				comparisonRejected: false,
				diffNotice: "",
			};
		case "comparisonStart":
			return {
				...state,
				diffError: "",
				comparisonRejected: false,
				isDiffing: true,
			};
		case "comparisonError":
			return {
				...state,
				diffError: action.message,
				comparisonRejected: false,
				isDiffing: false,
			};
		case "startComparisonView":
			return {
				...state,
				comparisonFileName: action.name ?? DEFAULT_FILE_NAME,
				viewMode: "diff",
			};
		case "comparisonApplied":
			return {
				...state,
				comparisonData: action.after,
				comparisonRejected: false,
				diffResult: action.result,
				diffNotice: action.notice,
				diffError: "",
				isDiffing: false,
			};
		case "comparisonRejected":
			return {
				...state,
				comparisonRejected: true,
				comparisonData: action.after,
				diffResult: null,
				diffNotice: "",
				diffError: action.message,
				isDiffing: false,
			};
		case "clearComparison":
			return {
				...state,
				comparisonData: null,
				diffResult: null,
				diffError: "",
				isDiffing: false,
				comparisonFileName: "",
				comparisonRejected: false,
				diffNotice: "",
			};
		case "setViewMode":
			return {
				...state,
				viewMode:
					typeof action.value === "function"
						? action.value(state.viewMode)
						: action.value,
			};
		case "setMatchByTypeGuid":
			return { ...state, matchByTypeGuid: action.enabled };
		case "clearDiffNotice":
			return { ...state, diffNotice: "" };
		case "reset":
			return initialState;
	}
}

export function useDuckerwebState(): {
	state: DuckerwebState;
	actions: DuckerwebActions;
} {
	const [state, dispatch] = useReducer(duckerwebReducer, initialState);
	const { parsedData, comparisonData } = state;

	const activeRequest = useRef(0);
	const activeComparisonRequest = useRef(0);
	const importAbortRef = useRef<AbortController | null>(null);
	const comparisonAbortRef = useRef<AbortController | null>(null);
	// Clipboard and file imports resolve asynchronously, so the mode has to be
	// read when the diff runs — not when the import callback was created — or a
	// toggle made mid-read would be ignored by the diff it is meant to control.
	const matchModeRef = useRef<DiffMatchMode>("instance");

	const beginImportRequest = useCallback(() => {
		importAbortRef.current?.abort();
		const controller = new AbortController();
		importAbortRef.current = controller;
		const requestId = ++activeRequest.current;
		dispatch({ type: "importStart" });
		return { requestId, signal: controller.signal };
	}, []);

	const beginComparisonRequest = useCallback(() => {
		comparisonAbortRef.current?.abort();
		const controller = new AbortController();
		comparisonAbortRef.current = controller;
		const requestId = ++activeComparisonRequest.current;
		dispatch({ type: "comparisonStart" });
		return { requestId, signal: controller.signal };
	}, []);

	useEffect(() => {
		return () => {
			importAbortRef.current?.abort();
			comparisonAbortRef.current?.abort();
		};
	}, []);

	const applyComparisonResult = useCallback(
		async (
			before: ParsedGrasshopper,
			after: ParsedGrasshopper,
			mode: DiffMatchMode,
			requestId: number,
			signal: AbortSignal
		) => {
			try {
				const resolution = await computeDuckerwebDiffInWorker(
					before,
					after,
					mode,
					{ signal }
				);
				if (requestId !== activeComparisonRequest.current) return;
				if (!resolution.result) {
					dispatch({
						type: "comparisonRejected",
						after,
						message: formatOverlapRejection(
							resolution.overlap,
							resolution.failedTypeOverlap
						),
					});
					return;
				}
				dispatch({
					type: "comparisonApplied",
					after,
					result: resolution.result,
					notice: resolution.fellBackToType
						? "Instance IDs did not overlap enough, so Ducker matched components by type GUID instead."
						: "",
				});
			} catch (err) {
				if (
					isWorkerAbortError(err) ||
					requestId !== activeComparisonRequest.current
				) {
					return;
				}
				dispatch({
					type: "comparisonError",
					message: `Failed to compare definitions: ${err instanceof Error ? err.message : "Unknown error"}`,
				});
			}
		},
		[]
	);

	const commitOriginalImport = useCallback(
		(
			xml: string,
			source: "clipboard" | "file",
			parsed: ParsedGrasshopper,
			nodes: GHNode[],
			edges: Edge[],
			name?: string
		) => {
			// Any comparison already being read captured the previous original.
			// Invalidate it before committing this replacement so it cannot publish
			// a stale diff after the new original is visible.
			comparisonAbortRef.current?.abort();
			activeComparisonRequest.current += 1;
			dispatch({
				type: "ingestOriginal",
				xml,
				source,
				parsedData: parsed,
				nodes,
				edges,
				name,
			});
		},
		[]
	);

	/**
	 * Shared validation+state-update path used by both clipboard paste and
	 * file drop, so the UX is identical regardless of input source.
	 */
	const ingestXml = useCallback(
		async (
			xml: string,
			source: "clipboard" | "file",
			requestId: number,
			signal: AbortSignal,
			name?: string
		) => {
			try {
				const result = await importDuckerwebXmlInWorker(xml, {
					source,
					includeFlow: true,
					signal,
				});
				if (requestId !== activeRequest.current) return;
				if (!result.ok) {
					dispatch({ type: "importError", message: result.error });
					return;
				}
				commitOriginalImport(
					result.xml,
					source,
					result.parsedData,
					result.nodes,
					result.edges,
					name
				);
			} catch (err) {
				if (isWorkerAbortError(err) || requestId !== activeRequest.current) {
					return;
				}
				dispatch({
					type: "importError",
					message: `Failed to parse XML: ${err instanceof Error ? err.message : "Unknown error"}`,
				});
			}
		},
		[commitOriginalImport]
	);

	const ingestComparisonXml = useCallback(
		async (
			xml: string,
			source: "clipboard" | "file",
			requestId: number,
			signal: AbortSignal,
			name?: string
		) => {
			if (!parsedData) return;
			try {
				const result = await importDuckerwebXmlInWorker(xml, {
					source,
					includeFlow: false,
					signal,
				});
				if (requestId !== activeComparisonRequest.current) return;
				if (!result.ok) {
					// Leave any notice in place: it still describes the diff on screen.
					dispatch({ type: "comparisonError", message: result.error });
					return;
				}
				dispatch({ type: "startComparisonView", name });
				await applyComparisonResult(
					parsedData,
					result.parsedData,
					matchModeRef.current,
					requestId,
					signal
				);
			} catch (err) {
				if (
					isWorkerAbortError(err) ||
					requestId !== activeComparisonRequest.current
				) {
					return;
				}
				dispatch({
					type: "comparisonError",
					message: `Failed to parse XML: ${err instanceof Error ? err.message : "Unknown error"}`,
				});
			}
		},
		[applyComparisonResult, parsedData]
	);

	const applyPastedXml = useCallback(
		(text: string, requestId: number, signal: AbortSignal) => {
			if (requestId !== activeRequest.current) return;
			if (text.length === 0) {
				dispatch({ type: "importError", message: "Clipboard is empty" });
				return;
			}
			void ingestXml(text, "clipboard", requestId, signal);
		},
		[ingestXml]
	);

	const handlePastedXml = useCallback(
		(text: string) => {
			const { requestId, signal } = beginImportRequest();
			applyPastedXml(text, requestId, signal);
		},
		[applyPastedXml, beginImportRequest]
	);

	const handlePasteFromClipboard = useCallback(async () => {
		const { requestId, signal } = beginImportRequest();
		try {
			const text = await navigator.clipboard.readText();
			applyPastedXml(text, requestId, signal);
		} catch (err) {
			if (requestId !== activeRequest.current) return;
			dispatch({
				type: "importError",
				message: "Failed to read clipboard contents: \n" + String(err),
			});
		}
	}, [applyPastedXml, beginImportRequest]);

	const handleFileSelected = useCallback(
		async (pendingFile: File | Promise<File>) => {
			const { requestId, signal } = beginImportRequest();
			let file: File | undefined;
			try {
				// Register remote imports before downloading, so a newer paste, file,
				// or Clear also invalidates an in-flight sample download.
				file = await pendingFile;
				if (requestId !== activeRequest.current) return;
				const buffer = await file.arrayBuffer();
				if (requestId !== activeRequest.current) return;
				const result = await importDuckerwebFileInWorker(buffer, file.name, {
					includeFlow: true,
					signal,
				});
				if (requestId !== activeRequest.current) return;
				if (!result.ok) {
					dispatch({ type: "importError", message: result.error });
					return;
				}
				commitOriginalImport(
					result.xml,
					"file",
					result.parsedData,
					result.nodes,
					result.edges,
					file.name
				);
			} catch (err) {
				if (isWorkerAbortError(err) || requestId !== activeRequest.current) {
					return;
				}
				dispatch({
					type: "importError",
					message:
						err instanceof GhFileError
							? err.message
							: `Failed to import ${file ? `"${file.name}"` : "definition"}: \n${
									err instanceof Error ? err.message : String(err)
								}`,
				});
			}
		},
		[beginImportRequest, commitOriginalImport]
	);

	const handleClear = useCallback(() => {
		importAbortRef.current?.abort();
		comparisonAbortRef.current?.abort();
		activeRequest.current += 1;
		activeComparisonRequest.current += 1;
		matchModeRef.current = "instance";
		dispatch({ type: "reset" });
	}, []);

	const applyPastedComparisonXml = useCallback(
		(text: string, requestId: number, signal: AbortSignal) => {
			if (requestId !== activeComparisonRequest.current) return;
			if (text.length === 0) {
				dispatch({ type: "comparisonError", message: "Clipboard is empty" });
				return;
			}
			void ingestComparisonXml(text, "clipboard", requestId, signal);
		},
		[ingestComparisonXml]
	);

	const handlePastedComparisonXml = useCallback(
		(text: string) => {
			const { requestId, signal } = beginComparisonRequest();
			applyPastedComparisonXml(text, requestId, signal);
		},
		[applyPastedComparisonXml, beginComparisonRequest]
	);

	const handlePasteComparison = useCallback(async () => {
		const { requestId, signal } = beginComparisonRequest();
		try {
			const text = await navigator.clipboard.readText();
			applyPastedComparisonXml(text, requestId, signal);
		} catch (err) {
			if (requestId !== activeComparisonRequest.current) return;
			dispatch({
				type: "comparisonError",
				message: "Failed to read clipboard contents: \n" + String(err),
			});
		}
	}, [applyPastedComparisonXml, beginComparisonRequest]);

	const handleComparisonFileSelected = useCallback(
		async (file: File) => {
			if (!parsedData) return;
			const { requestId, signal } = beginComparisonRequest();
			try {
				const buffer = await file.arrayBuffer();
				if (requestId !== activeComparisonRequest.current) return;
				const result = await importDuckerwebFileInWorker(buffer, file.name, {
					includeFlow: false,
					signal,
				});
				if (requestId !== activeComparisonRequest.current) return;
				if (!result.ok) {
					dispatch({ type: "comparisonError", message: result.error });
					return;
				}
				dispatch({ type: "startComparisonView", name: file.name });
				await applyComparisonResult(
					parsedData,
					result.parsedData,
					matchModeRef.current,
					requestId,
					signal
				);
			} catch (err) {
				if (
					isWorkerAbortError(err) ||
					requestId !== activeComparisonRequest.current
				) {
					return;
				}
				dispatch({
					type: "comparisonError",
					message:
						err instanceof GhFileError
							? err.message
							: `Failed to read file "${file.name}": \n${
									err instanceof Error ? err.message : String(err)
								}`,
				});
			}
		},
		[applyComparisonResult, beginComparisonRequest, parsedData]
	);

	const handleClearComparison = useCallback(() => {
		comparisonAbortRef.current?.abort();
		activeComparisonRequest.current += 1;
		dispatch({ type: "clearComparison" });
	}, []);

	const setViewMode = useCallback<Dispatch<SetStateAction<ViewMode>>>(
		(value) => dispatch({ type: "setViewMode", value }),
		[]
	);

	const setMatchByTypeGuid = useCallback(
		(enabled: boolean) => {
			matchModeRef.current = enabled ? "type" : "instance";
			dispatch({ type: "setMatchByTypeGuid", enabled });
			if (!parsedData || !comparisonData) {
				dispatch({ type: "clearDiffNotice" });
				return;
			}
			const { requestId, signal } = beginComparisonRequest();
			void applyComparisonResult(
				parsedData,
				comparisonData,
				enabled ? "type" : "instance",
				requestId,
				signal
			);
		},
		[applyComparisonResult, beginComparisonRequest, comparisonData, parsedData]
	);

	const actions = useMemo<DuckerwebActions>(
		() => ({
			handlePasteFromClipboard,
			handlePastedXml,
			handleFileSelected,
			handlePasteComparison,
			handlePastedComparisonXml,
			handleComparisonFileSelected,
			handleClearComparison,
			handleClear,
			setViewMode,
			setMatchByTypeGuid,
		}),
		[
			handlePasteFromClipboard,
			handlePastedXml,
			handleFileSelected,
			handlePasteComparison,
			handlePastedComparisonXml,
			handleComparisonFileSelected,
			handleClearComparison,
			handleClear,
			setViewMode,
			setMatchByTypeGuid,
		]
	);

	return { state, actions };
}

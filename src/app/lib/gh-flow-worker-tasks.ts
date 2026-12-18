import type { Edge } from "@xyflow/react";
import { buildGhJson } from "parser/src/parser";
import type { ParsedGrasshopper } from "parser/src/types";
import {
	resolveDiffComparison,
	type DiffComparisonResolution,
	type DiffMatchMode,
} from "../duckerweb/gh-diff";
import { generateFlowData } from "../duckerweb/gh-flow-generator";
import type { GHNode } from "../duckerweb/types/type";
import { decodeAndParseGhFileBuffer, GhFileError } from "../utils/gh-file";
import {
	normalizeGhXmlForClipboard,
	validateAndParseGhXml,
} from "../utils/gh-xml";
import { compress } from "../utils/gzip";

export interface ScriptMetrics {
	GhVersion: string;
	componentsCount: number;
	uniqueCount: number;
	ghLibs: Array<{ name: string; author?: string; version: string }>;
}

export type MetricsAndFlowResult = {
	metrics: ScriptMetrics;
	nodes: GHNode[];
	edges: Edge[];
	parsed?: ParsedGrasshopper;
};

export type FlowResult = {
	nodes: GHNode[];
	edges: Edge[];
	parsed?: ParsedGrasshopper;
};

export type DuckerwebWorkerImportResult =
	| {
			ok: true;
			xml: string;
			parsedData: ParsedGrasshopper;
			nodes: GHNode[];
			edges: Edge[];
	  }
	| {
			ok: false;
			error: string;
	  };

export type GhFlowSyncWorkerTaskPayload =
	| {
			type: "metricsAndFlow";
			xml: string;
			includeParsed: boolean;
	  }
	| {
			type: "flow";
			xml: string;
			includeParsed?: boolean;
	  }
	| {
			type: "parse";
			xml: string;
	  }
	| {
			type: "normalizeClipboard";
			xml: string;
	  }
	| {
			type: "compress";
			xml: string;
	  }
	| {
			type: "duckerwebImportXml";
			xml: string;
			source: "clipboard" | "file";
			includeFlow: boolean;
			normalize?: boolean;
	  }
	| {
			type: "duckerwebDiff";
			before: ParsedGrasshopper;
			after: ParsedGrasshopper;
			mode: DiffMatchMode;
	  };

export type GhFlowWorkerTaskPayload =
	| GhFlowSyncWorkerTaskPayload
	| {
			type: "duckerwebImportFile";
			buffer: ArrayBuffer;
			fileName: string;
			includeFlow: boolean;
	  };

export type GhFlowWorkerResultMap = {
	metricsAndFlow: MetricsAndFlowResult;
	flow: FlowResult;
	parse: ParsedGrasshopper;
	normalizeClipboard: string;
	compress: Uint8Array<ArrayBuffer>;
	duckerwebImportXml: DuckerwebWorkerImportResult;
	duckerwebImportFile: DuckerwebWorkerImportResult;
	duckerwebDiff: DiffComparisonResolution;
};

export type GhFlowWorkerRequest = GhFlowWorkerTaskPayload & {
	id: number;
};

export type GhFlowWorkerResponse =
	| {
			id: number;
			ok: true;
			type: GhFlowWorkerTaskPayload["type"];
			result: GhFlowWorkerResultMap[GhFlowWorkerTaskPayload["type"]];
	  }
	| {
			id: number;
			ok: false;
			error: string;
	  };

export function extractScriptMetrics(parsed: ParsedGrasshopper): ScriptMetrics {
	const componentsCount = Object.keys(parsed.components).length;
	const guidSet = new Set<string>();
	for (const comp of Object.values(parsed.components)) {
		guidSet.add(comp.typeGuid);
	}

	return {
		GhVersion: parsed.version,
		componentsCount,
		uniqueCount: guidSet.size,
		ghLibs: parsed.metadata?.libraries ?? [],
	};
}

export function executeDuckerwebXmlImport(
	xml: string,
	options: {
		source: "clipboard" | "file";
		includeFlow: boolean;
		normalize?: boolean;
	}
): DuckerwebWorkerImportResult {
	const result = validateAndParseGhXml(xml, {
		normalize: options.normalize ?? false,
		includeVisuals: true,
	});
	if (!result.ok) {
		return {
			ok: false,
			error:
				result.kind === "validation"
					? `${options.source === "file" ? "Selected" : "Pasted"} GhXml is not valid: \n${result.errorMsg}`
					: `Failed to parse XML: ${result.errorMsg}`,
		};
	}

	if (!options.includeFlow) {
		return {
			ok: true,
			xml: result.xml,
			parsedData: result.parsedData,
			nodes: [],
			edges: [],
		};
	}

	const flowData = generateFlowData(result.parsedData);
	return {
		ok: true,
		xml: result.xml,
		parsedData: result.parsedData,
		nodes: flowData.nodes,
		edges: flowData.edges,
	};
}

export function executeGhFlowWorkerTask<T extends GhFlowSyncWorkerTaskPayload>(
	payload: T
): GhFlowWorkerResultMap[T["type"]] {
	switch (payload.type) {
		case "metricsAndFlow": {
			const parsed = buildGhJson(payload.xml, { includeVisuals: true });
			const metrics = extractScriptMetrics(parsed);
			const flowData = generateFlowData(parsed);
			const result: MetricsAndFlowResult = {
				metrics,
				nodes: flowData.nodes,
				edges: flowData.edges,
				...(payload.includeParsed ? { parsed } : {}),
			};
			return result as GhFlowWorkerResultMap[T["type"]];
		}
		case "flow": {
			const parsed = buildGhJson(payload.xml, { includeVisuals: true });
			const flowData = generateFlowData(parsed);
			const result: FlowResult = {
				nodes: flowData.nodes,
				edges: flowData.edges,
				...(payload.includeParsed ? { parsed } : {}),
			};
			return result as GhFlowWorkerResultMap[T["type"]];
		}
		case "parse": {
			return buildGhJson(payload.xml, {
				includeVisuals: true,
			}) as GhFlowWorkerResultMap[T["type"]];
		}
		case "normalizeClipboard": {
			return normalizeGhXmlForClipboard(
				payload.xml
			) as GhFlowWorkerResultMap[T["type"]];
		}
		case "compress": {
			return compress(payload.xml) as GhFlowWorkerResultMap[T["type"]];
		}
		case "duckerwebImportXml": {
			return executeDuckerwebXmlImport(payload.xml, {
				source: payload.source,
				includeFlow: payload.includeFlow,
				normalize: payload.normalize,
			}) as GhFlowWorkerResultMap[T["type"]];
		}
		case "duckerwebDiff": {
			return resolveDiffComparison(
				payload.before,
				payload.after,
				payload.mode
			) as GhFlowWorkerResultMap[T["type"]];
		}
	}
}

export async function executeGhFlowWorkerTaskAsync<
	T extends GhFlowWorkerTaskPayload,
>(payload: T): Promise<GhFlowWorkerResultMap[T["type"]]> {
	if (payload.type === "duckerwebImportFile") {
		try {
			const result = await decodeAndParseGhFileBuffer(
				payload.buffer,
				payload.fileName
			);
			if (!result.ok) {
				return {
					ok: false,
					error:
						result.kind === "validation"
							? `Selected GhXml is not valid: \n${result.errorMsg}`
							: `Failed to parse XML: ${result.errorMsg}`,
				} as GhFlowWorkerResultMap[T["type"]];
			}

			if (!payload.includeFlow) {
				const out: DuckerwebWorkerImportResult = {
					ok: true,
					xml: result.xml,
					parsedData: result.parsedData,
					nodes: [],
					edges: [],
				};
				return out as GhFlowWorkerResultMap[T["type"]];
			}

			const flowData = generateFlowData(result.parsedData);
			const out: DuckerwebWorkerImportResult = {
				ok: true,
				xml: result.xml,
				parsedData: result.parsedData,
				nodes: flowData.nodes,
				edges: flowData.edges,
			};
			return out as GhFlowWorkerResultMap[T["type"]];
		} catch (err) {
			return {
				ok: false,
				error:
					err instanceof GhFileError
						? err.message
						: `Failed to import "${payload.fileName}": \n${
								err instanceof Error ? err.message : String(err)
							}`,
			} as GhFlowWorkerResultMap[T["type"]];
		}
	}

	return executeGhFlowWorkerTask(payload) as GhFlowWorkerResultMap[T["type"]];
}

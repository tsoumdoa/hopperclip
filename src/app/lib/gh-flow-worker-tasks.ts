import type { Edge } from "@xyflow/react";
import { buildGhJson } from "parser/src/parser";
import type { ParsedGrasshopper } from "parser/src/types";
import { generateFlowData } from "../duckerweb/gh-flow-generator";
import type { GHNode } from "../duckerweb/types/type";
import { normalizeGhXmlForClipboard } from "../utils/gh-xml";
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

export type GhFlowWorkerTaskPayload =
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
	  };

export type GhFlowWorkerResultMap = {
	metricsAndFlow: MetricsAndFlowResult;
	flow: FlowResult;
	parse: ParsedGrasshopper;
	normalizeClipboard: string;
	compress: Uint8Array<ArrayBuffer>;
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

export function executeGhFlowWorkerTask<T extends GhFlowWorkerTaskPayload>(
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
	}
}

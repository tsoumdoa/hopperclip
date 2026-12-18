import { readFileSync } from "node:fs";
import type { Edge } from "@xyflow/react";
import { describe, expect, test } from "vitest";
import { buildGhJson } from "parser/src/parser";
import { generateFlowData } from "../gh-flow-generator";
import {
	buildConnectedHandleSet,
	isHandleConnected,
} from "./flow-perf-context";
import { buildOverviewScene, hitTestOverviewNode } from "./GHOverviewCanvas";
import {
	LARGE_GRAPH_EDGE_THRESHOLD,
	LARGE_GRAPH_NODE_THRESHOLD,
	LOW_DETAIL_ZOOM_THRESHOLD,
	resolveVisibleEdges,
	shouldOnlyRenderVisibleElements,
	shouldUseLowDetailZoom,
} from "./GHFlowCanvas";

describe("shouldOnlyRenderVisibleElements", () => {
	test("stays disabled for small and medium graphs", () => {
		expect(shouldOnlyRenderVisibleElements(0, 0)).toBe(false);
		expect(
			shouldOnlyRenderVisibleElements(
				LARGE_GRAPH_NODE_THRESHOLD - 1,
				LARGE_GRAPH_EDGE_THRESHOLD - 1
			)
		).toBe(false);
	});

	test("enables visible-only rendering when node or edge count crosses threshold", () => {
		expect(shouldOnlyRenderVisibleElements(LARGE_GRAPH_NODE_THRESHOLD, 0)).toBe(
			true
		);
		expect(shouldOnlyRenderVisibleElements(0, LARGE_GRAPH_EDGE_THRESHOLD)).toBe(
			true
		);
	});
});

describe("resolveVisibleEdges", () => {
	test("returns the original array reference when there are no hidden wires", () => {
		const edges: Edge[] = [
			{ id: "e1", source: "a", target: "b", data: { wireStyle: "normal" } },
			{ id: "e2", source: "b", target: "c", data: { wireStyle: "faint" } },
		];

		expect(resolveVisibleEdges(edges, false, "a")).toBe(edges);
		expect(resolveVisibleEdges(edges, true, null)).toBe(edges);
	});

	test("reveals only connected hidden wires for the selected node and preserves untouched edge objects", () => {
		const normal: Edge = {
			id: "e-normal",
			source: "a",
			target: "b",
			data: { wireStyle: "normal" },
		};
		const hiddenConnected: Edge = {
			id: "e-hidden-1",
			source: "a",
			target: "c",
			data: { wireStyle: "hidden" },
		};
		const hiddenUnrelated: Edge = {
			id: "e-hidden-2",
			source: "d",
			target: "e",
			data: { wireStyle: "hidden" },
		};
		const edges = [normal, hiddenConnected, hiddenUnrelated];

		const selectedA = resolveVisibleEdges(edges, false, "a");
		expect(selectedA[0]).toBe(normal);
		expect(selectedA[1].data?.isRevealed).toBe(true);
		expect(selectedA[2].data?.isRevealed).toBe(false);

		// Calling again with identical inputs keeps the same array reference.
		expect(resolveVisibleEdges(selectedA, false, "a")).toBe(selectedA);

		// Global reveal shows all hidden wires while keeping normal edge identity.
		const revealedAll = resolveVisibleEdges(selectedA, true, null);
		expect(revealedAll[0]).toBe(normal);
		expect(revealedAll[1].data?.isRevealed).toBe(true);
		expect(revealedAll[2].data?.isRevealed).toBe(true);
	});
});

describe("shouldUseLowDetailZoom", () => {
	test("only enables low-detail LOD on large graphs below the zoom threshold", () => {
		expect(shouldUseLowDetailZoom(0.15, false)).toBe(false);
		expect(shouldUseLowDetailZoom(LOW_DETAIL_ZOOM_THRESHOLD - 0.01, true)).toBe(
			true
		);
		expect(shouldUseLowDetailZoom(LOW_DETAIL_ZOOM_THRESHOLD, true)).toBe(false);
		expect(shouldUseLowDetailZoom(1, true)).toBe(false);
	});
});

describe("connected handle lookup", () => {
	test("identifies only ports referenced by edges while supporting unqualified edges", () => {
		const edges: Edge[] = [
			{
				id: "e1",
				source: "a",
				sourceHandle: "a.out",
				target: "b",
				targetHandle: "b.in",
			},
		];
		const connected = buildConnectedHandleSet(edges);

		expect(isHandleConnected(connected, "source", "a.out")).toBe(true);
		expect(isHandleConnected(connected, "target", "b.in")).toBe(true);
		expect(isHandleConnected(connected, "source", "a.unused")).toBe(false);
		expect(isHandleConnected(connected, "target", "b.unused")).toBe(false);
		expect(isHandleConnected(null, "source", "anything")).toBe(true);

		const unqualified = buildConnectedHandleSet([
			{ id: "e2", source: "a", target: "b" },
		]);
		expect(isHandleConnected(unqualified, "source", "a.out")).toBe(true);
		expect(isHandleConnected(unqualified, "target", undefined)).toBe(true);
	});
});

describe("pre-computed node dimensions and handles", () => {
	test("populates initialWidth, initialHeight, and handles for bounded components", () => {
		const xml = readFileSync("parser/sand/xmls/brep-area-Wire.xml", "utf8");
		const parsed = buildGhJson(xml, { includeVisuals: true });
		const { nodes } = generateFlowData(parsed);

		expect(nodes.length).toBeGreaterThan(0);
		for (const node of nodes) {
			expect(node.initialWidth).toBeGreaterThan(0);
			expect(node.initialHeight).toBeGreaterThan(0);
			expect(Array.isArray(node.handles)).toBe(true);
			const expectedCount =
				(node.data.inputs?.length ?? 0) + (node.data.outputs?.length ?? 0);
			expect(node.handles?.length).toBe(expectedCount);
		}
	});
});

describe("overview canvas scene indexing and hit testing", () => {
	test("indexes bounds, groups, diff rings, edges, and hit-tests topmost node", () => {
		const xml = readFileSync("parser/sand/xmls/three-grouped.xml", "utf8");
		const parsed = buildGhJson(xml, { includeVisuals: true });
		const { nodes, edges } = generateFlowData(parsed);

		const scene = buildOverviewScene(nodes, edges);
		expect(scene.groups.length).toBeGreaterThan(0);
		expect(scene.nodes.length).toBeGreaterThan(0);
		expect(scene.bounds).not.toBeNull();
		expect(scene.bounds!.width).toBeGreaterThan(0);
		expect(scene.bounds!.height).toBeGreaterThan(0);

		const target = scene.nodes[0];
		expect(
			hitTestOverviewNode(
				scene,
				target.x + target.w / 2,
				target.y + target.h / 2
			)
		).toBe(target.id);
		expect(hitTestOverviewNode(scene, -999999, -999999)).toBeNull();
	});
});

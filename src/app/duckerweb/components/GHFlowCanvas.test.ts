import type { Edge } from "@xyflow/react";
import { describe, expect, test } from "vitest";
import {
	LARGE_GRAPH_EDGE_THRESHOLD,
	LARGE_GRAPH_NODE_THRESHOLD,
	resolveVisibleEdges,
	shouldOnlyRenderVisibleElements,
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

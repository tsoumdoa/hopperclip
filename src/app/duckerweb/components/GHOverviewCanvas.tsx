import { memo, useLayoutEffect, useRef } from "react";
import { useViewportStore, type Edge } from "@xyflow/react";
import { grasshopperArgbToCss } from "../lib/grasshopper-color";
import { runtimePalette } from "../lib/runtime-palette";
import type { GHNode } from "../types/type";

export interface OverviewBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface OverviewNodeItem {
	id: string;
	x: number;
	y: number;
	w: number;
	h: number;
	type: string;
	isGroup: boolean;
	sideColor: string;
	centerColor: string;
	groupBg: string | null;
	swatchBg: string | null;
	inputWidth: number;
	outputWidth: number;
	isPlugin: boolean;
	diffColor: string | null;
	isUnchangedDiff: boolean;
	isGhost: boolean;
}

export interface OverviewEdgeItem {
	sx: number;
	sy: number;
	tx: number;
	ty: number;
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	stroke: string;
	strokeWidth: number;
	opacity: number;
	dashed: boolean;
	isNormalDefault: boolean;
}

export interface OverviewScene {
	groups: OverviewNodeItem[];
	nodes: OverviewNodeItem[];
	edges: OverviewEdgeItem[];
	bounds: OverviewBounds | null;
	nodeById: Map<string, OverviewNodeItem>;
}

const DEFAULT_EDGE_STROKE = "#555552";
const DEFAULT_EDGE_WIDTH = 1.5;

function parseNumericDimension(
	primary: number | undefined,
	styleValue: string | number | undefined,
	fallback: number
): number {
	if (typeof primary === "number" && primary > 0) return primary;
	if (typeof styleValue === "number" && styleValue > 0) return styleValue;
	if (typeof styleValue === "string") {
		const parsed = Number.parseFloat(styleValue);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return fallback;
}

function resolveDiffRingColor(className: string | undefined): {
	diffColor: string | null;
	isUnchangedDiff: boolean;
	isGhost: boolean;
} {
	if (!className) {
		return { diffColor: null, isUnchangedDiff: false, isGhost: false };
	}
	const isGhost = className.includes("gh-diff-filter-ghost");
	if (className.includes("gh-diff-node--added")) {
		return { diffColor: "#22c55e", isUnchangedDiff: false, isGhost };
	}
	if (className.includes("gh-diff-node--modified")) {
		return { diffColor: "#eab308", isUnchangedDiff: false, isGhost };
	}
	if (className.includes("gh-diff-node--removed")) {
		return { diffColor: "#ef4444", isUnchangedDiff: false, isGhost };
	}
	if (className.includes("gh-diff-node--layout")) {
		return { diffColor: "#60a5fa", isUnchangedDiff: false, isGhost };
	}
	if (className.includes("gh-diff-node--unchanged")) {
		return { diffColor: null, isUnchangedDiff: true, isGhost };
	}
	return { diffColor: null, isUnchangedDiff: false, isGhost };
}

/**
 * Pre-indexes nodes, groups, handle positions, edges, and overall bounds into
 * flat numeric records so the HiDPI 2D overview `<canvas>` can paint thousands
 * of Grasshopper components and wires in ~1–2 ms per frame.
 */
export function buildOverviewScene(
	nodes: readonly GHNode[],
	edges: readonly Edge[]
): OverviewScene {
	const groups: OverviewNodeItem[] = [];
	const items: OverviewNodeItem[] = [];
	const nodeById = new Map<string, OverviewNodeItem>();
	const sourceHandles = new Map<string, { x: number; y: number }>();
	const targetHandles = new Map<string, { x: number; y: number }>();

	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	for (const node of nodes) {
		const isGroup = node.type === "group";
		const x = node.position.x;
		const y = node.position.y;
		const w = parseNumericDimension(
			node.initialWidth ?? node.width,
			node.style?.width,
			isGroup ? 160 : 100
		);
		const h = parseNumericDimension(
			node.initialHeight ?? node.height,
			node.style?.height,
			isGroup ? 80 : 40
		);

		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x + w > maxX) maxX = x + w;
		if (y + h > maxY) maxY = y + h;

		const palette = runtimePalette(
			node.data.runtimeState ?? "normal",
			node.data.accentColor
		);
		const library = node.data.library;
		const pluginName = library?.replace(/ v[\d.]+$/, "");
		const isPlugin = Boolean(pluginName && pluginName !== "Grasshopper");
		const { diffColor, isUnchangedDiff, isGhost } = resolveDiffRingColor(
			node.className
		);

		const inputWidth =
			typeof node.data.inputWidth === "number"
				? Math.min(w * 0.45, Math.max(0, node.data.inputWidth))
				: node.data.inputs?.length
					? Math.min(w * 0.3, 24)
					: 0;
		const outputWidth =
			typeof node.data.outputWidth === "number"
				? Math.min(w * 0.45, Math.max(0, node.data.outputWidth))
				: node.data.outputs?.length
					? Math.min(w * 0.3, 24)
					: 0;

		const item: OverviewNodeItem = {
			id: node.id,
			x,
			y,
			w,
			h,
			type: node.type ?? "component",
			isGroup,
			sideColor: palette.side,
			centerColor: palette.center,
			groupBg: isGroup
				? grasshopperArgbToCss(node.data.groupColor, "rgba(180,180,180,0.18)")
				: null,
			swatchBg:
				node.type === "swatch"
					? grasshopperArgbToCss(
							typeof node.data.color === "string" ? node.data.color : undefined,
							"#dddddd"
						)
					: null,
			inputWidth,
			outputWidth,
			isPlugin,
			diffColor,
			isUnchangedDiff,
			isGhost,
		};

		nodeById.set(node.id, item);
		if (isGroup) {
			groups.push(item);
		} else {
			items.push(item);
		}

		if (node.handles) {
			for (const handle of node.handles) {
				if (!handle.id) continue;
				const pt = { x: x + handle.x, y: y + handle.y };
				if (handle.type === "source") {
					sourceHandles.set(handle.id, pt);
				} else {
					targetHandles.set(handle.id, pt);
				}
			}
		}
	}

	const overviewEdges: OverviewEdgeItem[] = [];
	for (const edge of edges) {
		const wireStyle =
			(edge.data?.wireStyle as "normal" | "faint" | "hidden" | undefined) ??
			"normal";
		const isHidden = wireStyle === "hidden";
		if (isHidden && !edge.data?.isRevealed && !edge.selected) {
			continue;
		}

		const srcNode = nodeById.get(edge.source);
		const tgtNode = nodeById.get(edge.target);
		if (!srcNode || !tgtNode) continue;

		const srcPt = edge.sourceHandle
			? sourceHandles.get(edge.sourceHandle)
			: undefined;
		const tgtPt = edge.targetHandle
			? targetHandles.get(edge.targetHandle)
			: undefined;

		const sx = srcPt ? srcPt.x : srcNode.x + srcNode.w;
		const sy = srcPt ? srcPt.y : srcNode.y + srcNode.h * 0.5;
		const tx = tgtPt ? tgtPt.x : tgtNode.x;
		const ty = tgtPt ? tgtPt.y : tgtNode.y + tgtNode.h * 0.5;

		const styleStroke =
			typeof edge.style?.stroke === "string"
				? edge.style.stroke
				: DEFAULT_EDGE_STROKE;
		const styleWidth =
			typeof edge.style?.strokeWidth === "number"
				? edge.style.strokeWidth
				: DEFAULT_EDGE_WIDTH;
		const baseOpacity = wireStyle === "faint" ? 0.28 : isHidden ? 0.32 : 1;
		const styleOpacity =
			typeof edge.style?.opacity === "number"
				? edge.style.opacity
				: baseOpacity;

		const stroke = edge.selected ? "#00a0ff" : styleStroke;
		const strokeWidth = edge.selected ? 2 : styleWidth;
		const opacity = edge.selected ? 1 : styleOpacity;
		const dashed = isHidden;
		const isNormalDefault =
			!dashed &&
			stroke === DEFAULT_EDGE_STROKE &&
			strokeWidth === DEFAULT_EDGE_WIDTH &&
			opacity === 1;

		const ctrlPad = Math.max(Math.abs(tx - sx) * 0.35, 25);
		overviewEdges.push({
			sx,
			sy,
			tx,
			ty,
			minX: Math.min(sx, tx) - ctrlPad,
			maxX: Math.max(sx, tx) + ctrlPad,
			minY: Math.min(sy, ty),
			maxY: Math.max(sy, ty),
			stroke,
			strokeWidth,
			opacity,
			dashed,
			isNormalDefault,
		});
	}

	const bounds =
		Number.isFinite(minX) && Number.isFinite(minY)
			? {
					x: minX,
					y: minY,
					width: Math.max(1, maxX - minX),
					height: Math.max(1, maxY - minY),
				}
			: null;

	return {
		groups,
		nodes: items,
		edges: overviewEdges,
		bounds,
		nodeById,
	};
}

/**
 * Hit-tests a flow-space coordinate against overview nodes (topmost first).
 */
export function hitTestOverviewNode(
	scene: OverviewScene,
	flowX: number,
	flowY: number
): string | null {
	for (let i = scene.nodes.length - 1; i >= 0; i -= 1) {
		const n = scene.nodes[i];
		if (
			flowX >= n.x &&
			flowX <= n.x + n.w &&
			flowY >= n.y &&
			flowY <= n.y + n.h
		) {
			return n.id;
		}
	}
	return null;
}

function drawOverviewNode(
	ctx: CanvasRenderingContext2D,
	n: OverviewNodeItem,
	zoom: number,
	isSelected: boolean
) {
	const alpha = n.isGhost ? 0.3 : n.isUnchangedDiff ? 0.42 : 1;
	if (alpha !== 1) ctx.globalAlpha = alpha;

	switch (n.type) {
		case "panel":
		case "value":
		case "valueList": {
			ctx.fillStyle = "#ffffff";
			ctx.fillRect(n.x, n.y, n.w, n.h);
			const headH = Math.min(16, n.h * 0.4);
			ctx.fillStyle = "#e8e8e8";
			ctx.fillRect(n.x, n.y, n.w, headH);
			ctx.strokeStyle = "#444444";
			ctx.lineWidth = Math.max(1, 1 / zoom);
			ctx.strokeRect(n.x, n.y, n.w, n.h);
			break;
		}
		case "slider":
		case "toggle": {
			const split = n.w * 0.45;
			ctx.fillStyle = "#b0ada6";
			ctx.fillRect(n.x, n.y, split, n.h);
			ctx.fillStyle = n.type === "toggle" ? "#444444" : "#d8d5ce";
			ctx.fillRect(n.x + split, n.y, n.w - split, n.h);
			ctx.strokeStyle = "#444444";
			ctx.lineWidth = Math.max(1, 1 / zoom);
			ctx.strokeRect(n.x, n.y, n.w, n.h);
			break;
		}
		case "swatch": {
			const colorW = n.outputWidth > 0 ? n.outputWidth : n.w * 0.28;
			ctx.fillStyle = "#b0ada6";
			ctx.fillRect(n.x, n.y, n.w - colorW, n.h);
			ctx.fillStyle = n.swatchBg ?? "#dddddd";
			ctx.fillRect(n.x + n.w - colorW, n.y, colorW, n.h);
			ctx.strokeStyle = "#444444";
			ctx.lineWidth = Math.max(1, 1 / zoom);
			ctx.strokeRect(n.x, n.y, n.w, n.h);
			break;
		}
		case "button": {
			const split = n.w * 0.6;
			ctx.fillStyle = "#b0ada6";
			ctx.fillRect(n.x, n.y, split, n.h);
			ctx.fillStyle = "#444444";
			ctx.fillRect(n.x + split, n.y, n.w - split, n.h);
			break;
		}
		case "relay": {
			ctx.fillStyle = n.sideColor;
			ctx.fillRect(n.x, n.y, n.w, n.h);
			ctx.strokeStyle = "#444444";
			ctx.lineWidth = Math.max(1, 1 / zoom);
			ctx.strokeRect(n.x, n.y, n.w, n.h);
			break;
		}
		case "scribble": {
			ctx.fillStyle = "rgba(31, 31, 31, 0.25)";
			ctx.fillRect(
				n.x + 2,
				n.y + n.h * 0.25,
				Math.max(4, n.w - 4),
				Math.max(3, n.h * 0.5)
			);
			break;
		}
		default: {
			// Component & script nodes: 3-column Grasshopper silhouette.
			ctx.fillStyle = n.sideColor;
			ctx.fillRect(n.x, n.y, n.w, n.h);
			const centerW = Math.max(4, n.w - n.inputWidth - n.outputWidth);
			ctx.fillStyle = n.centerColor;
			ctx.fillRect(n.x + n.inputWidth, n.y, centerW, n.h);
			ctx.strokeStyle = "#444444";
			ctx.lineWidth = Math.max(1, 1 / zoom);
			ctx.strokeRect(n.x, n.y, n.w, n.h);
			break;
		}
	}

	if (n.isPlugin) {
		ctx.strokeStyle = "rgba(130, 114, 150, 0.7)";
		ctx.lineWidth = Math.max(1.5, 1.5 / zoom);
		ctx.strokeRect(n.x - 1.5, n.y - 1.5, n.w + 3, n.h + 3);
	}

	if (n.diffColor) {
		const ring = Math.max(3, 2.5 / zoom);
		ctx.strokeStyle = n.diffColor;
		ctx.lineWidth = ring;
		ctx.strokeRect(n.x - ring, n.y - ring, n.w + ring * 2, n.h + ring * 2);
	} else if (isSelected) {
		const ring = Math.max(2, 2 / zoom);
		ctx.strokeStyle = "#00a0ff";
		ctx.lineWidth = ring;
		ctx.strokeRect(n.x - ring, n.y - ring, n.w + ring * 2, n.h + ring * 2);
	}

	if (alpha !== 1) ctx.globalAlpha = 1;
}

export const GHOverviewCanvas = memo(function GHOverviewCanvas({
	scene,
	selectedNodeId,
}: {
	scene: OverviewScene;
	selectedNodeId: string | null;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const {
		transform: [tx, ty, zoom],
		width,
		height,
	} = useViewportStore();

	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || width <= 0 || height <= 0 || zoom <= 0) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const backingW = Math.max(1, Math.round(width * dpr));
		const backingH = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== backingW || canvas.height !== backingH) {
			canvas.width = backingW;
			canvas.height = backingH;
		}

		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, backingW, backingH);
		ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * tx, dpr * ty);

		// Viewport frustum in flow coordinates for cheap culling.
		const pad = 40 / zoom;
		const viewMinX = -tx / zoom - pad;
		const viewMinY = -ty / zoom - pad;
		const viewMaxX = (width - tx) / zoom + pad;
		const viewMaxY = (height - ty) / zoom + pad;

		// Pass 1: Groups
		for (let i = 0; i < scene.groups.length; i += 1) {
			const g = scene.groups[i];
			if (
				g.x + g.w < viewMinX ||
				g.x > viewMaxX ||
				g.y + g.h < viewMinY ||
				g.y > viewMaxY
			) {
				continue;
			}
			const alpha = g.isGhost ? 0.3 : g.isUnchangedDiff ? 0.42 : 1;
			if (alpha !== 1) ctx.globalAlpha = alpha;
			if (g.groupBg) {
				ctx.fillStyle = g.groupBg;
				ctx.fillRect(g.x, g.y, g.w, g.h);
			}
			ctx.strokeStyle = g.diffColor ?? "#bbbbbb";
			ctx.lineWidth = g.diffColor
				? Math.max(3, 2.5 / zoom)
				: Math.max(1, 1 / zoom);
			ctx.strokeRect(g.x, g.y, g.w, g.h);
			if (alpha !== 1) ctx.globalAlpha = 1;
		}

		// Pass 2: Edges (batch standard wires into one GPU stroke call)
		if (scene.edges.length > 0) {
			ctx.strokeStyle = DEFAULT_EDGE_STROKE;
			ctx.lineWidth = Math.max(DEFAULT_EDGE_WIDTH, 1.1 / zoom);
			ctx.globalAlpha = 1;
			ctx.setLineDash([]);
			ctx.beginPath();
			let hasBatched = false;

			for (let i = 0; i < scene.edges.length; i += 1) {
				const e = scene.edges[i];
				if (
					!e.isNormalDefault ||
					e.maxX < viewMinX ||
					e.minX > viewMaxX ||
					e.maxY < viewMinY ||
					e.minY > viewMaxY
				) {
					continue;
				}
				const ctrl = Math.max(Math.abs(e.tx - e.sx) * 0.35, 25);
				ctx.moveTo(e.sx, e.sy);
				ctx.bezierCurveTo(e.sx + ctrl, e.sy, e.tx - ctrl, e.ty, e.tx, e.ty);
				hasBatched = true;
			}
			if (hasBatched) ctx.stroke();

			// Draw non-default edges (faint, revealed hidden, diff-colored, selected)
			for (let i = 0; i < scene.edges.length; i += 1) {
				const e = scene.edges[i];
				if (
					e.isNormalDefault ||
					e.maxX < viewMinX ||
					e.minX > viewMaxX ||
					e.maxY < viewMinY ||
					e.minY > viewMaxY
				) {
					continue;
				}
				const ctrl = Math.max(Math.abs(e.tx - e.sx) * 0.35, 25);
				ctx.strokeStyle = e.stroke;
				ctx.lineWidth = Math.max(e.strokeWidth, 1.1 / zoom);
				ctx.globalAlpha = e.opacity;
				ctx.setLineDash(e.dashed ? [4, 4] : []);
				ctx.beginPath();
				ctx.moveTo(e.sx, e.sy);
				ctx.bezierCurveTo(e.sx + ctrl, e.sy, e.tx - ctrl, e.ty, e.tx, e.ty);
				ctx.stroke();
			}
			ctx.globalAlpha = 1;
			ctx.setLineDash([]);
		}

		// Pass 3: Component nodes
		for (let i = 0; i < scene.nodes.length; i += 1) {
			const n = scene.nodes[i];
			if (
				n.x + n.w < viewMinX ||
				n.x > viewMaxX ||
				n.y + n.h < viewMinY ||
				n.y > viewMaxY
			) {
				continue;
			}
			drawOverviewNode(ctx, n, zoom, n.id === selectedNodeId);
		}
	}, [scene, selectedNodeId, tx, ty, zoom, width, height]);

	return (
		<canvas
			ref={canvasRef}
			aria-hidden="true"
			data-overview-canvas
			className="pointer-events-none absolute inset-0 z-[4] h-full w-full"
		/>
	);
});

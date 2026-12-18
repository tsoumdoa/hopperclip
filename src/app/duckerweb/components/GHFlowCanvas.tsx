import {
	startTransition,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type MouseEvent as ReactMouseEvent,
	type MutableRefObject,
} from "react";
import {
	ReactFlow,
	Background,
	BackgroundVariant,
	Controls,
	Panel,
	getViewportForBounds,
	useReactFlow,
	useViewportStore,
	type Edge,
	type NodeTypes,
	type EdgeTypes,
} from "@xyflow/react";
import { Eye, EyeOff } from "lucide-react";
import "@xyflow/react/dist/style.css";

import { GHPanelNode } from "./GHPanelNode";
import { GHComponentNode } from "./GHComponentNode";
import { GHScriptNode } from "./GHScriptNode";
import { GHSliderNode } from "./GHSliderNode";
import { GHValueListNode } from "./GHValueListNode";
import { GHToggleNode } from "./GHToggleNode";
import { GHSwatchNode } from "./GHSwatchNode";
import { GHButtonNode } from "./GHButtonNode";
import { GHGroupNode } from "./GHGroupNode";
import { GHRelayNode } from "./GHRelayNode";
import { GHScribbleNode } from "./GHScribbleNode";
import { GHEdge } from "./GHEdge";
import { GHCanvasOrigin } from "./GHCanvasOrigin";
import { withPluginHint } from "./GHPluginNode";
import {
	buildOverviewScene,
	GHOverviewCanvas,
	hitTestOverviewNode,
	type OverviewScene,
} from "./GHOverviewCanvas";
import {
	buildConnectedHandleSet,
	ConnectedHandlesContext,
	LowDetailContext,
} from "./flow-perf-context";
import type { GHFlowCanvasProps, GHNode } from "../types/type";

const EMPTY_NODES: GHNode[] = [];
const EMPTY_EDGES: Edge[] = [];
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const FIT_VIEW_PADDING = 0.0833;

export const LARGE_GRAPH_NODE_THRESHOLD = 150;
export const LARGE_GRAPH_EDGE_THRESHOLD = 250;
export const LOW_DETAIL_ZOOM_THRESHOLD = 0.38;

export function shouldOnlyRenderVisibleElements(
	nodeCount: number,
	edgeCount: number
): boolean {
	return (
		nodeCount >= LARGE_GRAPH_NODE_THRESHOLD ||
		edgeCount >= LARGE_GRAPH_EDGE_THRESHOLD
	);
}

export function shouldUseLowDetailZoom(
	zoom: number,
	isLargeGraph: boolean
): boolean {
	return isLargeGraph && zoom < LOW_DETAIL_ZOOM_THRESHOLD;
}

export function resolveVisibleEdges(
	edges: Edge[],
	revealHiddenWires: boolean,
	selectedNodeId: string | null
): Edge[] {
	let changed = false;
	const nextEdges = new Array<Edge>(edges.length);

	for (let i = 0; i < edges.length; i += 1) {
		const edge = edges[i];
		if (edge.data?.wireStyle !== "hidden") {
			nextEdges[i] = edge;
			continue;
		}

		const isRevealed =
			revealHiddenWires ||
			edge.source === selectedNodeId ||
			edge.target === selectedNodeId;
		if (edge.data?.isRevealed === isRevealed) {
			nextEdges[i] = edge;
			continue;
		}

		changed = true;
		nextEdges[i] = {
			...edge,
			data: {
				...edge.data,
				isRevealed,
			},
		};
	}

	return changed ? nextEdges : edges;
}

const baseNodeTypes: NodeTypes = {
	panel: GHPanelNode as NodeTypes[string],
	scribble: GHScribbleNode as NodeTypes[string],
	value: GHPanelNode as NodeTypes[string],
	component: GHComponentNode as NodeTypes[string],
	script: GHScriptNode as NodeTypes[string],
	slider: GHSliderNode as NodeTypes[string],
	valueList: GHValueListNode as NodeTypes[string],
	toggle: GHToggleNode as NodeTypes[string],
	swatch: GHSwatchNode as NodeTypes[string],
	button: GHButtonNode as NodeTypes[string],
	group: GHGroupNode as NodeTypes[string],
	relay: GHRelayNode as NodeTypes[string],
};

const nodeTypes: NodeTypes = Object.fromEntries(
	Object.entries(baseNodeTypes).map(([type, component]) => [
		type,
		withPluginHint(component),
	])
);

const edgeTypes: EdgeTypes = {
	default: GHEdge as EdgeTypes[string],
};

const DEFAULT_EDGE_OPTIONS = {
	type: "default",
} as const;

const FIT_VIEW_OPTIONS = {
	padding: "8.33%",
} as const;

const PRO_OPTIONS = {
	hideAttribution: true,
} as const;

function FocusOnNode({
	focus,
	overviewScene,
}: {
	focus: GHFlowCanvasProps["focus"];
	overviewScene: OverviewScene | null;
}) {
	const { fitView, fitBounds } = useReactFlow();

	useEffect(() => {
		if (!focus) return;
		const target = overviewScene?.nodeById.get(focus.nodeId);
		if (target) {
			void fitBounds(
				{ x: target.x, y: target.y, width: target.w, height: target.h },
				{ duration: 350, padding: 0.1429 }
			);
			return;
		}
		fitView({
			nodes: [{ id: focus.nodeId }],
			duration: 350,
			padding: "14.29%",
			maxZoom: 1.2,
		});
	}, [focus, fitBounds, fitView, overviewScene]);

	return null;
}

function LargeGraphViewportController({
	enabled,
	nodes,
	overviewScene,
	fitAllRef,
	screenToFlowRef,
}: {
	enabled: boolean;
	nodes: GHNode[];
	overviewScene: OverviewScene | null;
	fitAllRef: MutableRefObject<(() => void) | null>;
	screenToFlowRef: MutableRefObject<
		((point: { x: number; y: number }) => { x: number; y: number }) | null
	>;
}) {
	const { setViewport, screenToFlowPosition } = useReactFlow();
	const width = useViewportStore((state) => state.width);
	const height = useViewportStore((state) => state.height);
	const fittedNodesRef = useRef<GHNode[] | null>(null);

	useEffect(() => {
		screenToFlowRef.current = screenToFlowPosition;
		return () => {
			screenToFlowRef.current = null;
		};
	}, [screenToFlowPosition, screenToFlowRef]);

	const fitToBounds = useCallback(() => {
		const bounds = overviewScene?.bounds;
		if (!bounds || width <= 0 || height <= 0) return;
		const viewport = getViewportForBounds(
			bounds,
			width,
			height,
			MIN_ZOOM,
			MAX_ZOOM,
			FIT_VIEW_PADDING
		);
		void setViewport(viewport);
	}, [overviewScene, width, height, setViewport]);

	useEffect(() => {
		fitAllRef.current = enabled ? fitToBounds : null;
		return () => {
			fitAllRef.current = null;
		};
	}, [enabled, fitAllRef, fitToBounds]);

	useEffect(() => {
		if (!enabled) {
			fittedNodesRef.current = null;
			return;
		}
		if (width <= 0 || height <= 0 || !overviewScene?.bounds) return;
		if (fittedNodesRef.current === nodes) return;
		fittedNodesRef.current = nodes;
		fitToBounds();
	}, [enabled, nodes, overviewScene, width, height, fitToBounds]);

	return null;
}

function ZoomDetailSync({
	enabled,
	onChange,
}: {
	enabled: boolean;
	onChange: (lowDetail: boolean) => void;
}) {
	const isLowDetail = useViewportStore((state) => {
		if (!enabled) return false;
		// Keep large graphs in low-detail until the viewport has measured and
		// initial fitView has settled, avoiding a transient full-detail mount.
		if (state.width <= 0 || state.height <= 0) return true;
		return shouldUseLowDetailZoom(state.transform[2], enabled);
	});

	useEffect(() => {
		startTransition(() => {
			onChange(isLowDetail);
		});
	}, [isLowDetail, onChange]);

	return null;
}

export function GHFlowCanvas({ nodes, edges, focus }: GHFlowCanvasProps) {
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const [revealHiddenWires, setRevealHiddenWires] = useState(false);
	const fitAllRef = useRef<(() => void) | null>(null);
	const screenToFlowRef = useRef<
		((point: { x: number; y: number }) => { x: number; y: number }) | null
	>(null);

	const onlyRenderVisibleElements = shouldOnlyRenderVisibleElements(
		nodes.length,
		edges.length
	);
	const [isLowDetail, setIsLowDetail] = useState(onlyRenderVisibleElements);
	const isOverviewMode = onlyRenderVisibleElements && isLowDetail;

	useEffect(() => {
		setSelectedNodeId(null);
	}, [nodes]);

	useEffect(() => {
		if (!onlyRenderVisibleElements) {
			setIsLowDetail(false);
		}
	}, [onlyRenderVisibleElements]);

	const hasHiddenWires = useMemo(
		() => edges.some((edge) => edge.data?.wireStyle === "hidden"),
		[edges]
	);
	const visibleEdges = useMemo(
		() =>
			hasHiddenWires
				? resolveVisibleEdges(edges, revealHiddenWires, selectedNodeId)
				: edges,
		[edges, hasHiddenWires, revealHiddenWires, selectedNodeId]
	);
	const connectedHandles = useMemo(
		() => buildConnectedHandleSet(edges),
		[edges]
	);
	const overviewScene = useMemo(
		() =>
			onlyRenderVisibleElements
				? buildOverviewScene(nodes, visibleEdges)
				: null,
		[onlyRenderVisibleElements, nodes, visibleEdges]
	);

	const handleNodeClick = useCallback(
		(_: ReactMouseEvent, node: GHNode) => {
			if (!hasHiddenWires) return;
			setSelectedNodeId((current) => (current === node.id ? current : node.id));
		},
		[hasHiddenWires]
	);
	const handlePaneClick = useCallback(
		(event: ReactMouseEvent) => {
			if (!hasHiddenWires) return;
			if (isOverviewMode && overviewScene && screenToFlowRef.current) {
				const flowPoint = screenToFlowRef.current({
					x: event.clientX,
					y: event.clientY,
				});
				const hitId = hitTestOverviewNode(
					overviewScene,
					flowPoint.x,
					flowPoint.y
				);
				setSelectedNodeId(hitId);
				return;
			}
			setSelectedNodeId(null);
		},
		[hasHiddenWires, isOverviewMode, overviewScene]
	);
	const handleToggleHiddenWires = useCallback(() => {
		setRevealHiddenWires((current) => !current);
	}, []);
	const handleControlsFitView = useCallback(() => {
		fitAllRef.current?.();
	}, []);

	const containerClass = [
		"gh-canvas-container",
		onlyRenderVisibleElements && "gh-canvas--large",
		isLowDetail && "gh-canvas--low-detail",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div className={containerClass} data-posthog-block>
			<ConnectedHandlesContext.Provider value={connectedHandles}>
				<LowDetailContext.Provider value={isLowDetail}>
					<ReactFlow
						nodes={isOverviewMode ? EMPTY_NODES : nodes}
						edges={isOverviewMode ? EMPTY_EDGES : visibleEdges}
						nodeTypes={nodeTypes}
						edgeTypes={edgeTypes}
						defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
						fitView={!onlyRenderVisibleElements}
						fitViewOptions={FIT_VIEW_OPTIONS}
						minZoom={MIN_ZOOM}
						maxZoom={MAX_ZOOM}
						proOptions={PRO_OPTIONS}
						forceColorMode="dark"
						nodesDraggable={false}
						nodesConnectable={false}
						edgesReconnectable={false}
						connectOnClick={false}
						onlyRenderVisibleElements={onlyRenderVisibleElements}
						onNodeClick={handleNodeClick}
						onPaneClick={handlePaneClick}
					>
						<Background
							variant={BackgroundVariant.Lines}
							gap={50}
							size={1}
							bgColor="#cbc9c8"
							color="#bbb8af"
						/>
						<GHCanvasOrigin />
						{isOverviewMode && overviewScene && (
							<GHOverviewCanvas
								scene={overviewScene}
								selectedNodeId={selectedNodeId}
							/>
						)}
						<Controls
							onFitView={
								onlyRenderVisibleElements ? handleControlsFitView : undefined
							}
						/>
						<Panel position="top-right">
							<button
								type="button"
								aria-pressed={revealHiddenWires}
								title={
									revealHiddenWires
										? "Hide hidden wires"
										: "Reveal hidden wires"
								}
								onClick={handleToggleHiddenWires}
								className="flex items-center gap-1.5 rounded border border-[#8d8b86] bg-[#e5e3de]/95 px-2.5 py-1.5 text-xs font-medium text-[#3f3f3c] shadow-sm transition-colors hover:bg-white"
							>
								{revealHiddenWires ? <EyeOff size={14} /> : <Eye size={14} />}
								Hidden wires
							</button>
						</Panel>
						{isOverviewMode && (
							<Panel position="bottom-right">
								<span className="pointer-events-none rounded border border-[#8d8b86]/70 bg-[#e5e3de]/90 px-2 py-1 text-[11px] font-medium text-[#4a4a46] shadow-sm">
									Canvas overview · zoom in for labels
								</span>
							</Panel>
						)}
						<LargeGraphViewportController
							enabled={onlyRenderVisibleElements}
							nodes={nodes}
							overviewScene={overviewScene}
							fitAllRef={fitAllRef}
							screenToFlowRef={screenToFlowRef}
						/>
						<ZoomDetailSync
							enabled={onlyRenderVisibleElements}
							onChange={setIsLowDetail}
						/>
						<FocusOnNode focus={focus} overviewScene={overviewScene} />
					</ReactFlow>
				</LowDetailContext.Provider>
			</ConnectedHandlesContext.Provider>
		</div>
	);
}

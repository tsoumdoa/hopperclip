import {
	startTransition,
	useCallback,
	useEffect,
	useMemo,
	useState,
	type MouseEvent as ReactMouseEvent,
} from "react";
import {
	ReactFlow,
	Background,
	BackgroundVariant,
	Controls,
	Panel,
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
	buildConnectedHandleSet,
	ConnectedHandlesContext,
	LowDetailContext,
} from "./flow-perf-context";
import type { GHFlowCanvasProps, GHNode } from "../types/type";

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

function FocusOnNode({ focus }: { focus: GHFlowCanvasProps["focus"] }) {
	const { fitView } = useReactFlow();

	useEffect(() => {
		if (!focus) return;
		fitView({
			nodes: [{ id: focus.nodeId }],
			duration: 350,
			padding: "14.29%",
			maxZoom: 1.2,
		});
	}, [focus, fitView]);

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

	const onlyRenderVisibleElements = shouldOnlyRenderVisibleElements(
		nodes.length,
		edges.length
	);
	const [isLowDetail, setIsLowDetail] = useState(onlyRenderVisibleElements);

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

	const handleNodeClick = useCallback(
		(_: ReactMouseEvent, node: GHNode) => {
			if (!hasHiddenWires) return;
			setSelectedNodeId((current) => (current === node.id ? current : node.id));
		},
		[hasHiddenWires]
	);
	const handlePaneClick = useCallback(() => {
		if (!hasHiddenWires) return;
		setSelectedNodeId(null);
	}, [hasHiddenWires]);
	const handleToggleHiddenWires = useCallback(() => {
		setRevealHiddenWires((current) => !current);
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
						nodes={nodes}
						edges={visibleEdges}
						nodeTypes={nodeTypes}
						edgeTypes={edgeTypes}
						defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
						fitView
						fitViewOptions={FIT_VIEW_OPTIONS}
						minZoom={0.1}
						maxZoom={4}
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
						<Controls />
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
						<ZoomDetailSync
							enabled={onlyRenderVisibleElements}
							onChange={setIsLowDetail}
						/>
						<FocusOnNode focus={focus} />
					</ReactFlow>
				</LowDetailContext.Provider>
			</ConnectedHandlesContext.Provider>
		</div>
	);
}

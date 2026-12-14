import {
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
import type { GHFlowCanvasProps, GHNode } from "../types/type";

export const LARGE_GRAPH_NODE_THRESHOLD = 150;
export const LARGE_GRAPH_EDGE_THRESHOLD = 250;

export function shouldOnlyRenderVisibleElements(
	nodeCount: number,
	edgeCount: number
): boolean {
	return (
		nodeCount >= LARGE_GRAPH_NODE_THRESHOLD ||
		edgeCount >= LARGE_GRAPH_EDGE_THRESHOLD
	);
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

export function GHFlowCanvas({ nodes, edges, focus }: GHFlowCanvasProps) {
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const [revealHiddenWires, setRevealHiddenWires] = useState(false);

	useEffect(() => {
		setSelectedNodeId(null);
	}, [nodes]);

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
	const onlyRenderVisibleElements = shouldOnlyRenderVisibleElements(
		nodes.length,
		edges.length
	);

	const handleNodeClick = useCallback((_: ReactMouseEvent, node: GHNode) => {
		setSelectedNodeId(node.id);
	}, []);
	const handlePaneClick = useCallback(() => {
		setSelectedNodeId(null);
	}, []);

	return (
		<div className="gh-canvas-container" data-posthog-block>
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
							revealHiddenWires ? "Hide hidden wires" : "Reveal hidden wires"
						}
						onClick={() => setRevealHiddenWires((current) => !current)}
						className="flex items-center gap-1.5 rounded border border-[#8d8b86] bg-[#e5e3de]/95 px-2.5 py-1.5 text-xs font-medium text-[#3f3f3c] shadow-sm transition-colors hover:bg-white"
					>
						{revealHiddenWires ? <EyeOff size={14} /> : <Eye size={14} />}
						Hidden wires
					</button>
				</Panel>
				<FocusOnNode focus={focus} />
			</ReactFlow>
		</div>
	);
}

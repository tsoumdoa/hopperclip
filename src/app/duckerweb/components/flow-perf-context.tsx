import { createContext, useContext } from "react";
import type { Edge } from "@xyflow/react";

const UNQUALIFIED_SOURCE = "source:*";
const UNQUALIFIED_TARGET = "target:*";

/**
 * Builds a lookup set of every handle ID actively referenced by at least one
 * edge so read-only canvases can skip mounting full ReactFlow `<Handle>` store
 * subscriptions on unconnected ports while keeping identical visuals.
 */
export function buildConnectedHandleSet(edges: readonly Edge[]): Set<string> {
	const connected = new Set<string>();
	for (const edge of edges) {
		if (edge.sourceHandle) {
			connected.add(`source:${edge.sourceHandle}`);
		} else {
			connected.add(UNQUALIFIED_SOURCE);
		}
		if (edge.targetHandle) {
			connected.add(`target:${edge.targetHandle}`);
		} else {
			connected.add(UNQUALIFIED_TARGET);
		}
	}
	return connected;
}

export function isHandleConnected(
	connectedHandles: ReadonlySet<string> | null,
	type: "source" | "target",
	id: string | undefined
): boolean {
	if (connectedHandles === null) return true;
	if (!id) {
		return connectedHandles.has(
			type === "source" ? UNQUALIFIED_SOURCE : UNQUALIFIED_TARGET
		);
	}
	return (
		connectedHandles.has(`${type}:${id}`) ||
		connectedHandles.has(
			type === "source" ? UNQUALIFIED_SOURCE : UNQUALIFIED_TARGET
		)
	);
}

export const ConnectedHandlesContext =
	createContext<ReadonlySet<string> | null>(null);

export const LowDetailContext = createContext<boolean>(false);

export function useIsHandleConnected(
	type: "source" | "target",
	id: string | undefined
): boolean {
	const connectedHandles = useContext(ConnectedHandlesContext);
	return isHandleConnected(connectedHandles, type, id);
}

export function useIsLowDetail(): boolean {
	return useContext(LowDetailContext);
}

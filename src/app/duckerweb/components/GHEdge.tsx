import { memo } from "react";
import { BaseEdge, getBezierPath } from "@xyflow/react";
import type { GHEdgeProps } from "../types/type";

export const GHEdge = memo(function GHEdge({
	sourceX,
	sourceY,
	targetX,
	targetY,
	sourcePosition,
	targetPosition,
	selected,
	style,
	data,
}: GHEdgeProps) {
	const wireStyle = data?.wireStyle ?? "normal";
	const isHidden = wireStyle === "hidden";
	const isVisible = !isHidden || data?.isRevealed;

	if (!isVisible && !selected) {
		return null;
	}

	const [edgePath] = getBezierPath({
		sourceX,
		sourceY,
		sourcePosition,
		targetX,
		targetY,
		targetPosition,
		curvature: 0.35,
	});

	return (
		<BaseEdge
			path={edgePath}
			interactionWidth={0}
			style={{
				stroke: "#555552",
				strokeWidth: 1.5,
				opacity: wireStyle === "faint" ? 0.28 : isHidden ? 0.32 : 1,
				strokeDasharray: isHidden ? "4 4" : undefined,
				pointerEvents: "none",
				...(isHidden ? { transition: "opacity 160ms ease" } : undefined),
				...style,
				...(selected && { stroke: "#00a0ff", strokeWidth: 2, opacity: 1 }),
			}}
		/>
	);
});

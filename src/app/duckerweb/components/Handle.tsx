import { memo } from "react";
import { Handle, Position } from "@xyflow/react";
import { HANDLE_SIZE, HANDLE_STROKE } from "./constants";
import type { GHHandleProps } from "../types/type";
import { useIsHandleConnected } from "./flow-perf-context";

export const GHHandle = memo(function GHHandle({
	variant,
	position,
	type,
	id,
	className = "",
	detached = false,
}: GHHandleProps) {
	const connected = useIsHandleConnected(type, id);

	if (variant === "compact") {
		const compactStyle = {
			borderColor: HANDLE_STROKE,
			clipPath: "inset(0 0 0 50%)",
		};
		if (!connected) {
			return (
				<span
					aria-hidden="true"
					className={`pointer-events-none absolute top-1/2 ${position === "left" ? "left-0 -translate-x-1/2" : "right-0 translate-x-1/2"} h-[9px] w-[9px] -translate-y-1/2 rounded-full border bg-[#aaa] ${className}`}
					style={compactStyle}
				/>
			);
		}
		return (
			<Handle
				type={type}
				position={position === "left" ? Position.Left : Position.Right}
				id={id}
				className={`!h-[9px] !w-[9px] !rounded-full !border !bg-[#aaa] ${className}`}
				style={compactStyle}
			/>
		);
	}

	const borderRadius = type === "target" ? "50%" : "80%";
	const transform = detached
		? position === "left"
			? "translate(-50%, -50%)"
			: "translate(50%, -50%)"
		: position === "left"
			? "translateX(-50%)"
			: "translateX(50%)";
	const detailedStyle = {
		width: HANDLE_SIZE,
		height: HANDLE_SIZE,
		flexShrink: 0,
		borderRadius,
		border: `2.2px solid ${HANDLE_STROKE}`,
		background: "#fff",
		clipPath:
			Position.Left === position ? "inset(0 50% 0 0)" : "inset(0 0 0 50%)",
		transform,
	};

	if (!connected) {
		return (
			<span
				aria-hidden="true"
				className={`pointer-events-none inline-block ${
					detached
						? position === "left"
							? "absolute top-1/2 left-0"
							: "absolute top-1/2 right-0"
						: "relative"
				} ${className}`}
				style={detailedStyle}
			/>
		);
	}

	return (
		<Handle
			type={type}
			position={position === "left" ? Position.Left : Position.Right}
			id={id}
			className={`pointer-events-auto ${detached ? "" : "relative! top-auto! left-auto! translate-x-0! translate-y-0!"} ${className}`}
			style={detailedStyle}
		/>
	);
});

import { memo } from "react";
import type { NodeProps, NodeTypes } from "@xyflow/react";
import { Puzzle } from "lucide-react";
import type { GHNode } from "../types/type";
import { useIsLowDetail } from "./flow-perf-context";

export function withPluginHint(
	NodeComponent: NodeTypes[string]
): NodeTypes[string] {
	return memo(function GHPluginNode(props: NodeProps<GHNode>) {
		const isLowDetail = useIsLowDetail();
		const library = props.data.library;
		const name = library?.replace(/ v[\d.]+$/, "");
		// The library table can also contain Grasshopper itself.
		if (!name || name === "Grasshopper") {
			return <NodeComponent {...props} />;
		}

		return (
			<div
				className="relative h-full w-full rounded outline-1 outline-offset-1 outline-[#827296]/60"
				data-plugin-library={library}
			>
				{!isLowDetail && (
					<span
						title={`Plugin: ${library}`}
						aria-label={`Plugin: ${library}`}
						className="nodrag nopan nokey absolute bottom-[calc(100%+5px)] left-1/2 z-10 flex max-w-36 -translate-x-1/2 items-center gap-1 rounded border border-[#a99ab7]/60 bg-[#e8e2ee]/95 px-1 py-0.5 text-[9px] leading-none text-[#655473] shadow-sm"
					>
						<Puzzle size={9} className="shrink-0" aria-hidden="true" />
						<span className="truncate">{name}</span>
					</span>
				)}
				<NodeComponent {...props} />
			</div>
		);
	});
}

import { Component, lazy, Suspense, useEffect, type ReactNode } from "react";
import type { Edge } from "@xyflow/react";
import { cn } from "@/lib/utils";
import type { GHNode } from "../duckerweb/types/type";

const loadGHFlowCanvas = () =>
	import("../duckerweb/components/GHFlowCanvas").then((module) => ({
		default: module.GHFlowCanvas,
	}));

const LazyGHFlowCanvas = lazy(loadGHFlowCanvas);

function FlowLoadingFallback() {
	return (
		<div className="flex h-full items-center justify-center">
			<span className="text-neutral-400">Loading flow...</span>
		</div>
	);
}

class FlowCanvasErrorBoundary extends Component<
	{ resetKey: unknown; children: ReactNode },
	{ hasError: boolean }
> {
	state = { hasError: false };

	static getDerivedStateFromError() {
		return { hasError: true };
	}

	componentDidUpdate(prevProps: { resetKey: unknown }) {
		if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
			this.setState({ hasError: false });
		}
	}

	render() {
		if (this.state.hasError) {
			return (
				<div className="flex h-full items-center justify-center px-6 text-center">
					<span className="text-red-400">Failed to load flow canvas</span>
				</div>
			);
		}
		return this.props.children;
	}
}

export function GhFlowView(props: {
	nodes: GHNode[];
	edges: Edge[];
	loading?: boolean;
	errorMessage?: string;
	emptyMessage?: string;
	className?: string;
}) {
	useEffect(() => {
		if (props.loading) {
			void loadGHFlowCanvas().catch(() => {});
		}
	}, [props.loading]);

	return (
		<div className={cn("h-full min-h-0", props.className)}>
			{props.loading ? (
				<FlowLoadingFallback />
			) : props.errorMessage ? (
				<div className="flex h-full items-center justify-center px-6 text-center">
					<span className="text-red-400">{props.errorMessage}</span>
				</div>
			) : props.nodes.length > 0 ? (
				<FlowCanvasErrorBoundary resetKey={props.nodes}>
					<Suspense fallback={<FlowLoadingFallback />}>
						<LazyGHFlowCanvas nodes={props.nodes} edges={props.edges} />
					</Suspense>
				</FlowCanvasErrorBoundary>
			) : (
				<div className="flex h-full items-center justify-center px-6 text-center">
					<span className="text-neutral-500">
						{props.emptyMessage ?? "No flow data available"}
					</span>
				</div>
			)}
		</div>
	);
}

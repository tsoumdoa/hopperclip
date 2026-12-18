import { useEffect, useMemo, useRef, useState } from "react";
import type { ParsedGrasshopper } from "parser/src/types";
import type { ParsedComponent } from "../types/type";
import { ComponentCard } from "./ComponentCard";

export const COMPONENT_LIST_BATCH_SIZE = 80;

interface ComponentListProps {
	parsedData: ParsedGrasshopper;
}

export function ComponentList({ parsedData }: ComponentListProps) {
	const components = useMemo<ParsedComponent[]>(
		() =>
			Object.values(parsedData.components).map((c) => ({
				id: c.id,
				type: c.type,
				nickName: c.nickName,
				description: c.description,
				library: c.library,
				inputs: c.inputs,
				outputs: c.outputs,
			})),
		[parsedData]
	);

	const [visibleCount, setVisibleCount] = useState(COMPONENT_LIST_BATCH_SIZE);
	const sentinelRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		setVisibleCount(COMPONENT_LIST_BATCH_SIZE);
	}, [parsedData]);

	const hasMore = visibleCount < components.length;

	useEffect(() => {
		if (!hasMore) return;
		const sentinel = sentinelRef.current;
		if (!sentinel || typeof IntersectionObserver === "undefined") return;

		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setVisibleCount((current) =>
						Math.min(components.length, current + COMPONENT_LIST_BATCH_SIZE)
					);
				}
			},
			{ rootMargin: "400px 0px" }
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, [components.length, hasMore]);

	const visibleComponents = useMemo(
		() => components.slice(0, visibleCount),
		[components, visibleCount]
	);

	return (
		<div>
			{parsedData.metadata?.libraries &&
				parsedData.metadata.libraries.length > 0 && (
					<div className="mb-4 flex flex-wrap gap-2">
						{parsedData.metadata.libraries.map((lib, idx) => (
							<span
								key={idx}
								className="rounded-full bg-purple-900/30 px-3 py-1 text-xs font-medium text-purple-400"
							>
								{lib.name}
							</span>
						))}
					</div>
				)}
			<p className="mb-4 text-neutral-400">
				Found {components.length} component(s)
				{hasMore && (
					<span className="ml-2 text-xs text-neutral-500">
						(showing {visibleComponents.length} of {components.length})
					</span>
				)}
			</p>
			<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
				{visibleComponents.map((comp) => (
					<ComponentCard key={comp.id} component={comp} />
				))}
			</div>
			{hasMore && (
				<div
					ref={sentinelRef}
					className="mt-6 flex items-center justify-center gap-3 pb-4"
				>
					<button
						type="button"
						onClick={() =>
							setVisibleCount((current) =>
								Math.min(components.length, current + COMPONENT_LIST_BATCH_SIZE)
							)
						}
						className="rounded-lg border border-neutral-800 bg-neutral-900 px-4 py-2 text-xs font-medium text-neutral-300 transition-colors hover:border-neutral-700 hover:text-white"
					>
						Show more ({components.length - visibleComponents.length} remaining)
					</button>
					<button
						type="button"
						onClick={() => setVisibleCount(components.length)}
						className="rounded-lg px-3 py-2 text-xs font-medium text-neutral-500 transition-colors hover:text-neutral-200"
					>
						Show all
					</button>
				</div>
			)}
		</div>
	);
}

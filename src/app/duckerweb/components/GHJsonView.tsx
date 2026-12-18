import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { ParsedGrasshopper } from "parser/src/types";
import { useHighlightedCode } from "../lib/use-highlighted-code";

/**
 * Above this character threshold, syntax-highlighting with Shiki and sanitising
 * the resulting HTML string via DOMPurify produces tens of megabytes of DOM
 * spans and freezes the tab. Fall back to a virtualized plain-text viewer.
 */
export const JSON_HIGHLIGHT_CHAR_LIMIT = 150_000;
const LINE_HEIGHT_PX = 18;
const OVERSCAN_LINES = 25;

export function shouldVirtualizeJson(jsonLength: number): boolean {
	return jsonLength > JSON_HIGHLIGHT_CHAR_LIMIT;
}

export function computeJsonVisibleRange(
	scrollTop: number,
	viewportHeight: number,
	totalLines: number
): { start: number; end: number } {
	if (totalLines <= 0) return { start: 0, end: 0 };
	const visibleCount = Math.max(1, Math.ceil(viewportHeight / LINE_HEIGHT_PX));
	const rawStart = Math.floor(scrollTop / LINE_HEIGHT_PX);
	const start = Math.max(0, rawStart - OVERSCAN_LINES);
	const end = Math.min(totalLines, rawStart + visibleCount + OVERSCAN_LINES);
	return { start, end };
}

function formatByteSize(charCount: number): string {
	if (charCount >= 1024 * 1024) {
		return `${(charCount / (1024 * 1024)).toFixed(2)} MB`;
	}
	return `${Math.round(charCount / 1024)} KB`;
}

function HighlightedJsonView({ json }: { json: string }) {
	// Sanitised with DOMPurify inside the hook.
	const html = useHighlightedCode(json, "json");

	return (
		<div className="gh-json-viewer mb-6 w-full overflow-x-hidden rounded-lg border border-neutral-800 bg-[#1e1e2e]">
			<div className="mx-auto w-full max-w-4xl p-4">
				{html ? (
					<div
						className="text-xs leading-relaxed"
						dangerouslySetInnerHTML={{ __html: html }}
					/>
				) : (
					<pre className="font-mono text-xs text-neutral-500">
						Loading syntax highlighter...
					</pre>
				)}
			</div>
		</div>
	);
}

function VirtualizedJsonView({ json }: { json: string }) {
	const lines = useMemo(() => json.split("\n"), [json]);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewportHeight, setViewportHeight] = useState(640);
	const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
		"idle"
	);
	useEffect(() => {
		if (copyStatus === "idle") return;
		const timer = setTimeout(() => setCopyStatus("idle"), 2000);
		return () => clearTimeout(timer);
	}, [copyStatus]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		el.scrollTop = 0;
		setScrollTop(0);
		setViewportHeight(el.clientHeight || 640);

		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			setViewportHeight(el.clientHeight || 640);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [json]);

	const handleScroll = useCallback(() => {
		const el = scrollRef.current;
		if (el) setScrollTop(el.scrollTop);
	}, []);

	const handleCopy = async () => {
		try {
			await navigator.clipboard.writeText(json);
			setCopyStatus("copied");
		} catch {
			setCopyStatus("failed");
		}
	};

	const { start, end } = computeJsonVisibleRange(
		scrollTop,
		viewportHeight,
		lines.length
	);
	const visibleSlice = useMemo(
		() => lines.slice(start, end),
		[lines, start, end]
	);
	const totalHeight = lines.length * LINE_HEIGHT_PX;
	const lineNumberWidth = `${String(lines.length).length + 2}ch`;

	return (
		<div className="gh-json-viewer mb-6 flex w-full flex-col overflow-hidden rounded-lg border border-neutral-800 bg-[#1e1e2e]">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 px-4 py-2.5 text-xs text-neutral-400">
				<span>
					{formatByteSize(json.length)} · {lines.length.toLocaleString()} lines
					· virtualized plain view for large definitions
				</span>
				<button
					type="button"
					onClick={handleCopy}
					className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-900/70 px-2.5 py-1 text-xs font-medium text-neutral-200 transition-colors hover:border-neutral-600 hover:text-white"
				>
					{copyStatus === "copied" ? (
						<>
							<Check className="h-3.5 w-3.5 text-green-400" aria-hidden />
							Copied
						</>
					) : (
						<>
							<Copy className="h-3.5 w-3.5" aria-hidden />
							{copyStatus === "failed" ? "Copy failed — retry" : "Copy JSON"}
						</>
					)}
				</button>
			</div>
			<div
				ref={scrollRef}
				onScroll={handleScroll}
				className="h-[calc(100dvh-16rem)] min-h-[420px] overflow-auto font-mono text-xs text-[#cdd6f4]"
			>
				<div
					className="relative min-w-max px-4 py-2"
					style={{ height: totalHeight + 16 }}
				>
					<div
						style={{
							transform: `translateY(${start * LINE_HEIGHT_PX}px)`,
						}}
					>
						{visibleSlice.map((line, offset) => {
							const lineNumber = start + offset + 1;
							return (
								<div
									key={lineNumber}
									className="flex whitespace-pre"
									style={{
										height: LINE_HEIGHT_PX,
										lineHeight: `${LINE_HEIGHT_PX}px`,
									}}
								>
									<span
										aria-hidden="true"
										className="shrink-0 pr-3 text-right text-neutral-600 select-none"
										style={{ width: lineNumberWidth }}
									>
										{lineNumber}
									</span>
									<span>{line}</span>
								</div>
							);
						})}
					</div>
				</div>
			</div>
		</div>
	);
}

interface GHJsonViewProps {
	data: ParsedGrasshopper;
}

export function GHJsonView({ data }: GHJsonViewProps) {
	const json = useMemo(() => JSON.stringify(data, null, 2), [data]);

	if (shouldVirtualizeJson(json.length)) {
		return <VirtualizedJsonView json={json} />;
	}

	return <HighlightedJsonView json={json} />;
}

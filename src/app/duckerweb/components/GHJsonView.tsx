import { useMemo } from "react";
import type { ParsedGrasshopper } from "parser/src/types";
import { useHighlightedCode } from "../lib/use-highlighted-code";

interface GHJsonViewProps {
	data: ParsedGrasshopper;
}

export function GHJsonView({ data }: GHJsonViewProps) {
	const json = useMemo(() => JSON.stringify(data, null, 2), [data]);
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

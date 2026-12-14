import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { highlightCode, plainCodeHtml } from "./highlighter";

type Result = { code: string; language: string | null; html: string };

/**
 * Highlights `code` with the shared Shiki highlighter and returns sanitised
 * HTML, or null while it is loading. The result is tied to the exact input it
 * was produced from, so a previous input's HTML is never shown for new input,
 * and a failure falls back to escaped plain text instead of loading forever.
 */
export function useHighlightedCode(
	code: string,
	language: string | null | undefined
): string | null {
	const lang = language ?? null;
	const [result, setResult] = useState<Result | null>(null);

	useEffect(() => {
		let cancelled = false;

		highlightCode(code, lang).then(
			(html) => {
				if (!cancelled)
					setResult({ code, language: lang, html: DOMPurify.sanitize(html) });
			},
			() => {
				if (!cancelled)
					setResult({
						code,
						language: lang,
						html: DOMPurify.sanitize(plainCodeHtml(code)),
					});
			}
		);

		return () => {
			cancelled = true;
		};
	}, [code, lang]);

	if (!result || result.code !== code || result.language !== lang) {
		return null;
	}
	return result.html;
}

import type { HighlighterCore, LanguageRegistration } from "shiki/core";

/**
 * Shared, lazily created Shiki highlighter.
 *
 * Only the catppuccin-mocha theme and the handful of languages we actually
 * render (JSON and the Grasshopper script languages) are bundled, and each
 * language grammar is loaded on first use. Every caller shares one
 * highlighter instance instead of creating a new one per render.
 */

export const HIGHLIGHT_THEME = "catppuccin-mocha";

export type HighlightLanguage = "json" | "csharp" | "python" | "vb";

type LanguageModule = { default: LanguageRegistration[] };

const languageLoaders: Record<
	HighlightLanguage,
	() => Promise<LanguageModule>
> = {
	json: () => import("shiki/langs/json.mjs"),
	csharp: () => import("shiki/langs/csharp.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	vb: () => import("shiki/langs/vb.mjs"),
};

const languageAliases: Record<string, HighlightLanguage> = {
	json: "json",
	csharp: "csharp",
	"c#": "csharp",
	cs: "csharp",
	python: "python",
	py: "python",
	vb: "vb",
	vbnet: "vb",
	"vb.net": "vb",
};

/** Maps a script/file language name to a supported language, or null. */
export function resolveHighlightLanguage(
	language: string | null | undefined
): HighlightLanguage | null {
	if (!language) return null;
	const key = language.trim().toLowerCase();
	return Object.hasOwn(languageAliases, key) ? languageAliases[key] : null;
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const languagePromises = new Map<HighlightLanguage, Promise<void>>();

/** Returns the shared highlighter, creating it on first call. */
export function getHighlighter(): Promise<HighlighterCore> {
	if (!highlighterPromise) {
		highlighterPromise = (async () => {
			const [{ createHighlighterCore }, { createOnigurumaEngine }, theme] =
				await Promise.all([
					import("shiki/core"),
					import("shiki/engine/oniguruma"),
					import("shiki/themes/catppuccin-mocha.mjs"),
				]);
			return createHighlighterCore({
				themes: [theme.default],
				langs: [],
				engine: createOnigurumaEngine(import("shiki/wasm")),
			});
		})();
		// Allow a later call to retry if creation failed (e.g. a chunk failed
		// to load) instead of caching the rejection forever.
		highlighterPromise.catch(() => {
			highlighterPromise = null;
			languagePromises.clear();
		});
	}
	return highlighterPromise;
}

function ensureLanguage(
	highlighter: HighlighterCore,
	language: HighlightLanguage
): Promise<void> {
	let pending = languagePromises.get(language);
	if (!pending) {
		pending = languageLoaders[language]()
			.then((mod) => highlighter.loadLanguage(...mod.default))
			.catch((error: unknown) => {
				languagePromises.delete(language);
				throw error;
			});
		languagePromises.set(language, pending);
	}
	return pending;
}

/** Escapes code for safe inclusion as text inside HTML. */
export function escapeHtml(code: string): string {
	return code
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** Plain, unhighlighted HTML used when highlighting is unavailable. */
export function plainCodeHtml(code: string): string {
	return `<pre><code>${escapeHtml(code)}</code></pre>`;
}

/**
 * Highlights code to HTML. Unsupported languages render as plain text through
 * Shiki; if the highlighter itself cannot load, the promise rejects and callers
 * should fall back to {@link plainCodeHtml}. The returned HTML is not
 * sanitised: callers rendering it must still pass it through DOMPurify.
 */
export async function highlightCode(
	code: string,
	language: string | null | undefined
): Promise<string> {
	const highlighter = await getHighlighter();
	const resolved = resolveHighlightLanguage(language);
	let lang: string = "text";
	if (resolved) {
		try {
			await ensureLanguage(highlighter, resolved);
			lang = resolved;
		} catch {
			// Grammar failed to load; render as plain text instead.
		}
	}
	return highlighter.codeToHtml(code, { lang, theme: HIGHLIGHT_THEME });
}

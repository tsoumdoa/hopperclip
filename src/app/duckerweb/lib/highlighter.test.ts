import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
	vi.doUnmock("shiki/core");
	vi.resetModules();
});

async function load() {
	return import("./highlighter");
}

test("resolves supported language names and aliases", async () => {
	const { resolveHighlightLanguage } = await load();
	expect(resolveHighlightLanguage("CSharp")).toBe("csharp");
	expect(resolveHighlightLanguage("C#")).toBe("csharp");
	expect(resolveHighlightLanguage("Python")).toBe("python");
	expect(resolveHighlightLanguage("VBNet")).toBe("vb");
	expect(resolveHighlightLanguage("json")).toBe("json");
	expect(resolveHighlightLanguage("ruby")).toBeNull();
	expect(resolveHighlightLanguage("constructor")).toBeNull();
	expect(resolveHighlightLanguage(undefined)).toBeNull();
	expect(resolveHighlightLanguage("")).toBeNull();
});

test("shares one highlighter across calls", async () => {
	const { getHighlighter } = await load();
	const [a, b] = await Promise.all([getHighlighter(), getHighlighter()]);
	expect(a).toBe(b);
	expect(await getHighlighter()).toBe(a);
	expect(a.getLoadedThemes()).toEqual(["catppuccin-mocha"]);
});

test("highlights supported languages, loading grammars on demand", async () => {
	const { getHighlighter, highlightCode } = await load();
	const highlighter = await getHighlighter();
	expect(highlighter.getLoadedLanguages()).not.toContain("python");

	const html = await highlightCode('print("hi")', "Python");
	expect(html).toContain('class="shiki catppuccin-mocha"');
	expect(html).toContain("<span");
	expect(highlighter.getLoadedLanguages()).toContain("python");
	expect(highlighter.getLoadedLanguages()).not.toContain("csharp");

	const json = await highlightCode('{"a": 1}', "json");
	expect(json).toContain("<span");
});

test("renders unsupported languages as escaped plain text", async () => {
	const { highlightCode } = await load();
	const html = await highlightCode("<script>x</script>", "ruby");
	expect(html).toContain("&#x3C;script>");
	expect(html).not.toContain("<script>");
});

test("plain fallback escapes HTML", async () => {
	const { plainCodeHtml } = await load();
	expect(plainCodeHtml(`<a href="x">'&'</a>`)).toBe(
		"<pre><code>&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;</code></pre>"
	);
});

test("retries highlighter creation after a failure", async () => {
	const actual =
		await vi.importActual<typeof import("shiki/core")>("shiki/core");
	const create = vi
		.fn<typeof actual.createHighlighterCore>()
		.mockRejectedValueOnce(new Error("chunk failed"))
		.mockImplementation(actual.createHighlighterCore);
	vi.doMock("shiki/core", () => ({ ...actual, createHighlighterCore: create }));

	const { highlightCode } = await load();
	await expect(highlightCode("{}", "json")).rejects.toThrow("chunk failed");
	await expect(highlightCode("{}", "json")).resolves.toContain("<span");
	expect(create).toHaveBeenCalledTimes(2);
});

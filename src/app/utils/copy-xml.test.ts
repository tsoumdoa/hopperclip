import { afterEach, expect, test, vi } from "vitest";
import { copyXml } from "./copy-xml";
import { normalizeGhXmlForClipboardInWorker } from "../lib/gh-flow-worker";

vi.mock("../lib/gh-flow-worker", () => ({
	normalizeGhXmlForClipboardInWorker: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());

test("small clips call writeText within the gesture", async () => {
	const writeText = vi.fn();
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const pending = copyXml("<Archive/>");
	expect(writeText).toHaveBeenCalledWith("<Archive/>");
	await pending;
});

test("large clips reserve the clipboard before the worker responds", async () => {
	let respond!: (text: string) => void;
	vi.mocked(normalizeGhXmlForClipboardInWorker).mockReturnValueOnce(
		new Promise((resolve) => {
			respond = resolve;
		})
	);
	vi.stubGlobal(
		"ClipboardItem",
		class {
			constructor(public values: Record<string, Promise<Blob>>) {}
		}
	);
	let content = "";
	const write = vi.fn(async ([item]) => {
		content = await (await item.values["text/plain"]).text();
	});
	vi.stubGlobal("navigator", { clipboard: { write } });
	const pending = copyXml("x".repeat(100_000));
	expect(write).toHaveBeenCalledOnce();
	respond("normalized");
	await pending;
	expect(content).toBe("normalized");
});

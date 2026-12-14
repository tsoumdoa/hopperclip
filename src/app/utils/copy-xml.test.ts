import { afterEach, expect, test, vi } from "vitest";
import { copyXml, prepareClipboardText } from "./copy-xml";

afterEach(() => vi.unstubAllGlobals());

test("small clips call writeText within the gesture", async () => {
	const writeText = vi.fn();
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const pending = copyXml("<Archive/>");
	expect(writeText).toHaveBeenCalledWith("<Archive/>");
	await pending;
});

test("large clips reserve the clipboard before the worker responds", async () => {
	const terminate = vi.fn();
	let respond!: () => void;
	vi.stubGlobal(
		"Worker",
		class {
			terminate = terminate;
			onmessage!: (event: { data: string }) => void;
			postMessage() {
				respond = () => this.onmessage({ data: "normalized" });
			}
		}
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
	respond();
	await pending;
	expect(content).toBe("normalized");
	expect(terminate).toHaveBeenCalledOnce();
});

test("a blocked worker falls back to the same XML normalization", async () => {
	vi.stubGlobal(
		"Worker",
		class {
			constructor() {
				throw new Error("blocked");
			}
		}
	);
	const xml = "<Archive>" + " ".repeat(100_000) + "</Archive>";
	expect(await prepareClipboardText(xml)).toBe(xml);
});

import { normalizeGhXmlForClipboard } from "./gh-xml";
import { normalizeGhXmlForClipboardInWorker } from "../lib/gh-flow-worker";

// Reserve clipboard access in the click handler, before the first await.
// A rejected preparation must never produce clipboard text.
export async function writeClipboardText(text: Promise<string>) {
	if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write) {
		await navigator.clipboard.writeText(await text);
		return;
	}
	const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
	// A permission denial can precede preparation. Observe both rejections.
	void blob.catch(() => {});
	await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

export async function copyXml(xml: string) {
	if (xml.length < 100_000)
		return navigator.clipboard.writeText(normalizeGhXmlForClipboard(xml));
	return writeClipboardText(normalizeGhXmlForClipboardInWorker(xml));
}

import { normalizeGhXmlForClipboard } from "./gh-xml";

// A one-shot worker releases the parsed archive and XML after each copy.
// For small clips, worker startup costs more than parsing.
export async function prepareClipboardText(xml: string): Promise<string> {
	if (xml.length < 100_000 || typeof Worker === "undefined") {
		return normalizeGhXmlForClipboard(xml);
	}
	let worker: Worker | undefined;
	try {
		const task = new Worker(new URL("./clipboard.worker.ts", import.meta.url), {
			type: "module",
		});
		worker = task;
		return await new Promise<string>((resolve, reject) => {
			task.onmessage = (event: MessageEvent<string>) => resolve(event.data);
			task.onerror = task.onmessageerror = () =>
				reject(new Error("Copy worker failed"));
			task.postMessage(xml);
		});
	} catch {
		// Preserve Copy when a browser blocks workers or a chunk has expired.
		return normalizeGhXmlForClipboard(xml);
	} finally {
		worker?.terminate();
	}
}

// Start the clipboard operation in the click handler, while the browser
// still grants user activation. Never retry a rejected write automatically.
export async function copyXml(xml: string) {
	if (
		xml.length >= 100_000 &&
		typeof ClipboardItem !== "undefined" &&
		navigator.clipboard.write
	) {
		const blob = prepareClipboardText(xml).then(
			(text) => new Blob([text], { type: "text/plain" })
		);
		await navigator.clipboard.write([
			new ClipboardItem({ "text/plain": blob }),
		]);
	} else {
		await navigator.clipboard.writeText(normalizeGhXmlForClipboard(xml));
	}
}

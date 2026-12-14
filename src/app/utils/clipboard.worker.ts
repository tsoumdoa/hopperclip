import { normalizeGhXmlForClipboard } from "./gh-xml";

self.onmessage = ({ data }: MessageEvent<string>) => {
	self.postMessage(normalizeGhXmlForClipboard(data));
};

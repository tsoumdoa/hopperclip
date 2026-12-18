import type { ParsedXml } from "./parser.js";

export interface SourceRange {
	start: number;
	end: number;
}

export type FastGhXmlResult =
	| {
			ok: true;
			parsed: ParsedXml & {
				"?xml"?: Record<string, string>;
				Archive?: ParsedXml["Archive"] & {
					comments?: string | string[];
				};
			};
			outerChunksRange?: SourceRange;
			definitionChunkRange?: SourceRange;
	  }
	| {
			ok: false;
			error: string;
	  };

const ENTITY_REGEX = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g;
const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

function normalizeNewlines(text: string): string {
	if (text.indexOf("\r") === -1) return text;
	return text.replace(/\r\n?/g, "\n");
}

function decodeXmlEntities(text: string): string {
	const normalized = normalizeNewlines(text);
	if (normalized.indexOf("&") === -1) return normalized;
	return normalized.replace(ENTITY_REGEX, (match, hex, dec, named) => {
		if (hex || dec) {
			const code = Number.parseInt(hex ?? dec, hex ? 16 : 10);
			if (!(
				code === 9 ||
				code === 10 ||
				code === 13 ||
				(code >= 32 && code <= 0xd7ff) ||
				(code >= 0xe000 && code <= 0xfffd) ||
				(code >= 0x10000 && code <= 0x10ffff)
			)) {
				throw new RangeError("Invalid XML character reference");
			}
			return String.fromCodePoint(code);
		}
		return NAMED_ENTITIES[named] ?? match;
	});
}

// Chunks whose inner subtrees are never read by parseGrasshopper.
// We still strictly validate XML well-formedness inside them, but allocate
// zero JS objects/strings for their descendants.
export const SKIPPED_DEEP_CHUNKS = new Set([
	"PersistentData",
	"PanelProperties",
	"ConverterData",
	"Gradient",
	"Grip",
]);

const SKIPPED_TOP_CHUNKS = new Set(["Thumbnail", "Preview"]);

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isWhitespaceCode(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13;
}

function isNameStartCode(code: number): boolean {
	return (
		(code >= 65 && code <= 90) || // A-Z
		(code >= 97 && code <= 122) || // a-z
		code === 95 || // _
		code === 58 // :
	);
}

function isNameCharCode(code: number): boolean {
	return (
		isNameStartCode(code) ||
		(code >= 48 && code <= 57) || // 0-9
		code === 45 || // -
		code === 46 // .
	);
}

interface StackFrame {
	tag: string;
	obj: Record<string, unknown> | null;
	hasAttrs: boolean;
	hasChildren: boolean;
	textParts: string[] | null;
	startIndex: number;
	isTopOuterChunks?: boolean;
	isTopDefinitionChunk?: boolean;
}

/**
 * Single-pass Grasshopper XML scanner for extracting archive data.
 *
 * Extracts data after XMLValidator checks untrusted imports. Tracks tag
 * structure, collecting Archive comments, recording top-level Definition/chunks
 * source ranges for clipboard normalization, and skipping unused PersistentData
 * / Thumbnail / Preview subtrees without object allocation.
 */
export function parseFastGhXml(xml: string): FastGhXmlResult {
	try {
		return scanGhXml(xml);
	} catch (error) {
		if (error instanceof RangeError) return { ok: false, error: error.message };
		throw error;
	}
}

function scanGhXml(xml: string): FastGhXmlResult {
	const len = xml.length;
	let pos = 0;

	// Strip optional UTF-8 BOM.
	if (len > 0 && xml.charCodeAt(0) === 0xfeff) {
		pos = 1;
	}

	const root: Record<string, unknown> = {};
	const stack: StackFrame[] = [];
	let skipDepth = 0;
	let seenRootElement = false;
	let outerChunksRange: SourceRange | undefined;
	let definitionChunkRange: SourceRange | undefined;

	function appendText(frame: StackFrame, raw: string, isCdata: boolean) {
		if (frame.obj === null) return;
		const trimmed = isCdata ? raw : raw.trim();
		if (trimmed.length === 0) return;
		const value = isCdata
			? normalizeNewlines(trimmed)
			: decodeXmlEntities(trimmed);
		if (frame.textParts === null) {
			frame.textParts = [value];
		} else {
			frame.textParts.push(value);
		}
	}

	function attachChild(
		parent: StackFrame | undefined,
		tag: string,
		value: unknown
	) {
		if (DANGEROUS_KEYS.has(tag)) return;
		const target = parent ? parent.obj : root;
		if (!target) return;
		if (parent) parent.hasChildren = true;

		const forceArray = tag === "item" || tag === "chunk";
		const existing = target[tag];
		if (existing === undefined) {
			target[tag] = forceArray ? [value] : value;
		} else if (Array.isArray(existing)) {
			existing.push(value);
		} else {
			target[tag] = [existing, value];
		}
	}

	function finalizeFrame(frame: StackFrame, endIndex: number) {
		if (frame.isTopOuterChunks) {
			outerChunksRange = { start: frame.startIndex, end: endIndex };
		} else if (frame.isTopDefinitionChunk) {
			definitionChunkRange = { start: frame.startIndex, end: endIndex };
		}

		if (frame.obj === null) return;

		const parent = stack[stack.length - 1];
		const text =
			frame.textParts === null
				? ""
				: frame.textParts.length === 1
					? frame.textParts[0]
					: frame.textParts.join("");

		if (!frame.hasAttrs && !frame.hasChildren) {
			attachChild(parent, frame.tag, text);
			return;
		}

		if (text.length > 0) {
			frame.obj["#text"] = text;
		}
		attachChild(parent, frame.tag, frame.obj);
	}

	while (pos < len) {
		const lt = xml.indexOf("<", pos);
		if (lt === -1) {
			// Ensure only whitespace remains after root element.
			for (let i = pos; i < len; i += 1) {
				if (!isWhitespaceCode(xml.charCodeAt(i))) {
					return { ok: false, error: "Unexpected trailing text outside root" };
				}
			}
			break;
		}

		if (lt > pos) {
			const top = stack[stack.length - 1];
			if (top) {
				if (skipDepth === 0 && top.obj !== null) {
					appendText(top, xml.slice(pos, lt), false);
				}
			} else {
				for (let i = pos; i < lt; i += 1) {
					if (!isWhitespaceCode(xml.charCodeAt(i))) {
						return { ok: false, error: "Unexpected text outside root element" };
					}
				}
			}
		}

		if (lt + 1 >= len) {
			return { ok: false, error: "Unexpected end of XML after '<'" };
		}

		const nextCode = xml.charCodeAt(lt + 1);

		// Closing tag: </name>
		if (nextCode === 47 /* '/' */) {
			const gt = xml.indexOf(">", lt + 2);
			if (gt === -1) {
				return { ok: false, error: "Unclosed closing tag" };
			}
			let nameEnd = lt + 2;
			while (nameEnd < gt && isNameCharCode(xml.charCodeAt(nameEnd))) {
				nameEnd += 1;
			}
			const closeName = xml.slice(lt + 2, nameEnd);
			if (closeName.length === 0) {
				return { ok: false, error: "Empty closing tag name" };
			}
			for (let i = nameEnd; i < gt; i += 1) {
				if (!isWhitespaceCode(xml.charCodeAt(i))) {
					return {
						ok: false,
						error: `Unexpected characters in closing tag </${closeName}>`,
					};
				}
			}

			const frame = stack.pop();
			if (!frame || frame.tag !== closeName) {
				return {
					ok: false,
					error: `Mismatched closing tag </${closeName}>`,
				};
			}

			if (skipDepth > 0) {
				skipDepth -= 1;
				if (skipDepth === 0) {
					finalizeFrame(frame, gt + 1);
				}
			} else {
				finalizeFrame(frame, gt + 1);
			}

			pos = gt + 1;
			continue;
		}

		// Comment or CDATA: <!-- ... --> or <![CDATA[ ... ]]>
		if (nextCode === 33 /* '!' */) {
			if (xml.charCodeAt(lt + 2) === 45 && xml.charCodeAt(lt + 3) === 45) {
				const end = xml.indexOf("-->", lt + 4);
				if (end === -1) {
					return { ok: false, error: "Unclosed XML comment" };
				}
				// Record direct comments inside <Archive> for GhXml validation.
				if (
					skipDepth === 0 &&
					stack.length === 1 &&
					stack[0].tag === "Archive" &&
					stack[0].obj
				) {
					const comment = xml.slice(lt + 4, end).trim();
					const archiveObj = stack[0].obj;
					const existing = archiveObj.comments;
					if (existing === undefined) {
						archiveObj.comments = comment;
					} else if (Array.isArray(existing)) {
						existing.push(comment);
					} else {
						archiveObj.comments = [existing, comment];
					}
				}
				pos = end + 3;
				continue;
			}

			if (xml.startsWith("<![CDATA[", lt)) {
				const end = xml.indexOf("]]>", lt + 9);
				if (end === -1) {
					return { ok: false, error: "Unclosed CDATA section" };
				}
				const top = stack[stack.length - 1];
				if (!top) {
					return { ok: false, error: "CDATA section outside root element" };
				}
				if (skipDepth === 0 && top.obj !== null) {
					appendText(top, xml.slice(lt + 9, end), true);
				}
				pos = end + 3;
				continue;
			}

			return {
				ok: false,
				error: "Unsupported XML construct starting with '<!'",
			};
		}

		// Processing instruction / XML declaration: <?xml ... ?>
		if (nextCode === 63 /* '?' */) {
			const end = xml.indexOf("?>", lt + 2);
			if (end === -1) {
				return { ok: false, error: "Unclosed XML declaration" };
			}
			if (xml.startsWith("<?xml", lt) && stack.length === 0) {
				const attrs: Record<string, string> = {};
				let p = lt + 5;
				while (p < end) {
					while (p < end && isWhitespaceCode(xml.charCodeAt(p))) p += 1;
					if (p >= end) break;
					const kStart = p;
					while (p < end && isNameCharCode(xml.charCodeAt(p))) p += 1;
					const key = xml.slice(kStart, p);
					while (p < end && isWhitespaceCode(xml.charCodeAt(p))) p += 1;
					if (xml.charCodeAt(p) !== 61 /* '=' */) {
						return { ok: false, error: "Malformed XML declaration attribute" };
					}
					p += 1;
					while (p < end && isWhitespaceCode(xml.charCodeAt(p))) p += 1;
					const quote = xml.charCodeAt(p);
					if (quote !== 34 && quote !== 39) {
						return { ok: false, error: "Unquoted XML declaration attribute" };
					}
					p += 1;
					const vStart = p;
					const vEnd = xml.indexOf(quote === 34 ? '"' : "'", p);
					if (vEnd === -1 || vEnd > end) {
						return { ok: false, error: "Unclosed XML declaration attribute" };
					}
					if (!DANGEROUS_KEYS.has(key)) {
						attrs[key] = decodeXmlEntities(xml.slice(vStart, vEnd));
					}
					p = vEnd + 1;
				}
				root["?xml"] = attrs;
			}
			pos = end + 2;
			continue;
		}

		// Opening or self-closing tag: <name attr="val" ...> or <name .../>
		if (!isNameStartCode(nextCode)) {
			return { ok: false, error: "Invalid XML tag start" };
		}

		let p = lt + 1;
		while (p < len && isNameCharCode(xml.charCodeAt(p))) p += 1;
		const tagName = xml.slice(lt + 1, p);

		if (stack.length === 0) {
			if (seenRootElement) {
				return { ok: false, error: "Multiple root elements in XML" };
			}
			seenRootElement = true;
		}

		const shouldCollect = skipDepth === 0;
		const attrsObj: Record<string, unknown> | null = shouldCollect ? {} : null;
		let hasAttrs = false;
		let selfClosing = false;
		let attrChunkName: string | undefined;

		// Parse attributes strictly (even when skipping, so quotes with '>' work).
		while (p < len) {
			const c = xml.charCodeAt(p);
			if (isWhitespaceCode(c)) {
				p += 1;
				continue;
			}
			if (c === 62 /* '>' */) {
				p += 1;
				break;
			}
			if (c === 47 /* '/' */) {
				if (p + 1 >= len || xml.charCodeAt(p + 1) !== 62) {
					return {
						ok: false,
						error: `Malformed self-closing tag <${tagName}>`,
					};
				}
				selfClosing = true;
				p += 2;
				break;
			}
			if (!isNameStartCode(c)) {
				return {
					ok: false,
					error: `Invalid attribute name in <${tagName}>`,
				};
			}

			const kStart = p;
			p += 1;
			while (p < len && isNameCharCode(xml.charCodeAt(p))) p += 1;
			const attrKey = xml.slice(kStart, p);

			while (p < len && isWhitespaceCode(xml.charCodeAt(p))) p += 1;
			if (p >= len || xml.charCodeAt(p) !== 61 /* '=' */) {
				return {
					ok: false,
					error: `Missing '=' after attribute ${attrKey} in <${tagName}>`,
				};
			}
			p += 1;
			while (p < len && isWhitespaceCode(xml.charCodeAt(p))) p += 1;
			if (p >= len) {
				return { ok: false, error: `Unexpected end of tag <${tagName}>` };
			}
			const quote = xml.charCodeAt(p);
			if (quote !== 34 && quote !== 39) {
				return {
					ok: false,
					error: `Unquoted attribute value for ${attrKey} in <${tagName}>`,
				};
			}
			p += 1;
			const vStart = p;
			const vEnd = xml.indexOf(quote === 34 ? '"' : "'", p);
			if (vEnd === -1) {
				return {
					ok: false,
					error: `Unclosed attribute value for ${attrKey} in <${tagName}>`,
				};
			}

			if (shouldCollect && attrsObj !== null && !DANGEROUS_KEYS.has(attrKey)) {
				const decoded = decodeXmlEntities(xml.slice(vStart, vEnd));
				attrsObj[attrKey] = decoded;
				hasAttrs = true;
				if (tagName === "chunk" && attrKey === "name") {
					attrChunkName = decoded;
				}
			}

			p = vEnd + 1;
		}

		if (p > len || xml.charCodeAt(p - 1) !== 62) {
			return { ok: false, error: `Unclosed opening tag <${tagName}>` };
		}

		const depth = stack.length;
		const isTopOuterChunks =
			depth === 1 && tagName === "chunks" && stack[0].tag === "Archive";
		const isTopDefinitionChunk =
			depth === 2 &&
			tagName === "chunk" &&
			attrChunkName === "Definition" &&
			stack[1].isTopOuterChunks === true;

		if (selfClosing) {
			if (skipDepth === 0) {
				const frame: StackFrame = {
					tag: tagName,
					obj: attrsObj,
					hasAttrs,
					hasChildren: false,
					textParts: null,
					startIndex: lt,
					isTopOuterChunks,
					isTopDefinitionChunk,
				};
				finalizeFrame(frame, p);
			}
			pos = p;
			continue;
		}

		// Determine if we can skip allocating descendants of this chunk.
		if (skipDepth > 0) {
			skipDepth += 1;
			stack.push({
				tag: tagName,
				obj: null,
				hasAttrs: false,
				hasChildren: false,
				textParts: null,
				startIndex: lt,
			});
		} else {
			const shouldSkipTop =
				depth === 2 &&
				tagName === "chunk" &&
				stack[1].isTopOuterChunks === true &&
				attrChunkName !== undefined &&
				SKIPPED_TOP_CHUNKS.has(attrChunkName);
			const shouldSkipDeep =
				depth >= 3 &&
				tagName === "chunk" &&
				attrChunkName !== undefined &&
				SKIPPED_DEEP_CHUNKS.has(attrChunkName);

			if (shouldSkipTop) {
				// Keep the top-level chunk shell (with its name) so archive chunk lists
				// stay intact, while skipping all of its binary/thumbnail descendants.
				skipDepth = 1;
				stack.push({
					tag: tagName,
					obj: attrsObj,
					hasAttrs,
					hasChildren: false,
					textParts: null,
					startIndex: lt,
				});
			} else if (shouldSkipDeep) {
				skipDepth = 1;
				stack.push({
					tag: tagName,
					obj: null,
					hasAttrs: false,
					hasChildren: false,
					textParts: null,
					startIndex: lt,
				});
			} else {
				stack.push({
					tag: tagName,
					obj: attrsObj,
					hasAttrs,
					hasChildren: false,
					textParts: null,
					startIndex: lt,
					isTopOuterChunks,
					isTopDefinitionChunk,
				});
			}
		}

		pos = p;
	}

	if (stack.length > 0) {
		return {
			ok: false,
			error: `Unclosed XML tag <${stack[stack.length - 1].tag}>`,
		};
	}

	return {
		ok: true,
		parsed: root as ParsedXml,
		outerChunksRange,
		definitionChunkRange,
	};
}

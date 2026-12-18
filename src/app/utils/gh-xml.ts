import { XMLValidator } from "fast-xml-parser";
import { GhXml } from "../../types/types";
import { parseFastGhXml, type SourceRange } from "parser/src/fast-gh-xml";
import { parseGrasshopper, type ParsedXml } from "parser/src/parser";
import type { ParsedGrasshopper } from "parser/src/types";

type GhXmlChunk = {
	name?: string;
	chunks?: { chunk?: GhXmlChunk[] };
};

type GhXmlArchive = {
	comments?: string | string[];
	chunks?: {
		count?: string;
		chunk?: GhXmlChunk[];
	};
};

function normalizeParsedGhXml(
	xml: string,
	parsed: { Archive?: GhXmlArchive },
	outerRange?: SourceRange,
	definitionRange?: SourceRange
): string {
	const archive = parsed.Archive;
	const chunks = archive?.chunks?.chunk;
	if (!archive?.chunks || !chunks) return xml;

	if (chunks.some((chunk) => chunk.name === "Clipboard")) return xml;

	const definition = chunks.find((chunk) => chunk.name === "Definition");
	if (!definition || !definitionRange || !outerRange) return xml;

	// Use parser boundaries so comments, CDATA and sibling chunks cannot be
	// mistaken for the definition. Slice the source to preserve its payload.
	const outerChunksOpenEnd = xml.indexOf(">", outerRange.start) + 1;
	const outerClosingStart = xml.lastIndexOf("</chunks", outerRange.end);
	const inner = xml.slice(outerChunksOpenEnd, outerClosingStart);
	const leadingWhitespace = /^\s*/.exec(inner)?.[0] ?? "";
	const trailingWhitespace = /\s*$/.exec(inner)?.[0] ?? "";
	const outerOpening = xml
		.slice(outerRange.start, outerChunksOpenEnd)
		.replace(/\s+count\s*=\s*(['"])[^'"]*\1/, "")
		.replace(/>$/, ' count="1">');
	const clipboardChunk = xml
		.slice(definitionRange.start, definitionRange.end)
		.replace(/\s+name\s*=\s*(['"])[^'"]*\1/, ' name="Clipboard"');

	return (
		xml.slice(0, outerRange.start) +
		outerOpening +
		leadingWhitespace +
		clipboardChunk +
		trailingWhitespace +
		xml.slice(outerClosingStart)
	);
}

/**
 * Convert a full Grasshopper definition archive into the archive shape that
 * Grasshopper places on its clipboard. Clipboard archives are returned
 * unchanged, while file-only siblings such as Thumbnail are omitted.
 */
export function normalizeGhXmlForClipboard(xml: string): string {
	const fast = scanValidatedXml(xml);
	if (!fast.ok) return xml;
	return normalizeParsedGhXml(
		xml,
		fast.parsed,
		fast.outerChunksRange,
		fast.definitionChunkRange
	);
}

export function hasDefinitionObjects(parsedFromXml: {
	Archive?: GhXmlArchive;
}) {
	const archiveChunks = parsedFromXml.Archive?.chunks?.chunk ?? [];
	const definition = archiveChunks.find(
		(chunk) =>
			chunk.name === "Clipboard" ||
			chunk.name === "Definition" ||
			chunk.name === "Archive"
	);
	const definitionObjects = definition?.chunks?.chunk?.find(
		(chunk) => chunk.name === "DefinitionObjects"
	);
	return !!definitionObjects;
}

function scanValidatedXml(xml: string) {
	const validation = XMLValidator.validate(xml);
	if (validation !== true)
		return { ok: false as const, error: validation.err.msg };
	return parseFastGhXml(xml);
}

function validateParsedGhXml(parsedFromXml: {
	"?xml"?: unknown;
	Archive?: GhXmlArchive;
}) {
	const keys = Object.keys(parsedFromXml);
	if (keys.length === 0) {
		return { isValid: false as const, errorMsg: "it's not GhXml" };
	}

	const validatedXml = GhXml.safeParse(parsedFromXml);
	delete parsedFromXml["?xml"];
	if (!validatedXml.success) {
		return {
			isValid: false as const,
			errorMsg: JSON.stringify(validatedXml.error, null, 2),
			parsedJson: parsedFromXml,
		};
	}

	if (!hasDefinitionObjects(parsedFromXml)) {
		return {
			isValid: false as const,
			errorMsg: "Grasshopper archive is missing DefinitionObjects",
		};
	}

	return {
		isValid: true as const,
	};
}

export function validateGhXml(xml: string) {
	const fast = scanValidatedXml(xml);
	if (!fast.ok) {
		return {
			isValid: false,
			errorMsg: `Malformed XML: ${fast.error}`,
		};
	}

	return validateParsedGhXml(fast.parsed);
}

export type ValidateAndParseGhXmlResult =
	| {
			ok: true;
			xml: string;
			parsedData: ParsedGrasshopper;
	  }
	| {
			ok: false;
			kind: "validation" | "parse";
			errorMsg: string;
	  };

/**
 * Validates, optionally normalizes for clipboard export, and parses a
 * Grasshopper XML archive without rebuilding the archive tree at each step.
 */
export function validateAndParseGhXml(
	xml: string,
	options: { normalize?: boolean; includeVisuals?: boolean } = {}
): ValidateAndParseGhXmlResult {
	const fast = scanValidatedXml(xml);
	if (!fast.ok) {
		return {
			ok: false,
			kind: "validation",
			errorMsg: `Malformed XML: ${fast.error}`,
		};
	}

	const normalizedXml = options.normalize
		? normalizeParsedGhXml(
				xml,
				fast.parsed,
				fast.outerChunksRange,
				fast.definitionChunkRange
			)
		: xml;

	const validation = validateParsedGhXml(fast.parsed);
	if (!validation.isValid) {
		return {
			ok: false,
			kind: "validation",
			errorMsg: validation.errorMsg,
		};
	}

	try {
		const parsedData = parseGrasshopper(fast.parsed as ParsedXml, {
			includeVisuals: options.includeVisuals ?? true,
		});
		return {
			ok: true,
			xml: normalizedXml,
			parsedData,
		};
	} catch (err) {
		return {
			ok: false,
			kind: "parse",
			errorMsg: err instanceof Error ? err.message : "Unknown error",
		};
	}
}

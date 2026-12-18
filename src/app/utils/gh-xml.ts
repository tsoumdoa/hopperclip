import { GhXml } from "../../types/types";
import { XMLParser, XMLValidator, type XMLMetaData } from "fast-xml-parser";
import { parseGrasshopper, type ParsedXml } from "parser/src/parser";
import type { ParsedGrasshopper } from "parser/src/types";

type XmlNode = { [key: symbol]: XMLMetaData | undefined };

type GhXmlChunk = XmlNode & {
	name?: string;
	chunks?: { chunk?: GhXmlChunk[] };
};

type GhXmlArchive = {
	chunks?: XmlNode & {
		count?: string;
		chunk?: GhXmlChunk[];
	};
};

const xmlParserOptions = {
	ignoreAttributes: false,
	ignoreDeclaration: false,
	attributeNamePrefix: "",
	parseTagValue: false,
	parseAttributeValue: false,
	commentPropName: "comments",
	trimValues: true,
	isArray: (name: string) => name === "item" || name === "chunk",
} as const;

const STANDARD_XML_PARSER = new XMLParser({
	...xmlParserOptions,
	captureMetaData: false,
});

const METADATA_XML_PARSER = new XMLParser({
	...xmlParserOptions,
	captureMetaData: true,
});

function parseGhXml(xml: string, captureMetaData = false) {
	return (captureMetaData ? METADATA_XML_PARSER : STANDARD_XML_PARSER).parse(
		xml
	) as {
		"?xml"?: unknown;
		Archive?: GhXmlArchive;
	};
}

function normalizeParsedGhXml(
	xml: string,
	parsed: { Archive?: GhXmlArchive }
): string {
	const archive = parsed.Archive;
	const chunks = archive?.chunks?.chunk;
	if (!archive?.chunks || !chunks) return xml;

	if (chunks.some((chunk) => chunk.name === "Clipboard")) return xml;

	const definition = chunks.find((chunk) => chunk.name === "Definition");
	if (!definition) return xml;

	// Use parser boundaries so comments, CDATA and sibling chunks cannot be
	// mistaken for the definition. Slice the source to preserve its payload.
	const definitionRange = sourceRange(definition);
	const outerRange = sourceRange(archive.chunks);
	if (!definitionRange || !outerRange) return xml;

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
	if (XMLValidator.validate(xml) !== true) return xml;
	return normalizeParsedGhXml(xml, parseGhXml(xml, true));
}

function sourceRange(node: XmlNode) {
	const metadata = node[XMLParser.getMetaDataSymbol() as symbol];
	if (metadata?.startIndex === undefined || metadata.endIndex === undefined)
		return undefined;

	return { start: metadata.startIndex, end: metadata.endIndex };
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
	if (!definition || !definitionObjects) {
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
	const xmlValidation = XMLValidator.validate(xml);
	if (xmlValidation !== true) {
		return {
			isValid: false,
			errorMsg: `Malformed XML: ${xmlValidation.err.msg}`,
		};
	}

	return validateParsedGhXml(parseGhXml(xml));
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
 * Grasshopper XML archive in a single XMLParser pass instead of reparsing
 * once per step.
 */
export function validateAndParseGhXml(
	xml: string,
	options: { normalize?: boolean; includeVisuals?: boolean } = {}
): ValidateAndParseGhXmlResult {
	const xmlValidation = XMLValidator.validate(xml);
	if (xmlValidation !== true) {
		return {
			ok: false,
			kind: "validation",
			errorMsg: `Malformed XML: ${xmlValidation.err.msg}`,
		};
	}

	const parsedFromXml = parseGhXml(xml, Boolean(options.normalize));
	const normalizedXml = options.normalize
		? normalizeParsedGhXml(xml, parsedFromXml)
		: xml;

	const validation = validateParsedGhXml(parsedFromXml);
	if (!validation.isValid) {
		return {
			ok: false,
			kind: "validation",
			errorMsg: validation.errorMsg,
		};
	}

	try {
		const parsedData = parseGrasshopper(parsedFromXml as ParsedXml, {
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

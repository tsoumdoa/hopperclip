import { XMLParser } from "fast-xml-parser";
import { parseFastGhXml } from "./fast-gh-xml.js";
import type {
	ParsedGrasshopper,
	Component,
	InputPort,
	OutputPort,
	Wire,
	WireStyle,
	ParseOptions,
	Visuals,
	ComponentState,
	DataMapping,
	PortOptions,
} from "./types.js";

interface XmlItem {
	name?: string;
	type_name?: string;
	type_code?: string;
	"#text"?: string | number | boolean;
	[key: string]: unknown;
}

interface XmlChunk {
	name?: string;
	index?: string;
	items?: {
		item?: XmlItem[];
		count?: string;
	};
	chunks?: {
		chunk?: XmlChunk[];
		count?: string;
	};
}

export interface ParsedXml {
	Archive?: {
		name?: string;
		items?: {
			item?: XmlItem[];
			count?: string;
		};
		chunks?: {
			chunk?: XmlChunk[];
			count?: string;
		};
	};
}

function normalizeArray<T>(item: T | T[] | undefined): T[] {
	if (item === undefined) return [];
	return Array.isArray(item) ? item : [item];
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeKey(key: string) {
	return !DANGEROUS_KEYS.has(key);
}

function extractItems(chunk: XmlChunk): Record<string, unknown> {
	const result = Object.create(null) as Record<string, unknown>;
	const items = normalizeArray(chunk.items?.item);

	for (const item of items) {
		const name = item.name;
		if (!name || !isSafeKey(name)) continue;

		const typeName = item.type_name;
		const text = item["#text"];
		const index = item.index;

		if (text !== undefined) {
			// Handle indexed items (e.g., ID_0, ID_1 for groups)
			const key = index !== undefined ? `${name}_${index}` : name;
			if (!isSafeKey(key)) continue;

			// Preserve GH strings even when their contents look numeric or boolean.
			if (typeName === "gh_string") {
				result[key] = String(text);
			} else if (text === "true") {
				result[key] = true;
			} else if (text === "false") {
				result[key] = false;
			} else if (typeof text === "string" && text !== "") {
				const numeric = Number(text);
				result[key] = Number.isNaN(numeric) ? text : numeric;
			} else {
				result[key] = text;
			}
		} else if (typeName === "gh_drawing_rectanglef") {
			result[name] = {
				x: Number(item.X),
				y: Number(item.Y),
				width: Number(item.W),
				height: Number(item.H),
			};
		} else if (
			typeName === "gh_drawing_pointf" ||
			typeName === "gh_drawing_point"
		) {
			result[name] = {
				x: Number(item.X),
				y: Number(item.Y),
			};
		} else if (typeName === "gh_drawing_color") {
			result[name] = item.ARGB;
		} else if (typeName === "gh_bytearray") {
			// Handle binary data streams (e.g., cluster content)
			const stream = item.stream as
				{ length?: string; [key: string]: unknown } | undefined;
			if (stream && stream["#text"]) {
				result[name] = {
					data: String(stream["#text"]),
					size: Number(stream.length) || 0,
				};
			}
		}
	}

	return result;
}

function extractIndexedItems(chunk: XmlChunk, itemName: string): string[] {
	const result: string[] = [];
	const items = normalizeArray(chunk.items?.item);

	for (const item of items) {
		if (item.name === itemName && item["#text"] !== undefined) {
			const index = item.index !== undefined ? Number(item.index) : 0;
			if (!isNaN(index)) {
				result[index] = String(item["#text"]);
			}
		}
	}

	// Filter out any undefined slots and return
	return result.filter((x): x is string => x !== undefined);
}

function findChunk(parent: XmlChunk, name: string): XmlChunk | undefined {
	const chunks = normalizeArray(parent.chunks?.chunk);
	return chunks.find((c) => c.name === name);
}

function findAllChunks(parent: XmlChunk, name: string): XmlChunk[] {
	const chunks = normalizeArray(parent.chunks?.chunk);
	return chunks.filter((c) => c.name === name);
}

function parseMapping(mappingValue: number): DataMapping {
	// Mapping values: 0=None, 1=Flatten, 2=Graft, 3=Reparametrize
	switch (mappingValue) {
		case 1:
			return "flatten";
		case 2:
			return "graft";
		case 3:
			return "reparametrize";
		default:
			return "none";
	}
}

function parseWireStyle(wireDisplay: unknown): WireStyle {
	return wireDisplay === 1 ? "faint" : wireDisplay === 2 ? "hidden" : "normal";
}

function parsePortOptions(
	items: Record<string, unknown>
): PortOptions | undefined {
	const options: PortOptions = {};
	let hasOptions = false;

	// Mapping: 0=None, 1=Flatten, 2=Graft, 3=Reparametrize
	if (items.Mapping !== undefined) {
		options.mapping = parseMapping(items.Mapping as number);
		hasOptions = true;
	}

	if (items.SimplifyData === true) {
		options.simplify = true;
		hasOptions = true;
	}

	// GH_IO writes this setting as ReverseData. Keep Reverse as a fallback for
	// archives produced by other serializers.
	if (items.ReverseData === true || items.Reverse === true) {
		options.reverse = true;
		hasOptions = true;
	}

	if (items.Reparameterize === true) {
		options.reparameterize = true;
		hasOptions = true;
	}

	if (items.Unitize === true) {
		options.unitize = true;
		hasOptions = true;
	}

	if (items.Expression && typeof items.Expression === "string") {
		options.expression = items.Expression;
		hasOptions = true;
	}

	return hasOptions ? options : undefined;
}

function parseParamChunk(
	paramChunk: XmlChunk,
	type: "input" | "output",
	includeVisuals = false
): InputPort | OutputPort | null {
	const items = extractItems(paramChunk);

	const nickName = items.NickName;
	if (!nickName || typeof nickName !== "string") return null;

	const instanceGuid = (items.InstanceGuid as string) || "";

	const port: InputPort | OutputPort = {
		description: items.Description as string,
		nick: nickName,
		optional: (items.Optional as boolean) ?? false,
		instanceGuid,
	};
	if (includeVisuals) {
		const visuals = parseVisuals(paramChunk, items);
		if (visuals) port.visuals = visuals;
	}

	if (type === "input") {
		if (includeVisuals) {
			(port as InputPort).wireStyle = parseWireStyle(items.WireDisplay);
		}

		const sources = extractIndexedItems(paramChunk, "Source");
		if (sources.length > 0) {
			(port as InputPort).source = sources[0];
			if (sources.length > 1) {
				(port as InputPort).sources = sources;
			}
		}
	}

	const options = parsePortOptions(items);
	if (options) {
		port.options = options;
	}

	return port;
}

function decodeBase64(encoded: string): string {
	try {
		if (typeof Buffer !== "undefined") {
			return Buffer.from(encoded, "base64").toString("utf-8");
		}
		const binary = atob(encoded);
		const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
		return new TextDecoder("utf-8").decode(bytes);
	} catch {
		return encoded;
	}
}

function detectScriptLanguage(
	componentType: string,
	scriptChunk: XmlChunk
): string {
	// Check LanguageSpec chunk if available
	const languageSpecChunk = findChunk(scriptChunk, "LanguageSpec");
	if (languageSpecChunk) {
		const items = extractItems(languageSpecChunk);
		const name = items.Name as string;
		if (name) {
			if (name.toLowerCase().includes("python")) return "python";
			if (
				name.toLowerCase().includes("csharp") ||
				name.toLowerCase().includes("c#")
			)
				return "csharp";
			return name.toLowerCase();
		}
	}

	// Fallback to component type detection
	const type = componentType.toLowerCase();
	if (type.includes("python")) return "python";
	if (type.includes("csharp") || type.includes("c#")) return "csharp";
	if (type.includes("vb")) return "vb";

	return "unknown";
}

function parseScript(
	containerChunk: XmlChunk,
	componentType: string
): Component["script"] | undefined {
	const scriptChunk = findChunk(containerChunk, "Script");
	if (!scriptChunk) return undefined;

	const scriptItems = extractItems(scriptChunk);
	const encodedCode = scriptItems.Text as string;
	const title = scriptItems.Title as string;

	if (!encodedCode) return undefined;

	const language = detectScriptLanguage(componentType, scriptChunk);
	const code = decodeBase64(encodedCode);

	return {
		language,
		code,
		title,
	};
}

function parseComponentValue(
	containerChunk: XmlChunk,
	componentType: string,
	containerItems: Record<string, unknown>
): Component["value"] | undefined {
	const type = componentType.toLowerCase();

	// Scribbles are canvas annotations. Their four corners describe the text
	// rectangle inside the slightly larger component bounds.
	if (type === "scribble") {
		const text = containerItems.Text;
		const a = containerItems.Ca as { x: number; y: number } | undefined;
		const b = containerItems.Cb as { x: number; y: number } | undefined;
		const c = containerItems.Cc as { x: number; y: number } | undefined;
		const d = containerItems.Cd as { x: number; y: number } | undefined;

		return {
			type: "scribble",
			text: text === undefined ? "" : String(text),
			font:
				containerItems.Font === undefined
					? "Arial"
					: String(containerItems.Font),
			size: Number(containerItems.Size ?? 12),
			bold: containerItems.Bold === true,
			italic: containerItems.Italic === true,
			corners: a && b && c && d ? { a, b, c, d } : undefined,
		};
	}

	// Parse Slider values
	if (type.includes("slider")) {
		const sliderChunk = findChunk(containerChunk, "Slider");
		if (sliderChunk) {
			const sliderItems = extractItems(sliderChunk);
			return {
				type: "slider",
				min: sliderItems.Min as number,
				max: sliderItems.Max as number,
				current: sliderItems.Value as number,
				digits: sliderItems.Digits as number,
				interval: sliderItems.Interval as number,
			};
		}
	}

	// Parse Panel text
	if (type.includes("panel")) {
		const userText = containerItems.UserText;
		if (userText !== undefined) {
			return {
				type: "panel",
				text: String(userText),
			};
		}
	}

	// Parse Value List
	if (type.includes("value list")) {
		const listItems = findAllChunks(containerChunk, "ListItem");
		if (listItems.length > 0) {
			const items = listItems.map((item) => {
				const itemData = extractItems(item);
				return {
					name: itemData.Name as string,
					expression: itemData.Expression as string,
					selected: itemData.Selected === true,
				};
			});

			const selectedIndex = items.findIndex((item) => item.selected);

			return {
				type: "valueList",
				items,
				selectedIndex: selectedIndex >= 0 ? selectedIndex : undefined,
			};
		}
	}

	// Parse Get Number / other numeric inputs
	if (
		containerItems.Minimum !== undefined &&
		containerItems.Maximum !== undefined
	) {
		return {
			type: "number",
			min: containerItems.Minimum as number,
			max: containerItems.Maximum as number,
			current: containerItems.Value as number,
		};
	}

	// Parse Toggle (Boolean Toggle)
	if (type.includes("toggle")) {
		const toggleValue = containerItems.ToggleValue;
		if (toggleValue !== undefined) {
			return {
				type: "toggle",
				value: toggleValue === true,
			};
		}
	}

	// Parse Swatch (Colour Swatch)
	if (type.includes("swatch")) {
		const swatchColor = containerItems.SwatchColor;
		if (swatchColor !== undefined) {
			return {
				type: "swatch",
				color: swatchColor as string,
			};
		}
	}

	// Parse Button
	if (type.includes("button")) {
		const normalExpr = containerItems.ExpressionNormal as string;
		const pressedExpr = containerItems.ExpressionPressed as string;
		return {
			type: "button",
			normalExpression: normalExpr,
			pressedExpression: pressedExpr,
		};
	}

	// Parse generic text value
	if (
		containerItems.Value !== undefined &&
		typeof containerItems.Value === "string"
	) {
		return {
			type: "text",
			text: containerItems.Value,
		};
	}

	return undefined;
}

function parseVisuals(
	containerChunk: XmlChunk,
	containerItems: Record<string, unknown>,
	preExtractedAttrItems?: Record<string, unknown> | null
): Visuals | undefined {
	const visuals: Visuals = {};
	let hasVisuals = false;

	// Parse bounds from Attributes chunk
	const attrItems =
		preExtractedAttrItems !== undefined
			? preExtractedAttrItems
			: (() => {
					const attributesChunk = findChunk(containerChunk, "Attributes");
					return attributesChunk ? extractItems(attributesChunk) : null;
				})();

	if (attrItems) {
		if (attrItems.Bounds) {
			const bounds = attrItems.Bounds as {
				x: number;
				y: number;
				width: number;
				height: number;
			};
			visuals.bounds = bounds;
			hasVisuals = true;
		}

		if (attrItems.Pivot) {
			const pivot = attrItems.Pivot as { x: number; y: number };
			visuals.pivot = pivot;
			hasVisuals = true;
		}
	}

	// Parse color from container items (for groups)
	if (containerItems.Colour) {
		visuals.color = containerItems.Colour as string;
		hasVisuals = true;
	}

	return hasVisuals ? visuals : undefined;
}

function parseComponentState(
	containerChunk: XmlChunk,
	containerItems: Record<string, unknown>,
	hiddenWhenUnspecified: boolean,
	preExtractedAttrItems?: Record<string, unknown> | null
): ComponentState {
	const state: ComponentState = {
		hidden:
			containerItems.Hidden === undefined
				? hiddenWhenUnspecified
				: containerItems.Hidden === true,
		locked: containerItems.Locked === true,
		frozen: containerItems.Frozen === true,
	};

	// Selected lives in Attributes, not Container items.
	const attrItems =
		preExtractedAttrItems !== undefined
			? preExtractedAttrItems
			: (() => {
					const attributesChunk = findChunk(containerChunk, "Attributes");
					return attributesChunk ? extractItems(attributesChunk) : null;
				})();
	if (attrItems && attrItems.Selected !== undefined) {
		state.selected = attrItems.Selected === true;
	}

	return state;
}

interface ParsedComponent {
	component: Component;
	instanceGuid: string;
	containerChunk: XmlChunk;
}

function parseComponent(
	objectChunk: XmlChunk,
	options?: ParseOptions,
	libraryMap?: Map<string, string>
): ParsedComponent | null {
	const items = extractItems(objectChunk);
	const typeGuid = items.GUID as string;
	const name = items.Name as string;
	const libGuid = items.Lib as string | undefined;
	const isExternalPluginComponent =
		typeof libGuid === "string" &&
		libGuid.length > 0 &&
		libGuid !== "00000000-0000-0000-0000-000000000000";

	if (!typeGuid || !name) {
		return null;
	}

	const containerChunk = findChunk(objectChunk, "Container");
	if (!containerChunk) {
		return null;
	}

	const containerItems = extractItems(containerChunk);
	const instanceGuid = (containerItems.InstanceGuid as string) || typeGuid;
	const nickName = (containerItems.NickName as string) || name;

	const libraryName =
		libGuid && libraryMap ? libraryMap.get(libGuid) : undefined;

	const component: Component = {
		id: "", // Will be set by caller
		type: name,
		typeGuid,
		instanceGuid: instanceGuid,
		library: libraryName,
		description: containerItems.Description as string,
		nickName: nickName,
		inputs: {},
		outputs: {},
	};

	// Find ParameterData chunk
	const paramDataChunk = findChunk(containerChunk, "ParameterData");
	if (paramDataChunk) {
		const paramDataItems = extractItems(paramDataChunk);

		// Parse input params
		const inputCount = (paramDataItems.InputCount as number) || 0;
		const inputParams = findAllChunks(paramDataChunk, "InputParam");

		for (let i = 0; i < inputCount && i < inputParams.length; i++) {
			const param = parseParamChunk(
				inputParams[i],
				"input",
				options?.includeVisuals
			);
			if (param && param.nick) {
				const key = String(param.nick).toLowerCase();
				component.inputs[key] = param;
			}
		}

		// Parse output params
		const outputCount = (paramDataItems.OutputCount as number) || 0;
		const outputParams = findAllChunks(paramDataChunk, "OutputParam");

		for (let i = 0; i < outputCount && i < outputParams.length; i++) {
			const param = parseParamChunk(
				outputParams[i],
				"output",
				options?.includeVisuals
			);
			if (param && param.nick) {
				const key = String(param.nick).toLowerCase();
				component.outputs[key] = param;
			}
		}
	}

	// Also check for param_input and param_output chunks directly in container
	// (some components like Evaluate Surface use this format)
	const seenInputKeys = new Set<string>();
	const paramInputs = findAllChunks(containerChunk, "param_input");
	for (const paramChunk of paramInputs) {
		const param = parseParamChunk(paramChunk, "input", options?.includeVisuals);
		if (param && param.nick) {
			let key = String(param.nick).toLowerCase();
			if (seenInputKeys.has(key)) {
				key = `${key}_${paramChunk.index ?? seenInputKeys.size}`;
			}
			seenInputKeys.add(key);
			component.inputs[key] = param;
		}
	}

	const seenOutputKeys = new Set<string>();
	const paramOutputs = findAllChunks(containerChunk, "param_output");
	for (const paramChunk of paramOutputs) {
		const param = parseParamChunk(
			paramChunk,
			"output",
			options?.includeVisuals
		);
		if (param && param.nick) {
			let key = String(param.nick).toLowerCase();
			if (seenOutputKeys.has(key)) {
				key = `${key}_${paramChunk.index ?? seenOutputKeys.size}`;
			}
			seenOutputKeys.add(key);
			component.outputs[key] = param;
		}
	}

	// Handle container-level sources for primitive components (e.g., Text, Number)
	// These don't have ParameterData but have Source / WireDisplay directly in Container
	const sourceGuids = extractIndexedItems(containerChunk, "Source");
	if (sourceGuids.length > 0 && Object.keys(component.inputs).length === 0) {
		const input: InputPort = {
			description: "Input value",
			nick: "V",
			optional: true,
			source: sourceGuids[0],
			instanceGuid: instanceGuid,
		};
		if (sourceGuids.length > 1) {
			input.sources = sourceGuids;
		}
		if (options?.includeVisuals) {
			input.wireStyle = parseWireStyle(containerItems.WireDisplay);
		}
		component.inputs["value"] = input;
	}

	// Standalone parameters (Panel, Slider, Number, etc.) have no parameter
	// chunks, but other objects source their output via the component's
	// InstanceGuid. Components with explicit parameter structure can genuinely
	// have no outputs (for example Custom Preview), so do not invent one there.
	const isStandaloneParameter =
		paramDataChunk === undefined &&
		paramInputs.length === 0 &&
		paramOutputs.length === 0;
	if (isStandaloneParameter && Object.keys(component.outputs).length === 0) {
		const output: OutputPort = {
			nick: "V",
			instanceGuid: instanceGuid,
		};

		// Standalone parameters (Number, Panel, etc.) store data operations on
		// their Container instead of in a nested parameter chunk.
		const outputOptions = parsePortOptions(containerItems);
		if (outputOptions) output.options = outputOptions;

		component.outputs["value"] = output;
	}

	// Parse script if present
	const script = parseScript(containerChunk, name);
	if (script) {
		component.script = script;
	}

	// Parse expression if present (for Expression components)
	if (containerItems.Expression) {
		component.expression = String(containerItems.Expression);
	}

	// Parse internal expression if present (e.g., Number component with x/2)
	if (containerItems.InternalExpression) {
		component.internalExpression = String(containerItems.InternalExpression);
	}

	// Parse component value (for sliders, panels, value lists, etc.)
	const value = parseComponentValue(containerChunk, name, containerItems);
	if (value) {
		component.value = value;
	}

	// Parse cluster data if present (for Cluster components)
	const clusterData = containerItems.ClusterDocument as
		{ data: string; size: number } | undefined;
	if (clusterData) {
		component.cluster = {
			data: clusterData.data,
			size: clusterData.size,
		};
	}

	// Parse visuals if option is enabled
	if (options?.includeVisuals) {
		const attributesChunk = findChunk(containerChunk, "Attributes");
		const attrItems = attributesChunk ? extractItems(attributesChunk) : null;
		const visuals = parseVisuals(containerChunk, containerItems, attrItems);
		if (visuals) {
			component.visuals = visuals;
		}

		component.state = parseComponentState(
			containerChunk,
			containerItems,
			isExternalPluginComponent,
			attrItems
		);
	}

	return { component, instanceGuid, containerChunk };
}

export function parseGrasshopper(
	xmlData: ParsedXml,
	options?: ParseOptions
): ParsedGrasshopper {
	const archive = xmlData.Archive;
	if (!archive) {
		throw new Error("Invalid XML: Missing Archive root");
	}

	// Extract version
	const items = normalizeArray(archive.items?.item);
	const versionItem = items.find((i) => i.name === "ArchiveVersion");
	const version = versionItem
		? `${versionItem.Major}.${versionItem.Minor}.${versionItem.Revision}`
		: "0.0.0";

	// Navigate to DefinitionObjects
	const chunks = normalizeArray(archive.chunks?.chunk);
	const clipboardChunk = chunks.find(
		(c) =>
			c.name === "Clipboard" || c.name === "Archive" || c.name === "Definition"
	);

	if (!clipboardChunk) {
		return {
			version,
			components: {},
			wires: [],
		};
	}

	const clipboardChunks = normalizeArray(clipboardChunk.chunks?.chunk);
	const definitionObjectsChunk = clipboardChunks.find(
		(c) => c.name === "DefinitionObjects"
	);

	if (!definitionObjectsChunk) {
		return {
			version,
			components: {},
			wires: [],
		};
	}

	// Parse components with unique IDs
	const objectChunks = findAllChunks(definitionObjectsChunk, "Object");

	// Build library map from GHALibraries (moved before component parsing)
	const ghaLibsChunk = clipboardChunks.find((c) => c.name === "GHALibraries");
	const libraryMap = new Map<string, string>();
	if (ghaLibsChunk) {
		const libChunks = findAllChunks(ghaLibsChunk, "Library");
		for (const lib of libChunks) {
			const libItems = extractItems(lib);
			const libId = libItems.Id as string;
			const libName = libItems.Name as string;
			const libVersion = libItems.Version as string;
			if (libId && libName) {
				const fullName = libVersion ? `${libName} v${libVersion}` : libName;
				libraryMap.set(libId, fullName);
			}
		}
	}

	const components: Record<string, Component> = {};
	const guidToId: Map<string, string> = new Map();
	const outputPortGuidToHandle: Map<string, string> = new Map();
	const nickNameCounts: Map<string, number> = new Map();

	// First pass: generate unique IDs and build GUID mapping
	const parsedComponents: Array<{ parsed: ParsedComponent; id: string }> = [];

	for (const objectChunk of objectChunks) {
		const parsed = parseComponent(objectChunk, options, libraryMap);
		if (!parsed) continue;

		const baseNick = parsed.component.nickName || parsed.component.type;
		const count = (nickNameCounts.get(baseNick) || 0) + 1;
		nickNameCounts.set(baseNick, count);

		const uniqueId = count === 1 ? baseNick : `${baseNick}_${count}`;
		parsed.component.id = uniqueId;

		components[uniqueId] = parsed.component;
		guidToId.set(parsed.instanceGuid, uniqueId);

		// Map output port GUIDs → full handle ID ("${componentId}.${portKey}")
		// so input.source referencing an output port resolves to the correct handle
		for (const [portKey, outputPort] of Object.entries(
			parsed.component.outputs
		)) {
			if (outputPort.instanceGuid) {
				outputPortGuidToHandle.set(
					outputPort.instanceGuid,
					`${uniqueId}.${portKey}`
				);
			}
		}

		parsedComponents.push({ parsed, id: uniqueId });
	}

	// Build wires from input sources
	const wires: Wire[] = [];

	for (const { id: compId, parsed } of parsedComponents) {
		const component = parsed.component;
		for (const [inputName, input] of Object.entries(component.inputs)) {
			const allSources = input.sources ?? (input.source ? [input.source] : []);

			for (const src of allSources) {
				const resolvedFrom =
					outputPortGuidToHandle.get(src) ?? guidToId.get(src);

				if (resolvedFrom) {
					wires.push({
						from: resolvedFrom,
						to: `${compId}.${inputName}`,
						...(options?.includeVisuals && {
							style: input.wireStyle ?? "normal",
						}),
						sourceComponentGuid: src,
						targetPortGuid: input.instanceGuid,
					});
				} else {
					wires.push({
						from: src,
						to: `${compId}.${inputName}`,
						...(options?.includeVisuals && {
							style: input.wireStyle ?? "normal",
						}),
						sourceComponentGuid: src,
						targetPortGuid: input.instanceGuid,
					});
				}
			}

			if (input.source) {
				const resolvedFrom =
					outputPortGuidToHandle.get(input.source) ??
					guidToId.get(input.source);
				if (resolvedFrom) input.source = resolvedFrom;
			}
		}
	}

	// Resolve group members
	for (const { parsed } of parsedComponents) {
		const component = parsed.component;
		if (component.type === "Group") {
			const memberGuids = extractIndexedItems(parsed.containerChunk, "ID");
			component.members = memberGuids
				.map((guid) => guidToId.get(guid))
				.filter((id): id is string => id !== undefined);
		}
	}

	// Extract metadata
	const metadata: ParsedGrasshopper["metadata"] = {};

	const pluginVersionItem = [
		...normalizeArray(clipboardChunk.items?.item),
		...clipboardChunks.flatMap((c) => normalizeArray(c.items?.item)),
	].find((i) => i.name === "plugin_version");

	if (pluginVersionItem) {
		metadata.pluginVersion = `${pluginVersionItem.Major}.${pluginVersionItem.Minor}.${pluginVersionItem.Revision}`;
	}

	const documentHeaderChunk = clipboardChunks.find(
		(c) => c.name === "DocumentHeader"
	);
	if (documentHeaderChunk) {
		const docItems = extractItems(documentHeaderChunk);
		metadata.documentId = docItems.DocumentID as string;
	}

	if (ghaLibsChunk) {
		const libChunks = findAllChunks(ghaLibsChunk, "Library");
		metadata.libraries = libChunks.map((lib) => {
			const libItems = extractItems(lib);
			return {
				name: libItems.Name as string,
				version: "",
				author: libItems.Author as string,
			};
		});
	}

	const seen = new Set<string>();
	metadata.libraries = metadata.libraries?.filter((l) => {
		const key = `${l.name}__${l.version}__${l.author}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	return {
		version,
		components,
		wires,
		metadata,
	};
}

const GH_XML_PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "",
	parseAttributeValue: false,
	parseTagValue: false,
	trimValues: true,
	isArray: (name) => name === "item" || name === "chunk",
});

export function buildGhJson(
	xmlContent: string,
	options?: ParseOptions
): ParsedGrasshopper {
	const fast = parseFastGhXml(xmlContent);
	const parsed = fast.ok
		? fast.parsed
		: (GH_XML_PARSER.parse(xmlContent) as ParsedXml);
	return parseGrasshopper(parsed, options);
}

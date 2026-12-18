import { Inflate } from "pako";
import type { ParsedXml } from "parser/src/parser";
import { MAX_DECOMPRESSED_GH_XML_BYTES } from "@/types/types";

export class GhSizeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GhSizeError";
	}
}

const MAX_CHUNK_NESTING_DEPTH = 128;

type GhValue =
	| string
	| number
	| boolean
	| bigint
	| Uint8Array
	| { kind: "doublearray"; values: number[] }
	| { kind: "version"; major: number; minor: number; revision: number }
	| { kind: "point"; x: number; y: number }
	| { kind: "pointf"; x: number; y: number }
	| { kind: "point3d"; x: number; y: number; z: number }
	| { kind: "point4d"; x: number; y: number; z: number; w: number }
	| { kind: "size"; width: number; height: number }
	| { kind: "sizef"; width: number; height: number }
	| { kind: "rectangle"; x: number; y: number; width: number; height: number }
	| {
			kind: "rectanglef";
			x: number;
			y: number;
			width: number;
			height: number;
	  }
	| { kind: "color"; alpha: number; red: number; green: number; blue: number }
	| { kind: "interval1d"; a: number; b: number }
	| { kind: "interval2d"; au: number; bu: number; av: number; bv: number }
	| {
			kind: "line";
			ax: number;
			ay: number;
			az: number;
			bx: number;
			by: number;
			bz: number;
	  }
	| {
			kind: "plane";
			ox: number;
			oy: number;
			oz: number;
			xx: number;
			xy: number;
			xz: number;
			yx: number;
			yy: number;
			yz: number;
	  }
	| {
			kind: "boundingbox";
			minX: number;
			minY: number;
			minZ: number;
			maxX: number;
			maxY: number;
			maxZ: number;
	  };

interface GhItem {
	name: string;
	index: number;
	typeCode: number;
	value: GhValue;
}

interface GhChunk {
	name: string;
	index: number;
	items: GhItem[];
	chunks: GhChunk[];
}

const TYPE_NAMES: Record<number, string> = {
	1: "gh_bool",
	2: "gh_byte",
	3: "gh_int32",
	4: "gh_int64",
	5: "gh_single",
	6: "gh_double",
	7: "gh_decimal",
	8: "gh_date",
	9: "gh_guid",
	10: "gh_string",
	20: "gh_bytearray",
	21: "gh_doublearray",
	30: "gh_drawing_point",
	31: "gh_drawing_pointf",
	32: "gh_drawing_size",
	33: "gh_drawing_sizef",
	34: "gh_drawing_rectangle",
	35: "gh_drawing_rectanglef",
	36: "gh_drawing_color",
	37: "gh_bitmap",
	50: "gh_point2d",
	51: "gh_point3d",
	52: "gh_point4d",
	60: "gh_interval1d",
	61: "gh_interval2d",
	70: "gh_line",
	71: "gh_boundingbox",
	72: "gh_plane",
	80: "gh_version",
};

const BYTE_TO_HEX = Array.from({ length: 256 }, (_, i) =>
	i.toString(16).padStart(2, "0")
);

class GhBinaryReader {
	private offset = 0;
	private readonly view: DataView;
	private readonly utf8Decoder = new TextDecoder("utf-8", { fatal: true });

	constructor(private readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	get done() {
		return this.offset === this.bytes.byteLength;
	}

	readChunk(): GhChunk {
		return this.readChunkWithDepth(MAX_CHUNK_NESTING_DEPTH);
	}

	private readChunkWithDepth(maxDepth: number): GhChunk {
		if (maxDepth <= 0) {
			throw new Error(
				"Maximum chunk nesting depth exceeded in Grasshopper binary archive"
			);
		}

		const name = this.readString();
		const index = this.readInt32();
		const itemCount = this.readInt32();
		const chunkCount = this.readInt32();

		if (itemCount < 0 || chunkCount < 0) {
			throw new Error("Invalid Grasshopper binary chunk counts");
		}

		const items: GhItem[] = [];
		for (let i = 0; i < itemCount; i += 1) {
			items.push(this.readItem());
		}

		const chunks: GhChunk[] = [];
		for (let i = 0; i < chunkCount; i += 1) {
			chunks.push(this.readChunkWithDepth(maxDepth - 1));
		}

		return { name, index, items, chunks };
	}

	private readItem(): GhItem {
		const name = this.readString();
		const index = this.readInt32();
		const typeCode = this.readInt32();

		return {
			name,
			index,
			typeCode,
			value: this.readValue(typeCode),
		};
	}

	private readValue(typeCode: number): GhValue {
		switch (typeCode) {
			case 1:
				return this.readByte() !== 0;
			case 2:
				return this.readByte();
			case 3:
				return this.readInt32();
			case 4:
			case 8:
				return this.readInt64();
			case 5:
				return this.readFloat32();
			case 6:
				return this.readFloat64();
			case 7:
				return this.readDecimal();
			case 9:
				return this.readGuid();
			case 10:
				return this.readString();
			case 20:
			case 37:
				return this.readByteArray();
			case 21:
				return { kind: "doublearray", values: this.readDoubleArray() };
			case 30:
				return {
					kind: "point",
					x: this.readInt32(),
					y: this.readInt32(),
				};
			case 31:
				return {
					kind: "pointf",
					x: this.readFloat32(),
					y: this.readFloat32(),
				};
			case 32:
				return {
					kind: "size",
					width: this.readInt32(),
					height: this.readInt32(),
				};
			case 33:
				return {
					kind: "sizef",
					width: this.readFloat32(),
					height: this.readFloat32(),
				};
			case 34:
				return {
					kind: "rectangle",
					x: this.readInt32(),
					y: this.readInt32(),
					width: this.readInt32(),
					height: this.readInt32(),
				};
			case 35:
				return {
					kind: "rectanglef",
					x: this.readFloat32(),
					y: this.readFloat32(),
					width: this.readFloat32(),
					height: this.readFloat32(),
				};
			case 36: {
				const blue = this.readByte();
				const green = this.readByte();
				const red = this.readByte();
				const alpha = this.readByte();
				return { kind: "color", alpha, red, green, blue };
			}
			case 50:
				return {
					kind: "point",
					x: this.readFloat64(),
					y: this.readFloat64(),
				};
			case 51:
				return {
					kind: "point3d",
					x: this.readFloat64(),
					y: this.readFloat64(),
					z: this.readFloat64(),
				};
			case 52:
				return {
					kind: "point4d",
					x: this.readFloat64(),
					y: this.readFloat64(),
					z: this.readFloat64(),
					w: this.readFloat64(),
				};
			case 60:
				return {
					kind: "interval1d",
					a: this.readFloat64(),
					b: this.readFloat64(),
				};
			case 61:
				return {
					kind: "interval2d",
					au: this.readFloat64(),
					bu: this.readFloat64(),
					av: this.readFloat64(),
					bv: this.readFloat64(),
				};
			case 70:
				return {
					kind: "line",
					ax: this.readFloat64(),
					ay: this.readFloat64(),
					az: this.readFloat64(),
					bx: this.readFloat64(),
					by: this.readFloat64(),
					bz: this.readFloat64(),
				};
			case 71:
				return {
					kind: "boundingbox",
					minX: this.readFloat64(),
					minY: this.readFloat64(),
					minZ: this.readFloat64(),
					maxX: this.readFloat64(),
					maxY: this.readFloat64(),
					maxZ: this.readFloat64(),
				};
			case 72:
				return {
					kind: "plane",
					ox: this.readFloat64(),
					oy: this.readFloat64(),
					oz: this.readFloat64(),
					xx: this.readFloat64(),
					xy: this.readFloat64(),
					xz: this.readFloat64(),
					yx: this.readFloat64(),
					yy: this.readFloat64(),
					yz: this.readFloat64(),
				};
			case 80:
				return {
					kind: "version",
					major: this.readInt32(),
					minor: this.readInt32(),
					revision: this.readInt32(),
				};
			default:
				throw new Error(`Unsupported Grasshopper binary item type ${typeCode}`);
		}
	}

	private readByte() {
		this.ensure(1);
		return this.bytes[this.offset++];
	}

	private readInt32() {
		this.ensure(4);
		const value = this.view.getInt32(this.offset, true);
		this.offset += 4;
		return value;
	}

	private readUInt32() {
		this.ensure(4);
		const value = this.view.getUint32(this.offset, true);
		this.offset += 4;
		return value;
	}

	private readInt64() {
		const low = BigInt(this.readUInt32());
		const high = BigInt(this.readInt32());
		return (high << 32n) | low;
	}

	private readFloat32() {
		this.ensure(4);
		const value = this.view.getFloat32(this.offset, true);
		this.offset += 4;
		return value;
	}

	private readFloat64() {
		this.ensure(8);
		const value = this.view.getFloat64(this.offset, true);
		this.offset += 8;
		return value;
	}

	private readDecimal() {
		const low = BigInt(this.readUInt32());
		const mid = BigInt(this.readUInt32());
		const high = BigInt(this.readUInt32());
		const flags = this.readUInt32();
		const scale = (flags >> 16) & 0x7f;
		const negative = (flags & 0x80000000) !== 0;
		const raw = (high << 64n) | (mid << 32n) | low;
		const digits = raw.toString().padStart(scale + 1, "0");
		const whole = digits.slice(0, digits.length - scale);
		const fraction = scale > 0 ? `.${digits.slice(-scale)}` : "";
		return `${negative ? "-" : ""}${whole}${fraction}`;
	}

	private readGuid() {
		this.ensure(16);
		const o = this.offset;
		const b = this.bytes;
		const p1 = this.view.getUint32(o, true).toString(16).padStart(8, "0");
		const p2 = this.view
			.getUint16(o + 4, true)
			.toString(16)
			.padStart(4, "0");
		const p3 = this.view
			.getUint16(o + 6, true)
			.toString(16)
			.padStart(4, "0");
		const p4 = BYTE_TO_HEX[b[o + 8]] + BYTE_TO_HEX[b[o + 9]];
		const p5 =
			BYTE_TO_HEX[b[o + 10]] +
			BYTE_TO_HEX[b[o + 11]] +
			BYTE_TO_HEX[b[o + 12]] +
			BYTE_TO_HEX[b[o + 13]] +
			BYTE_TO_HEX[b[o + 14]] +
			BYTE_TO_HEX[b[o + 15]];
		this.offset += 16;
		return `${p1}-${p2}-${p3}-${p4}-${p5}`;
	}

	private readByteArray() {
		const length = this.readInt32();
		if (length < 0) {
			throw new Error("Invalid Grasshopper binary byte array length");
		}
		this.ensure(length);
		const value = this.bytes.slice(this.offset, this.offset + length);
		this.offset += length;
		return value;
	}

	private readDoubleArray() {
		const length = this.readInt32();
		if (length < 0) {
			throw new Error("Invalid Grasshopper binary double array length");
		}
		if (length > Math.floor((this.bytes.byteLength - this.offset) / 8)) {
			throw new Error("Unexpected end of Grasshopper binary archive");
		}

		const values: number[] = [];
		for (let i = 0; i < length; i += 1) {
			values.push(this.readFloat64());
		}
		return values;
	}

	private readString() {
		const length = this.read7BitEncodedInt();
		if (length < 0) {
			throw new Error("Invalid Grasshopper binary string length");
		}
		this.ensure(length);
		const value = this.utf8Decoder.decode(
			this.bytes.subarray(this.offset, this.offset + length)
		);
		this.offset += length;
		return value;
	}

	private read7BitEncodedInt() {
		let count = 0;
		let shift = 0;

		for (;;) {
			const byte = this.readByte();
			const payload = byte & 0x7f;
			if (shift === 28 && payload > 0x07) {
				throw new Error("Invalid Grasshopper binary string length");
			}
			count = (count | (payload << shift)) >>> 0;
			if ((byte & 0x80) === 0) return count;
			shift += 7;
			if (shift > 28) {
				throw new Error("Invalid Grasshopper binary string length");
			}
		}
	}

	private ensure(length: number) {
		if (this.offset + length > this.bytes.byteLength) {
			throw new Error("Unexpected end of Grasshopper binary archive");
		}
	}
}

function escapeXml(value: string) {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function formatNumber(value: number) {
	if (Object.is(value, -0)) return "0";
	return String(value);
}

function bytesToBase64(bytes: Uint8Array) {
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes).toString("base64");
	}

	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.slice(i, i + chunkSize));
	}
	return btoa(binary);
}

function doublesToBytes(values: number[]) {
	const bytes = new Uint8Array(values.length * 8);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < values.length; i += 1) {
		view.setFloat64(i * 8, values[i], true);
	}
	return bytes;
}

class SizeBoundedWriter {
	private readonly lines: string[] = [];
	private length = 0;

	constructor(private readonly maxLength: number) {}

	push(line: string): void {
		this.length += line.length + 1;
		if (this.length > this.maxLength) {
			throw new GhSizeError("Grasshopper binary XML output exceeds size limit");
		}
		this.lines.push(line);
	}

	join(): string {
		return this.lines.join("\n");
	}
}

function itemValueToXml(item: GhItem, indent: string) {
	const value = item.value;

	if (typeof value === "string") {
		return `${escapeXml(value)}`;
	}
	if (typeof value === "number") {
		return `${formatNumber(value)}`;
	}
	if (typeof value === "boolean") {
		return value ? "true" : "false";
	}
	if (typeof value === "bigint") {
		return value.toString();
	}
	if (value instanceof Uint8Array) {
		return `\n${indent}  <stream length="${value.byteLength}">${bytesToBase64(
			value
		)}</stream>\n${indent}`;
	}

	switch (value.kind) {
		case "doublearray":
			return `\n${indent}  <stream length="${value.values.length}">${bytesToBase64(
				doublesToBytes(value.values)
			)}</stream>\n${indent}`;
		case "version":
			return `\n${indent}  <Major>${value.major}</Major>\n${indent}  <Minor>${value.minor}</Minor>\n${indent}  <Revision>${value.revision}</Revision>\n${indent}`;
		case "point":
		case "pointf":
			return `\n${indent}  <X>${formatNumber(value.x)}</X>\n${indent}  <Y>${formatNumber(value.y)}</Y>\n${indent}`;
		case "point3d":
			return `\n${indent}  <X>${formatNumber(value.x)}</X>\n${indent}  <Y>${formatNumber(value.y)}</Y>\n${indent}  <Z>${formatNumber(value.z)}</Z>\n${indent}`;
		case "point4d":
			return `\n${indent}  <X>${formatNumber(value.x)}</X>\n${indent}  <Y>${formatNumber(value.y)}</Y>\n${indent}  <Z>${formatNumber(value.z)}</Z>\n${indent}  <W>${formatNumber(value.w)}</W>\n${indent}`;
		case "size":
		case "sizef":
			return `\n${indent}  <W>${formatNumber(value.width)}</W>\n${indent}  <H>${formatNumber(value.height)}</H>\n${indent}`;
		case "rectangle":
		case "rectanglef":
			return `\n${indent}  <X>${formatNumber(value.x)}</X>\n${indent}  <Y>${formatNumber(value.y)}</Y>\n${indent}  <W>${formatNumber(value.width)}</W>\n${indent}  <H>${formatNumber(value.height)}</H>\n${indent}`;
		case "color":
			return `\n${indent}  <ARGB>${value.alpha};${value.red};${value.green};${value.blue}</ARGB>\n${indent}`;
		case "interval1d":
			return `\n${indent}  <A>${formatNumber(value.a)}</A>\n${indent}  <B>${formatNumber(value.b)}</B>\n${indent}`;
		case "interval2d":
			return `\n${indent}  <Au>${formatNumber(value.au)}</Au>\n${indent}  <Bu>${formatNumber(value.bu)}</Bu>\n${indent}  <Av>${formatNumber(value.av)}</Av>\n${indent}  <Bv>${formatNumber(value.bv)}</Bv>\n${indent}`;
		case "line":
			return `\n${indent}  <Ax>${formatNumber(value.ax)}</Ax>\n${indent}  <Ay>${formatNumber(value.ay)}</Ay>\n${indent}  <Az>${formatNumber(value.az)}</Az>\n${indent}  <Bx>${formatNumber(value.bx)}</Bx>\n${indent}  <By>${formatNumber(value.by)}</By>\n${indent}  <Bz>${formatNumber(value.bz)}</Bz>\n${indent}`;
		case "boundingbox":
			return `\n${indent}  <MinX>${formatNumber(value.minX)}</MinX>\n${indent}  <MinY>${formatNumber(value.minY)}</MinY>\n${indent}  <MinZ>${formatNumber(value.minZ)}</MinZ>\n${indent}  <MaxX>${formatNumber(value.maxX)}</MaxX>\n${indent}  <MaxY>${formatNumber(value.maxY)}</MaxY>\n${indent}  <MaxZ>${formatNumber(value.maxZ)}</MaxZ>\n${indent}`;
		case "plane":
			return `\n${indent}  <Ox>${formatNumber(value.ox)}</Ox>\n${indent}  <Oy>${formatNumber(value.oy)}</Oy>\n${indent}  <Oz>${formatNumber(value.oz)}</Oz>\n${indent}  <Xx>${formatNumber(value.xx)}</Xx>\n${indent}  <Xy>${formatNumber(value.xy)}</Xy>\n${indent}  <Xz>${formatNumber(value.xz)}</Xz>\n${indent}  <Yx>${formatNumber(value.yx)}</Yx>\n${indent}  <Yy>${formatNumber(value.yy)}</Yy>\n${indent}  <Yz>${formatNumber(value.yz)}</Yz>\n${indent}`;
	}
}

function itemToXml(item: GhItem, depth: number, writer: SizeBoundedWriter) {
	const indent = "  ".repeat(depth);
	const typeName = TYPE_NAMES[item.typeCode] ?? "gh_unknown";
	const index = item.index >= 0 ? ` index="${item.index}"` : "";
	writer.push(
		`${indent}<item name="${escapeXml(item.name)}"${index} type_name="${typeName}" type_code="${item.typeCode}">${itemValueToXml(item, indent)}</item>`
	);
}

function chunkToXml(chunk: GhChunk, depth: number, writer: SizeBoundedWriter) {
	const indent = "  ".repeat(depth);
	const index = chunk.index >= 0 ? ` index="${chunk.index}"` : "";
	writer.push(`${indent}<chunk name="${escapeXml(chunk.name)}"${index}>`);

	if (chunk.items.length > 0) {
		writer.push(`${indent}  <items count="${chunk.items.length}">`);
		for (const item of chunk.items) {
			itemToXml(item, depth + 2, writer);
		}
		writer.push(`${indent}  </items>`);
	}

	if (chunk.chunks.length > 0) {
		writer.push(`${indent}  <chunks count="${chunk.chunks.length}">`);
		for (const child of chunk.chunks) {
			chunkToXml(child, depth + 2, writer);
		}
		writer.push(`${indent}  </chunks>`);
	}

	writer.push(`${indent}</chunk>`);
}

function archiveToXml(root: GhChunk, maxOutputBytes: number) {
	const writer = new SizeBoundedWriter(maxOutputBytes);

	writer.push('<?xml version="1.0" encoding="utf-8" standalone="yes"?>');
	writer.push(`<Archive name="${escapeXml(root.name)}">`);
	writer.push("  <!--Grasshopper archive-->");
	writer.push(
		"  <!--Grasshopper and GH_IO.dll are copyrighted by Robert McNeel & Associates-->"
	);
	writer.push(
		"  <!--Archive generated by GH_IO.dll file utility library {0.2.0002}-->"
	);

	if (root.items.length > 0) {
		writer.push(`  <items count="${root.items.length}">`);
		for (const item of root.items) {
			itemToXml(item, 2, writer);
		}
		writer.push("  </items>");
	}

	if (root.chunks.length > 0) {
		writer.push(`  <chunks count="${root.chunks.length}">`);
		for (const chunk of root.chunks) {
			chunkToXml(chunk, 2, writer);
		}
		writer.push("  </chunks>");
	}

	writer.push("</Archive>");
	return writer.join();
}

export function inflateGrasshopperBinary(
	data: ArrayBuffer,
	maxBytes = MAX_DECOMPRESSED_GH_XML_BYTES
) {
	const chunks: Uint8Array[] = [];
	let total = 0;
	const inflator = new Inflate({ raw: true, chunkSize: 64 * 1024 });

	inflator.onData = (chunk: Uint8Array) => {
		total += chunk.length;
		if (total > maxBytes) {
			throw new GhSizeError("GhXml is too large");
		}
		chunks.push(chunk);
	};

	try {
		if (!inflator.push(new Uint8Array(data), true)) {
			throw new Error(inflator.msg || "Failed to inflate native .gh archive");
		}
	} catch (err) {
		if (err instanceof GhSizeError) {
			throw err;
		}
		throw new Error(
			`Failed to inflate native .gh archive: ${
				err instanceof Error ? err.message : String(err)
			}`
		);
	}

	if (chunks.length === 0) {
		throw new Error("Failed to inflate native .gh archive: empty output");
	}

	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.length;
	}

	return result;
}

function normalizeBinaryArchiveForClipboard(root: GhChunk): GhChunk {
	if (root.chunks.some((chunk) => chunk.name === "Clipboard")) {
		return root;
	}
	const definition = root.chunks.find((chunk) => chunk.name === "Definition");
	if (!definition) return root;
	return {
		...root,
		chunks: [{ ...definition, name: "Clipboard" }],
	};
}

function ghItemToParsedXmlItem(item: GhItem): Record<string, unknown> {
	const typeName = TYPE_NAMES[item.typeCode] ?? "gh_unknown";
	const out: Record<string, unknown> = {
		name: item.name,
		type_name: typeName,
		type_code: String(item.typeCode),
	};
	if (item.index >= 0) {
		out.index = String(item.index);
	}

	const value = item.value;
	if (typeof value === "string") {
		const trimmed = value.replace(/\r\n?/g, "\n").trim();
		if (trimmed.length > 0) out["#text"] = trimmed;
	} else if (typeof value === "number") {
		out["#text"] = formatNumber(value);
	} else if (typeof value === "boolean") {
		out["#text"] = value ? "true" : "false";
	} else if (typeof value === "bigint") {
		out["#text"] = value.toString();
	} else if (value instanceof Uint8Array) {
		out.stream = {
			length: String(value.byteLength),
			"#text": bytesToBase64(value),
		};
	} else {
		switch (value.kind) {
			case "doublearray":
				out.stream = {
					length: String(value.values.length),
					"#text": bytesToBase64(doublesToBytes(value.values)),
				};
				break;
			case "version":
				out.Major = String(value.major);
				out.Minor = String(value.minor);
				out.Revision = String(value.revision);
				break;
			case "point":
			case "pointf":
				out.X = formatNumber(value.x);
				out.Y = formatNumber(value.y);
				break;
			case "rectangle":
			case "rectanglef":
				out.X = formatNumber(value.x);
				out.Y = formatNumber(value.y);
				out.W = formatNumber(value.width);
				out.H = formatNumber(value.height);
				break;
			case "color":
				out.ARGB = `${value.alpha};${value.red};${value.green};${value.blue}`;
				break;
			default:
				break;
		}
	}

	return out;
}

const SKIPPED_BINARY_CHUNKS = new Set([
	"PersistentData",
	"PanelProperties",
	"ConverterData",
	"Gradient",
	"Grip",
]);

function ghChunkToParsedXmlChunk(
	chunk: GhChunk,
	depth: number
): Record<string, unknown> {
	const out: Record<string, unknown> = { name: chunk.name };
	if (chunk.index >= 0) {
		out.index = String(chunk.index);
	}
	if (chunk.items.length > 0) {
		out.items = {
			count: String(chunk.items.length),
			item: chunk.items.map(ghItemToParsedXmlItem),
		};
	}
	if (chunk.chunks.length > 0) {
		const children: Record<string, unknown>[] = [];
		for (const child of chunk.chunks) {
			if (depth >= 2 && SKIPPED_BINARY_CHUNKS.has(child.name)) continue;
			children.push(ghChunkToParsedXmlChunk(child, depth + 1));
		}
		if (children.length > 0) {
			out.chunks = {
				count: String(children.length),
				chunk: children,
			};
		}
	}
	return out;
}

function archiveToParsedXml(root: GhChunk): ParsedXml {
	return {
		Archive: {
			name: root.name,
			...(root.items.length > 0
				? {
						items: {
							count: String(root.items.length),
							item: root.items.map(ghItemToParsedXmlItem),
						},
					}
				: {}),
			...(root.chunks.length > 0
				? {
						chunks: {
							count: String(root.chunks.length),
							chunk: root.chunks.map((chunk) =>
								ghChunkToParsedXmlChunk(chunk, 1)
							),
						},
					}
				: {}),
		},
	};
}

export function grasshopperBinaryToXml(
	bytes: Uint8Array,
	maxOutputBytes = MAX_DECOMPRESSED_GH_XML_BYTES
) {
	const reader = new GhBinaryReader(bytes);
	const root = reader.readChunk();

	if (!reader.done) {
		throw new Error("Unexpected trailing bytes in Grasshopper binary archive");
	}

	return archiveToXml(root, maxOutputBytes);
}

/**
 * Decodes a native binary Grasshopper archive directly into both clipboard-ready
 * XML and a `ParsedXml` tree in one pass, avoiding an XML serialize -> re-parse
 * round-trip on large `.gh` files.
 */
export function grasshopperBinaryToArchive(
	bytes: Uint8Array,
	maxOutputBytes = MAX_DECOMPRESSED_GH_XML_BYTES
): { xml: string; parsedXml: ParsedXml } {
	const reader = new GhBinaryReader(bytes);
	const root = reader.readChunk();

	if (!reader.done) {
		throw new Error("Unexpected trailing bytes in Grasshopper binary archive");
	}

	const normalizedRoot = normalizeBinaryArchiveForClipboard(root);
	return {
		xml: archiveToXml(normalizedRoot, maxOutputBytes),
		parsedXml: archiveToParsedXml(normalizedRoot),
	};
}

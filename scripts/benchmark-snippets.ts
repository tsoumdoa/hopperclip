// Run with Bun from the repository root. These are CPU timings, excluding
// network access, clipboard permissions, worker transfer and browser paint.
import { readFileSync } from "node:fs";
import { buildGhJson } from "../parser/src/parser";
import { generateFlowData } from "../src/app/duckerweb/gh-flow-generator";
import { normalizeGhXmlForClipboard } from "../src/app/utils/gh-xml";

const runs = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 100) {
	throw new Error("Pass a sample count between 1 and 100");
}

function measure(xml: string) {
	const start = performance.now();
	const parsed = buildGhJson(xml, { includeVisuals: true });
	const graphStart = performance.now();
	const { nodes } = generateFlowData(parsed);
	const copyStart = performance.now();
	normalizeGhXmlForClipboard(xml);
	return {
		nodes: nodes.length,
		parse: graphStart - start,
		graph: copyStart - graphStart,
		normalize: performance.now() - copyStart,
	};
}

for (const fixture of ["three", "all"]) {
	const xml = readFileSync(`parser/sand/xmls/${fixture}.xml`, "utf8");
	const first = measure(xml);
	const samples = Array.from({ length: runs }, () => measure(xml));
	console.log(`${fixture}.xml · ${first.nodes} nodes · ${runs} warm runs · ms`);
	console.table(
		(["parse", "graph", "normalize"] as const).map((step) => {
			const times = samples.map((sample) => sample[step]).sort((a, b) => a - b);
			return {
				step,
				first: first[step].toFixed(1),
				p50: times[Math.ceil(runs * 0.5) - 1].toFixed(1),
				p95: runs >= 20 ? times[Math.ceil(runs * 0.95) - 1].toFixed(1) : "—",
			};
		})
	);
}

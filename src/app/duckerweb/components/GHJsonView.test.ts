import { describe, expect, test } from "vitest";
import {
	computeJsonVisibleRange,
	JSON_HIGHLIGHT_CHAR_LIMIT,
	shouldVirtualizeJson,
} from "./GHJsonView";

describe("shouldVirtualizeJson", () => {
	test("uses syntax highlighting up to the limit and virtualizes above it", () => {
		expect(shouldVirtualizeJson(0)).toBe(false);
		expect(shouldVirtualizeJson(JSON_HIGHLIGHT_CHAR_LIMIT)).toBe(false);
		expect(shouldVirtualizeJson(JSON_HIGHLIGHT_CHAR_LIMIT + 1)).toBe(true);
	});
});

describe("computeJsonVisibleRange", () => {
	test("handles empty input", () => {
		expect(computeJsonVisibleRange(0, 600, 0)).toEqual({ start: 0, end: 0 });
	});

	test("clamps overscan window to document bounds", () => {
		const top = computeJsonVisibleRange(0, 360, 10_000);
		expect(top.start).toBe(0);
		expect(top.end).toBeGreaterThan(20);
		expect(top.end).toBeLessThan(100);

		const mid = computeJsonVisibleRange(18_000, 360, 10_000);
		expect(mid.start).toBeGreaterThan(900);
		expect(mid.end).toBeGreaterThan(mid.start);
		expect(mid.end - mid.start).toBeLessThan(100);

		const bottom = computeJsonVisibleRange(180_000, 360, 10_000);
		expect(bottom.end).toBe(10_000);
	});
});

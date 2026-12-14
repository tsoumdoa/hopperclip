import { describe, expect, test } from "vitest";
import {
	EMPTY_TAG_FILTERS,
	formatLibraryDescription,
	parseTagFilters,
} from "./library-route-helpers";

describe("formatLibraryDescription", () => {
	test("falls back cleanly before Clerk user data loads or when name fields are blank", () => {
		expect(formatLibraryDescription(undefined)).toBe(
			"Your Grasshopper snippets"
		);
		expect(formatLibraryDescription(null)).toBe("Your Grasshopper snippets");
		expect(formatLibraryDescription({ username: "   ", firstName: "" })).toBe(
			"Your Grasshopper snippets"
		);
	});

	test("prefers username and falls back to firstName", () => {
		expect(
			formatLibraryDescription({ username: "alice", firstName: "Alice" })
		).toBe("alice's Grasshopper snippets");
		expect(
			formatLibraryDescription({ username: null, firstName: "Alice" })
		).toBe("Alice's Grasshopper snippets");
	});
});

describe("parseTagFilters", () => {
	test("returns the shared stable EMPTY_TAG_FILTERS reference when empty or missing", () => {
		expect(parseTagFilters(undefined)).toBe(EMPTY_TAG_FILTERS);
		expect(parseTagFilters("")).toBe(EMPTY_TAG_FILTERS);
		expect(parseTagFilters(",,,")).toBe(EMPTY_TAG_FILTERS);
		expect(parseTagFilters(["a"])).toBe(EMPTY_TAG_FILTERS);
	});

	test("parses comma-separated tags while dropping empty segments", () => {
		expect(parseTagFilters("voronoi,solar")).toEqual(["voronoi", "solar"]);
		expect(parseTagFilters(",voronoi,,solar,")).toEqual(["voronoi", "solar"]);
	});
});

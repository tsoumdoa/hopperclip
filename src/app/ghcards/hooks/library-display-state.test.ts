import { expect, test } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import type { GhPost } from "@/types/types";
import { deriveLibraryDisplayState } from "./library-display-state";

function makePost(id: string): GhPost {
	return {
		_id: id as Id<"post">,
		_creationTime: 1,
		name: `Card${id}`,
		description: "",
		dateCreated: "2026-01-01T00:00:00.000Z",
		dateUpdated: "2026-01-01T00:00:00.000Z",
		bucketUrl: `bucket-${id}`,
		tags: [],
		usageCount: 0,
	};
}

test("keeps paged results visible during initial search transition without flashing skeletons or empty state", () => {
	const paged = [makePost("1"), makePost("2")];
	const state = deriveLibraryDisplayState({
		hasSearchKeyword: true,
		isSearchPending: true,
		filteredCards: [],
		visible: 24,
		pageResults: paged,
		pageStatus: "CanLoadMore",
		lastSettledSearchCards: null,
	});

	expect(state.cards).toBe(paged);
	expect(state.isLoading).toBe(false);
	expect(state.canLoadMore).toBe(false);
	expect(state.exhausted).toBe(false);
	expect(state.showLoadingMoreSkeletons).toBe(false);
});

test("keeps previous settled search results while refining a search keyword", () => {
	const paged = [makePost("1"), makePost("2"), makePost("3")];
	const settled = [makePost("2"), makePost("3")];
	const state = deriveLibraryDisplayState({
		hasSearchKeyword: true,
		isSearchPending: true,
		filteredCards: [],
		visible: 1,
		pageResults: paged,
		pageStatus: "Exhausted",
		lastSettledSearchCards: settled,
	});

	expect(state.cards.map((c) => c._id)).toEqual(["2"]);
	expect(state.isLoading).toBe(false);
	expect(state.exhausted).toBe(false);
});

test("does not flash skeletons when refining a previously settled empty search", () => {
	const state = deriveLibraryDisplayState({
		hasSearchKeyword: true,
		isSearchPending: true,
		filteredCards: [],
		visible: 24,
		pageResults: [makePost("1")],
		pageStatus: "Exhausted",
		lastSettledSearchCards: [],
	});

	expect(state.cards).toEqual([]);
	expect(state.isLoading).toBe(false);
	expect(state.exhausted).toBe(false);
});

test("shows loading skeleton only when search is pending and no paged or settled cards exist", () => {
	const state = deriveLibraryDisplayState({
		hasSearchKeyword: true,
		isSearchPending: true,
		filteredCards: [],
		visible: 24,
		pageResults: [],
		pageStatus: "LoadingFirstPage",
		lastSettledSearchCards: null,
	});

	expect(state.cards).toEqual([]);
	expect(state.isLoading).toBe(true);
	expect(state.exhausted).toBe(false);
});

test("returns settled search matches with pagination and immediately restores paged results on clear", () => {
	const paged = [makePost("1"), makePost("2")];
	const filtered = [makePost("10"), makePost("11"), makePost("12")];

	const settled = deriveLibraryDisplayState({
		hasSearchKeyword: true,
		isSearchPending: false,
		filteredCards: filtered,
		visible: 2,
		pageResults: paged,
		pageStatus: "CanLoadMore",
		lastSettledSearchCards: null,
	});
	expect(settled.cards.map((c) => c._id)).toEqual(["10", "11"]);
	expect(settled.isLoading).toBe(false);
	expect(settled.canLoadMore).toBe(true);
	expect(settled.exhausted).toBe(true);

	const cleared = deriveLibraryDisplayState({
		hasSearchKeyword: false,
		isSearchPending: false,
		filteredCards: filtered,
		visible: 2,
		pageResults: paged,
		pageStatus: "CanLoadMore",
		lastSettledSearchCards: null,
	});
	expect(cleared.cards).toBe(paged);
	expect(cleared.isLoading).toBe(false);
	expect(cleared.canLoadMore).toBe(true);
	expect(cleared.exhausted).toBe(false);
});

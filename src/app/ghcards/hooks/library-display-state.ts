import type { GhPost } from "@/types/types";

export type PaginatedQueryStatus =
	"LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

export type LibraryDisplayState = {
	cards: GhPost[];
	isLoading: boolean;
	canLoadMore: boolean;
	exhausted: boolean;
	showLoadingMoreSkeletons: boolean;
};

/**
 * Resolves the grid state across paginated browsing and search transitions.
 * During search transitions (corpus loading, Fuse loading, or deferred search
 * catching up), keeps the last settled search results or current paged results
 * visible instead of flashing skeletons or an empty state.
 */
export function deriveLibraryDisplayState(params: {
	hasSearchKeyword: boolean;
	isSearchPending: boolean;
	filteredCards: GhPost[];
	visible: number;
	pageResults: GhPost[];
	pageStatus: PaginatedQueryStatus;
	lastSettledSearchCards: GhPost[] | null;
}): LibraryDisplayState {
	if (!params.hasSearchKeyword) {
		return {
			cards: params.pageResults,
			isLoading: params.pageStatus === "LoadingFirstPage",
			canLoadMore: params.pageStatus === "CanLoadMore",
			exhausted: params.pageStatus === "Exhausted",
			showLoadingMoreSkeletons: params.pageStatus === "LoadingMore",
		};
	}

	if (!params.isSearchPending) {
		return {
			cards: params.filteredCards.slice(0, params.visible),
			isLoading: false,
			canLoadMore: params.visible < params.filteredCards.length,
			exhausted: true,
			showLoadingMoreSkeletons: false,
		};
	}

	const preservedCards =
		params.lastSettledSearchCards !== null
			? params.lastSettledSearchCards.slice(0, params.visible)
			: params.pageResults;
	const hasPreservedState =
		params.lastSettledSearchCards !== null || params.pageResults.length > 0;

	return {
		cards: preservedCards,
		isLoading: !hasPreservedState,
		canLoadMore: false,
		exhausted: false,
		showLoadingMoreSkeletons: false,
	};
}

export const EMPTY_TAG_FILTERS: string[] = [];

export function parseTagFilters(raw: unknown): string[] {
	if (typeof raw !== "string" || raw.length === 0) {
		return EMPTY_TAG_FILTERS;
	}
	const parsed = raw.split(",").filter(Boolean);
	return parsed.length > 0 ? parsed : EMPTY_TAG_FILTERS;
}

export function formatLibraryDescription(
	user:
		| {
				username?: string | null;
				firstName?: string | null;
		  }
		| null
		| undefined
): string {
	const displayName = user?.username?.trim() || user?.firstName?.trim();
	return displayName
		? `${displayName}'s Grasshopper snippets`
		: "Your Grasshopper snippets";
}

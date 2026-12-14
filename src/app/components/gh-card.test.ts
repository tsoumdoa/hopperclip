import { expect, test, vi } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import type { GhPost } from "@/types/types";

vi.mock("@/env", () => ({
	env: {
		VITE_HOSTING_DOMAIN: "https://hopperclip.test",
		R2_ACCESS_KEY_ID: "test-access-key",
		R2_SECRET_ACCESS_KEY: "test-secret-key",
		R2_URL: "https://r2.hopperclip.test",
	},
}));

const { areGhCardPropsEqual } = await import("./gh-card");

function makePost(overrides: Partial<GhPost> = {}): GhPost {
	return {
		_id: "post-1" as Id<"post">,
		_creationTime: 1,
		name: "GridPanel",
		description: "Makes a grid",
		dateCreated: "2026-01-01T00:00:00.000Z",
		dateUpdated: "2026-01-02T00:00:00.000Z",
		bucketUrl: "bucket-v1",
		tags: ["panel", "grid"],
		usageCount: 3,
		activeShareExpiresAt: undefined,
		...overrides,
	};
}

test("areGhCardPropsEqual skips re-render when card data and handlers are equivalent", () => {
	const onOpenViewer = vi.fn();
	const prev = {
		cardInfo: makePost(),
		tagFilters: ["panel"],
		onOpenViewer,
	};
	const next = {
		// Distinct object/array references with identical rendered fields
		cardInfo: makePost(),
		tagFilters: ["panel"],
		onOpenViewer,
	};
	expect(areGhCardPropsEqual(prev, next)).toBe(true);
});

test("areGhCardPropsEqual detects changes in card fields, tag filters, or viewer callback", () => {
	const onOpenViewer = vi.fn();
	const base = {
		cardInfo: makePost(),
		tagFilters: ["panel"],
		onOpenViewer,
	};

	expect(
		areGhCardPropsEqual(base, {
			...base,
			cardInfo: makePost({ name: "Renamed" }),
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			cardInfo: makePost({ bucketUrl: "bucket-v2" }),
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			cardInfo: makePost({ tags: ["panel"] }),
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			cardInfo: makePost({ usageCount: 4 }),
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			cardInfo: makePost({
				activeShareExpiresAt: "2027-01-01T00:00:00.000Z",
			}),
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			tagFilters: ["grid"],
		})
	).toBe(false);
	expect(
		areGhCardPropsEqual(base, {
			...base,
			onOpenViewer: vi.fn(),
		})
	).toBe(false);
});

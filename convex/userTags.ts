import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { UserTag } from "../src/types/types";

const MAX_TAG_EXISTENCE_LOOKUPS = 20;

export function normalizePostTags(tags?: readonly string[]): string[] {
	return [...new Set(tags ?? [])];
}

export function sortUserTags(tags: UserTag[]): UserTag[] {
	tags.sort((a, b) => {
		if (a.tag < b.tag) return -1;
		if (a.tag > b.tag) return 1;
		return 0;
	});
	return tags;
}

export function computeTagCountsFromPosts(
	posts: Iterable<{ tags?: readonly string[] }>
): Map<string, number> {
	const counts = new Map<string, number>();
	for (const post of posts) {
		for (const tag of new Set(post.tags ?? [])) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
		}
	}
	return counts;
}

export function findUserTagState(ctx: QueryCtx, clerkUserId: string) {
	return ctx.db
		.query("userTagState")
		.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", clerkUserId))
		.unique();
}

export async function isUserTagsReady(
	ctx: QueryCtx,
	clerkUserId: string
): Promise<boolean> {
	const state = await findUserTagState(ctx, clerkUserId);
	return state?.ready === true;
}

export async function readUserTags(
	ctx: QueryCtx,
	clerkUserId: string
): Promise<UserTag[]> {
	if (await isUserTagsReady(ctx, clerkUserId)) {
		const rows = await ctx.db
			.query("userTags")
			.withIndex("by_user_tag", (q) => q.eq("clerkUserId", clerkUserId))
			.collect();
		return sortUserTags(
			rows
				.filter((row) => row.count > 0)
				.map((row) => ({ tag: row.tag, count: row.count }))
		);
	}

	// Safe fallback for legacy users whose materialized counts have not been backfilled yet.
	const posts = await ctx.db
		.query("post")
		.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", clerkUserId))
		.collect();
	const counts = computeTagCountsFromPosts(posts);
	return sortUserTags(Array.from(counts, ([tag, count]) => ({ tag, count })));
}

// OR filters only need one matching tag. Unknown indexes must fall back
// to the ordinary post scan so legacy libraries remain searchable.
export async function canMatchTags(
	ctx: QueryCtx,
	clerkUserId: string,
	tags: readonly string[]
): Promise<boolean> {
	if (
		!tags.length ||
		tags.length > MAX_TAG_EXISTENCE_LOOKUPS ||
		!(await isUserTagsReady(ctx, clerkUserId))
	)
		return true;
	for (const tag of tags) {
		const row = await ctx.db
			.query("userTags")
			.withIndex("by_user_tag", (q) =>
				q.eq("clerkUserId", clerkUserId).eq("tag", tag)
			)
			.unique();
		if (row && row.count > 0) return true;
	}
	return false;
}

async function applyTagDelta(
	ctx: MutationCtx,
	clerkUserId: string,
	added: readonly string[],
	removed: readonly string[]
) {
	for (const tag of added) {
		const existing = await ctx.db
			.query("userTags")
			.withIndex("by_user_tag", (q) =>
				q.eq("clerkUserId", clerkUserId).eq("tag", tag)
			)
			.unique();
		if (existing) {
			await ctx.db.patch(existing._id, { count: existing.count + 1 });
		} else {
			await ctx.db.insert("userTags", {
				clerkUserId,
				tag,
				count: 1,
			});
		}
	}

	for (const tag of removed) {
		const existing = await ctx.db
			.query("userTags")
			.withIndex("by_user_tag", (q) =>
				q.eq("clerkUserId", clerkUserId).eq("tag", tag)
			)
			.unique();
		if (!existing) continue;
		if (existing.count <= 1) {
			await ctx.db.delete(existing._id);
		} else {
			await ctx.db.patch(existing._id, { count: existing.count - 1 });
		}
	}
}

export async function syncUserTagsOnPostCreate(
	ctx: MutationCtx,
	clerkUserId: string,
	tags: readonly string[],
	newPostId: Id<"post">
) {
	const state = await findUserTagState(ctx, clerkUserId);
	if (!state) {
		// Auto-initialize users with no legacy posts; legacy users stay on fallback until backfilled.
		const existingPosts = await ctx.db
			.query("post")
			.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", clerkUserId))
			.take(2);
		if (existingPosts.some((post) => post._id !== newPostId)) {
			return;
		}
		await ctx.db.insert("userTagState", { clerkUserId, ready: true });
	} else if (!state.ready) {
		return;
	}

	const uniqueTags = normalizePostTags(tags);
	if (uniqueTags.length === 0) return;
	await applyTagDelta(ctx, clerkUserId, uniqueTags, []);
}

export async function syncUserTagsOnPostUpdate(
	ctx: MutationCtx,
	clerkUserId: string,
	previousTags: readonly string[] | undefined,
	nextTags: readonly string[]
) {
	const oldSet = new Set(previousTags ?? []);
	const newSet = new Set(nextTags);
	const added: string[] = [];
	const removed: string[] = [];

	for (const tag of newSet) {
		if (!oldSet.has(tag)) added.push(tag);
	}
	for (const tag of oldSet) {
		if (!newSet.has(tag)) removed.push(tag);
	}
	if (added.length === 0 && removed.length === 0) return;
	if (!(await isUserTagsReady(ctx, clerkUserId))) return;
	await applyTagDelta(ctx, clerkUserId, added, removed);
}

export async function syncUserTagsOnPostDelete(
	ctx: MutationCtx,
	clerkUserId: string,
	previousTags: readonly string[] | undefined
) {
	const removed = normalizePostTags(previousTags);
	if (removed.length === 0) return;
	if (!(await isUserTagsReady(ctx, clerkUserId))) return;
	await applyTagDelta(ctx, clerkUserId, [], removed);
}

// An atomic rebuild must fit in a single mutation. Leave larger libraries
// on the exact legacy path without writing partial counts.
const MAX_REBUILD_POSTS = 2_000;
const MAX_REBUILD_TAGS = 3_000;

export async function rebuildUserTagsForUser(
	ctx: MutationCtx,
	clerkUserId: string
): Promise<{ scanned: number; rebuilt: boolean }> {
	const posts = await ctx.db
		.query("post")
		.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", clerkUserId))
		.take(MAX_REBUILD_POSTS + 1);
	const skipped = { scanned: posts.length, rebuilt: false };
	if (posts.length > MAX_REBUILD_POSTS) return skipped;
	const computed = computeTagCountsFromPosts(posts);
	if (computed.size > MAX_REBUILD_TAGS) return skipped;
	const existingRows = await ctx.db
		.query("userTags")
		.withIndex("by_user_tag", (q) => q.eq("clerkUserId", clerkUserId))
		.take(MAX_REBUILD_TAGS + 1);
	if (existingRows.length > MAX_REBUILD_TAGS) return skipped;

	const seen = new Set<string>();
	for (const row of existingRows) {
		if (seen.has(row.tag)) {
			await ctx.db.delete(row._id);
			continue;
		}
		seen.add(row.tag);
		const nextCount = computed.get(row.tag);
		if (nextCount === undefined || nextCount <= 0) {
			await ctx.db.delete(row._id);
		} else if (row.count !== nextCount) {
			await ctx.db.patch(row._id, { count: nextCount });
		}
	}

	for (const [tag, count] of computed) {
		if (!seen.has(tag) && count > 0) {
			await ctx.db.insert("userTags", {
				clerkUserId,
				tag,
				count,
			});
		}
	}

	const state = await findUserTagState(ctx, clerkUserId);
	if (!state) {
		await ctx.db.insert("userTagState", { clerkUserId, ready: true });
	} else if (!state.ready) {
		await ctx.db.patch(state._id, { ready: true });
	}

	return { scanned: posts.length, rebuilt: true };
}

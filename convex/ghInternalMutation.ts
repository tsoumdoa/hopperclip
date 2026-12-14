import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { findUserTagState, rebuildUserTagsForUser } from "./userTags";

const CLEANUP_BATCH_SIZE = 100;
const CLEANUP_BATCH_DELAY_MS = 60_000;
const USER_TAGS_BACKFILL_MAX_INSPECTED_USERS = 100;

export const cleanupExpiredShares = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = new Date().toISOString();
		const expired = await ctx.db
			.query("shares")
			.withIndex("by_expiryDate", (q) => q.lt("expiryDate", now))
			.take(CLEANUP_BATCH_SIZE);
		for (const share of expired) {
			await ctx.db.delete(share._id);
		}
		if (expired.length === CLEANUP_BATCH_SIZE) {
			await ctx.scheduler.runAfter(
				CLEANUP_BATCH_DELAY_MS,
				internal.ghInternalMutation.cleanupExpiredShares,
				{}
			);
		}
		return { deleted: expired.length };
	},
});

// Backfill: pnpm exec convex run ghInternalMutation:backfillUserTags '{}'
// Repair a single user: pnpm exec convex run ghInternalMutation:backfillUserTags '{"clerkUserId":"...","force":true}'
export const backfillUserTags = internalMutation({
	args: {
		afterUserId: v.optional(v.string()),
		clerkUserId: v.optional(v.string()),
		force: v.optional(v.boolean()),
	},
	handler: async (ctx, args) => {
		if (args.clerkUserId !== undefined) {
			const state = await findUserTagState(ctx, args.clerkUserId);
			if (!args.force && state?.ready) {
				return {
					usersProcessed: 0,
					usersSkipped: 1,
					postsScanned: 0,
					done: true,
				};
			}
			const result = await rebuildUserTagsForUser(ctx, args.clerkUserId);
			return {
				usersProcessed: result.rebuilt ? 1 : 0,
				usersSkipped: result.rebuilt ? 0 : 1,
				postsScanned: result.scanned,
				done: true,
			};
		}

		let cursor = args.afterUserId;
		let inspectedUsers = 0;
		let usersProcessed = 0;
		let usersSkipped = 0;
		let postsScanned = 0;

		while (true) {
			const nextPost = await ctx.db
				.query("post")
				.withIndex("by_clerkUserId", (q) =>
					cursor === undefined
						? q.gte("clerkUserId", "")
						: q.gt("clerkUserId", cursor)
				)
				.first();
			if (!nextPost || nextPost.clerkUserId === undefined) {
				return { usersProcessed, usersSkipped, postsScanned, done: true };
			}
			if (
				inspectedUsers >= USER_TAGS_BACKFILL_MAX_INSPECTED_USERS ||
				postsScanned > 0
			) {
				await ctx.scheduler.runAfter(
					0,
					internal.ghInternalMutation.backfillUserTags,
					{
						afterUserId: cursor,
						...(args.force ? { force: true } : {}),
					}
				);
				return { usersProcessed, usersSkipped, postsScanned, done: false };
			}

			const userId = nextPost.clerkUserId;
			inspectedUsers++;
			const state = await findUserTagState(ctx, userId);
			if (!args.force && state?.ready) {
				usersSkipped++;
				cursor = userId;
				continue;
			}
			// At most one rebuild per transaction, including oversized skips.
			const result = await rebuildUserTagsForUser(ctx, userId);
			postsScanned += result.scanned;
			if (result.rebuilt) usersProcessed++;
			else usersSkipped++;
			cursor = userId;
		}
	},
});

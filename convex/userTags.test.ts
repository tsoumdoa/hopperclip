import { convexTest } from "convex-test";
import Fuse from "fuse.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readAllPosts } from "./ghCard";
import { deletePostAndReferences } from "./postLifecycle";
import schema from "./schema";
import { readUserTags, syncUserTagsOnPostUpdate } from "./userTags";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const NOW = Date.parse("2026-10-01T00:00:00Z");

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function seedUpload(
	t: ReturnType<typeof convexTest>,
	clerkUserId: string,
	key: string
) {
	await t.run(async (ctx) => {
		await ctx.db.insert("storageObjects", {
			clerkUserId,
			key,
			state: "uploaded",
			expiresAt: Date.now() + 60_000,
			attempts: 0,
		});
	});
}

type DbReadMetrics = {
	docsByTable: Record<string, number>;
	queriesByTable: Record<string, number>;
	writesByTable: Record<string, number>;
};

function instrumentQueryCtx<C extends QueryCtx | MutationCtx>(
	ctx: C
): { ctx: C; metrics: DbReadMetrics } {
	const metrics: DbReadMetrics = {
		docsByTable: {},
		queriesByTable: {},
		writesByTable: {},
	};
	const recordDocs = (table: string, count: number) => {
		metrics.docsByTable[table] = (metrics.docsByTable[table] ?? 0) + count;
	};
	const wrapQuery = (table: string, q: unknown): unknown =>
		new Proxy(q as object, {
			get(target, prop, receiver) {
				const value = Reflect.get(target, prop, receiver);
				if (typeof value !== "function") return value;
				if (prop === "collect") {
					return async (...args: unknown[]) => {
						const rows = (await value.apply(target, args)) as unknown[];
						recordDocs(table, rows.length);
						return rows;
					};
				}
				if (prop === "take") {
					return async (...args: unknown[]) => {
						const rows = (await value.apply(target, args)) as unknown[];
						recordDocs(table, rows.length);
						return rows;
					};
				}
				if (prop === "first" || prop === "unique") {
					return async (...args: unknown[]) => {
						const row = await value.apply(target, args);
						if (row !== null) recordDocs(table, 1);
						return row;
					};
				}
				return (...args: unknown[]) =>
					wrapQuery(table, value.apply(target, args));
			},
		});

	const db = new Proxy(ctx.db as object, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== "function") return value;
			if (prop === "query") {
				return (table: string) => {
					metrics.queriesByTable[table] =
						(metrics.queriesByTable[table] ?? 0) + 1;
					return wrapQuery(table, value.call(target, table));
				};
			}
			if (prop === "insert" || prop === "patch" || prop === "delete") {
				return async (...args: unknown[]) => {
					const table = typeof args[0] === "string" ? args[0] : "unknown";
					metrics.writesByTable[table] =
						(metrics.writesByTable[table] ?? 0) + 1;
					return await value.apply(target, args);
				};
			}
			return value.bind(target);
		},
	});

	return {
		ctx: { ...ctx, db } as C,
		metrics,
	};
}

async function seedLibrary(
	t: ReturnType<typeof convexTest>,
	clerkUserId: string,
	cardCount: number,
	distinctTagCount: number
) {
	const expectedCounts = new Map<string, number>();
	await t.run(async (ctx) => {
		for (let i = 0; i < cardCount; i++) {
			const tagA = `tag${String(i % distinctTagCount).padStart(2, "0")}`;
			const tagB = `tag${String((i * 7 + 3) % distinctTagCount).padStart(2, "0")}`;
			const tagC = `tag${String((i * 13 + 5) % distinctTagCount).padStart(2, "0")}`;
			const tags = [...new Set([tagA, tagB, tagC])];
			for (const tag of tags) {
				expectedCounts.set(tag, (expectedCounts.get(tag) ?? 0) + 1);
			}
			const createdMs = NOW - (cardCount - i) * 60_000;
			const updatedMs = createdMs + (i % 5) * 1_000;
			await ctx.db.insert("post", {
				name: `Snippet${String(i).padStart(4, "0")}`,
				description: `Parametric Grasshopper definition #${i} for geometry workflow testing`,
				tags,
				clerkUserId,
				bucketUrl: `key_${clerkUserId}_${i}`,
				dateCreated: new Date(createdMs).toISOString(),
				dateUpdated: new Date(updatedMs).toISOString(),
				usageCount: i % 17,
				lastUsedAt: updatedMs,
				heat: 10 + i / 1000,
				rankScore: 10 + i / 1000,
				rankDirty: i % 4 === 0 ? true : undefined,
				activeShareExpiresAt:
					i % 10 === 0 ? new Date(NOW + 86_400_000).toISOString() : undefined,
				storageMissingSince: i % 50 === 0 ? createdMs : undefined,
			});
		}
	});
	return [...expectedCounts.entries()]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

describe("userTags transactional maintenance and lifecycle", () => {
	test("skips overly broad tag sets without blocking the next library", async () => {
		vi.useFakeTimers();
		const t = convexTest(schema, modules);
		await t.run(async (ctx) => {
			for (let i = 0; i < 151; i++) {
				await ctx.db.insert("post", {
					clerkUserId: "alice",
					name: "Large library",
					bucketUrl: "key_" + i,
					dateCreated: new Date(NOW).toISOString(),
					dateUpdated: new Date(NOW).toISOString(),
					tags: Array.from({ length: 20 }, (_, j) => "tag" + (i * 20 + j)),
				});
			}
		});
		await seedLibrary(t, "bob", 1, 1);
		const first = await t.mutation(
			internal.ghInternalMutation.backfillUserTags,
			{}
		);
		expect(first).toMatchObject({ usersSkipped: 1, done: false });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const ready = await t.run((ctx) => ctx.db.query("userTagState").collect());
		expect(ready.map((row) => row.clerkUserId)).toEqual(["bob"]);
		expect(await t.run((ctx) => readUserTags(ctx, "alice"))).toHaveLength(3020);
	});
	test("requires auth for getUserTags and getAll", async () => {
		const t = convexTest(schema, modules);
		await expect(t.query(api.ghCard.getUserTags, {})).rejects.toThrow(
			"Not authenticated"
		);
		await expect(t.query(api.ghCard.getAll, {})).rejects.toThrow(
			"Not authenticated"
		);
	});

	test("auto-initializes new users and tracks add, update, delete, reconcile, unicode, and prototype-named tags", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		const t = convexTest(schema, modules);
		const alice = t.withIdentity({ id: "alice" });
		const bob = t.withIdentity({ id: "bob" });

		// Empty new user starts with [].
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([]);

		// First post with empty tags still initializes userTagState so empty users never rescan.
		await seedUpload(t, "alice", "file-empty");
		const emptyId = await alice.mutation(api.ghCard.addPost, {
			name: "UntaggedCard",
			description: "",
			tags: [],
			uid: "file-empty",
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([]);
		const state = await t.run((ctx) =>
			ctx.db
				.query("userTagState")
				.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", "alice"))
				.unique()
		);
		expect(state?.ready).toBe(true);

		// Add posts with duplicate input tags, prototype property names, and Unicode tags.
		await seedUpload(t, "alice", "file-1");
		const post1 = await alice.mutation(api.ghCard.addPost, {
			name: "CardOne",
			description: "First card",
			tags: ["mesh", "mesh", "constructor", "toString", "曲線"],
			uid: "file-1",
		});
		await seedUpload(t, "alice", "file-2");
		const post2 = await alice.mutation(api.ghCard.addPost, {
			name: "CardTwo",
			description: "Second card",
			tags: ["mesh", "Straße"],
			uid: "file-2",
		});
		// Bob's tags must stay completely isolated from Alice's.
		await seedUpload(t, "bob", "bob-file");
		await bob.mutation(api.ghCard.addPost, {
			name: "BobCard",
			description: "",
			tags: ["mesh", "bobOnly"],
			uid: "bob-file",
		});

		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "Straße", count: 1 },
			{ tag: "constructor", count: 1 },
			{ tag: "mesh", count: 2 },
			{ tag: "toString", count: 1 },
			{ tag: "曲線", count: 1 },
		]);
		expect(await bob.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "bobOnly", count: 1 },
			{ tag: "mesh", count: 1 },
		]);

		// Updating without changing tags leaves counts unchanged and performs 0 tag DB ops.
		await alice.mutation(api.ghCard.updatePost, {
			id: post1,
			name: "CardOneRenamed",
			tags: ["mesh", "constructor", "toString", "曲線"],
		});
		const noOpMetrics = await t.run(async (ctx) => {
			const { ctx: wrapped, metrics } = instrumentQueryCtx(ctx);
			await syncUserTagsOnPostUpdate(
				wrapped,
				"alice",
				["mesh", "constructor"],
				["constructor", "mesh"]
			);
			return metrics;
		});
		expect(noOpMetrics.queriesByTable).toEqual({});
		expect(noOpMetrics.writesByTable).toEqual({});

		// Updating tags adds/removes exact diffs and deletes rows at count 0.
		await alice.mutation(api.ghCard.updatePost, {
			id: post1,
			tags: ["mesh", "surface"],
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "Straße", count: 1 },
			{ tag: "mesh", count: 2 },
			{ tag: "surface", count: 1 },
		]);

		// Non-tag mutations (usage, shares, ranking settle) leave materialized tags intact.
		const share = await alice.mutation(api.ghCard.createShare, {
			postId: post1,
		});
		await alice.mutation(api.ghCard.recordUsage, { postId: post1 });
		await alice.mutation(api.ghCard.revokeShare, {
			shareToken: share.shareToken,
		});
		await t.mutation(internal.rankingBackfill.settleRankScores, {});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "Straße", count: 1 },
			{ tag: "mesh", count: 2 },
			{ tag: "surface", count: 1 },
		]);

		// Deleting untagged card leaves tags intact; deleting post1 decrements mesh & removes surface.
		await alice.mutation(api.ghCard.deletePost, { id: emptyId });
		await alice.mutation(api.ghCard.deletePost, { id: post1 });
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "Straße", count: 1 },
			{ tag: "mesh", count: 1 },
		]);

		// Storage reconciliation deletion (via deletePostAndReferences) also decrements & cleans up tags.
		await t.run(async (ctx) => {
			const post = await ctx.db.get(post2);
			if (!post) throw new Error("Expected post2");
			await deletePostAndReferences(ctx, post);
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([]);
		const remainingRows = await t.run((ctx) =>
			ctx.db
				.query("userTags")
				.withIndex("by_user_tag", (q) => q.eq("clerkUserId", "alice"))
				.collect()
		);
		expect(remainingRows).toEqual([]);
		// Bob's tags remain untouched.
		expect(await bob.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "bobOnly", count: 1 },
			{ tag: "mesh", count: 1 },
		]);
	});

	test("keeps legacy users exact before backfill, backfills in batches, and supports idempotent/force repair", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		const t = convexTest(schema, modules);

		// Seed legacy posts directly (no userTagState yet), including duplicate tags on one legacy post.
		const legacyPostId = await t.run(async (ctx) => {
			const id = await ctx.db.insert("post", {
				name: "LegacyOne",
				description: "Existing card",
				tags: ["alpha", "alpha", "beta"],
				clerkUserId: "alice",
				bucketUrl: "legacy-1",
				dateCreated: new Date(NOW).toISOString(),
				dateUpdated: new Date(NOW).toISOString(),
			});
			await ctx.db.insert("post", {
				name: "LegacyTwo",
				description: "",
				tags: ["beta"],
				clerkUserId: "alice",
				bucketUrl: "legacy-2",
				dateCreated: new Date(NOW).toISOString(),
				dateUpdated: new Date(NOW).toISOString(),
			});
			// Also seed posts with undefined clerkUserId to ensure backfill skips them cleanly.
			await ctx.db.insert("post", {
				name: "OrphanPost",
				description: "",
				tags: ["orphan"],
				bucketUrl: "orphan-key",
				dateCreated: new Date(NOW).toISOString(),
				dateUpdated: new Date(NOW).toISOString(),
			});
			return id;
		});

		const alice = t.withIdentity({ id: "alice" });
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 2 },
		]);

		// Pre-backfill addPost/updatePost/deletePost must NOT prematurely flip ready=true or drop legacy counts.
		await seedUpload(t, "alice", "new-during-rollout");
		const newId = await alice.mutation(api.ghCard.addPost, {
			name: "RolloutCard",
			description: "",
			tags: ["gamma"],
			uid: "new-during-rollout",
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 2 },
			{ tag: "gamma", count: 1 },
		]);
		const preBackfillState = await t.run((ctx) =>
			ctx.db
				.query("userTagState")
				.withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", "alice"))
				.unique()
		);
		expect(preBackfillState).toBeNull();

		await alice.mutation(api.ghCard.updatePost, {
			id: legacyPostId,
			tags: ["alpha"],
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 1 },
			{ tag: "gamma", count: 1 },
		]);

		// Seed >500 legacy posts for a second user so backfill exercises multi-batch scheduling.
		const expectedBob = await seedLibrary(t, "bob", 520, 10);
		await seedLibrary(t, "carol", 15, 5);

		const firstBatch = await t.mutation(
			internal.ghInternalMutation.backfillUserTags,
			{}
		);
		expect(firstBatch.done).toBe(false);
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 1 },
			{ tag: "gamma", count: 1 },
		]);
		expect(
			await t.withIdentity({ id: "bob" }).query(api.ghCard.getUserTags, {})
		).toEqual(expectedBob);

		// Re-running backfill is a fast idempotent skip.
		const rerun = await t.mutation(
			internal.ghInternalMutation.backfillUserTags,
			{}
		);
		expect(rerun).toEqual({
			usersProcessed: 0,
			usersSkipped: 3,
			postsScanned: 0,
			done: true,
		});

		// Post-backfill mutations maintain materialized tags transactionally.
		await alice.mutation(api.ghCard.deletePost, { id: newId });
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 1 },
		]);

		// Simulate out-of-band drift and verify force repair restores exact counts.
		await t.run(async (ctx) => {
			const alphaRow = await ctx.db
				.query("userTags")
				.withIndex("by_user_tag", (q) =>
					q.eq("clerkUserId", "alice").eq("tag", "alpha")
				)
				.unique();
			if (alphaRow) await ctx.db.patch(alphaRow._id, { count: 99 });
			await ctx.db.insert("userTags", {
				clerkUserId: "alice",
				tag: "ghost",
				count: 4,
			});
		});
		const repair = await t.mutation(
			internal.ghInternalMutation.backfillUserTags,
			{ clerkUserId: "alice", force: true }
		);
		expect(repair).toEqual({
			usersProcessed: 1,
			usersSkipped: 0,
			postsScanned: 2,
			done: true,
		});
		expect(await alice.query(api.ghCard.getUserTags, {})).toEqual([
			{ tag: "alpha", count: 1 },
			{ tag: "beta", count: 1 },
		]);
	});
});

describe("100-card and 1000-card performance audit for getUserTags and getAll", () => {
	for (const { cardCount, distinctTags } of [
		{ cardCount: 100, distinctTags: 20 },
		{ cardCount: 1000, distinctTags: 25 },
	]) {
		test(`measures reads, bytes, and Fuse search correctness at ${cardCount} cards`, async () => {
			vi.useFakeTimers();
			vi.setSystemTime(NOW);
			const t = convexTest(schema, modules);
			const expectedTags = await seedLibrary(
				t,
				"alice",
				cardCount,
				distinctTags
			);
			// Add another user's posts to confirm strict per-user index scoping.
			await seedLibrary(t, "bob", 25, 5);
			const alice = t.withIdentity({ id: "alice" });

			// 1. Pre-backfill legacy fallback scans all N posts and returns exact tag counts.
			const legacyMeasurement = await t.run(async (ctx) => {
				const { ctx: wrapped, metrics } = instrumentQueryCtx(ctx);
				const tags = await readUserTags(wrapped, "alice");
				return { tags, metrics };
			});
			expect(legacyMeasurement.tags).toEqual(expectedTags);
			expect(legacyMeasurement.metrics.docsByTable.post).toBe(cardCount);
			expect(legacyMeasurement.metrics.docsByTable.userTags ?? 0).toBe(0);

			// 2. Backfill Alice's tag counts.
			await t.mutation(internal.ghInternalMutation.backfillUserTags, {
				clerkUserId: "alice",
			});

			// 3. Post-backfill getUserTags reads 0 post docs and only 1 state + T tag docs.
			const materializedMeasurement = await t.run(async (ctx) => {
				const { ctx: wrapped, metrics } = instrumentQueryCtx(ctx);
				const tags = await readUserTags(wrapped, "alice");
				return { tags, metrics };
			});
			expect(materializedMeasurement.tags).toEqual(expectedTags);
			expect(materializedMeasurement.metrics.docsByTable.post ?? 0).toBe(0);
			expect(materializedMeasurement.metrics.docsByTable.userTagState).toBe(1);
			expect(materializedMeasurement.metrics.docsByTable.userTags).toBe(
				distinctTags
			);
			// Public query returns the exact same result.
			expect(await alice.query(api.ghCard.getUserTags, {})).toEqual(
				expectedTags
			);

			// 4. getAll with non-existent tag short-circuits with 0 post reads.
			const missMeasurement = await t.run(async (ctx) => {
				const { ctx: wrapped, metrics } = instrumentQueryCtx(ctx);
				const posts = await readAllPosts(wrapped, "alice", {
					tags: ["nonexistentTag"],
					sortOrder: "recommended",
				});
				return { posts, metrics };
			});
			expect(missMeasurement.posts).toEqual([]);
			expect(missMeasurement.metrics.docsByTable.post ?? 0).toBe(0);
			expect(missMeasurement.metrics.docsByTable.userTagState).toBe(1);
			expect(
				await alice.query(api.ghCard.getAll, { tags: ["nonexistentTag"] })
			).toEqual([]);

			// 5. getAll unfiltered preserves order, Fuse search contract, and trims internal wire bytes.
			const rawPosts: Doc<"post">[] = await t.run((ctx) =>
				ctx.db
					.query("post")
					.withIndex("by_user_rankScore", (q) => q.eq("clerkUserId", "alice"))
					.order("desc")
					.collect()
			);
			const projectedPosts = await alice.query(api.ghCard.getAll, {
				sortOrder: "recommended",
			});
			expect(projectedPosts).toHaveLength(cardCount);
			expect(projectedPosts.map((p) => p._id)).toEqual(
				rawPosts.map((p) => p._id)
			);

			// Verify every client-required field is intact and backend-only fields are stripped.
			const sample = projectedPosts[0];
			expect(sample).toMatchObject({
				_id: rawPosts[0]._id,
				_creationTime: rawPosts[0]._creationTime,
				name: rawPosts[0].name,
				description: rawPosts[0].description,
				tags: rawPosts[0].tags,
				bucketUrl: rawPosts[0].bucketUrl,
				dateCreated: rawPosts[0].dateCreated,
				dateUpdated: rawPosts[0].dateUpdated,
				usageCount: rawPosts[0].usageCount,
			});
			for (const forbidden of [
				"clerkUserId",
				"heat",
				"rankScore",
				"rankDirty",
				"lastUsedAt",
				"storageMissingSince",
			] as const) {
				expect(forbidden in sample).toBe(false);
			}

			// Verify wire byte savings on full-library payload.
			const rawBytes = Buffer.byteLength(JSON.stringify(rawPosts), "utf8");
			const projectedBytes = Buffer.byteLength(
				JSON.stringify(projectedPosts),
				"utf8"
			);
			const reductionRatio = (rawBytes - projectedBytes) / rawBytes;
			expect(projectedBytes).toBeLessThan(rawBytes);
			expect(reductionRatio).toBeGreaterThan(0.2);

			// Verify client Fuse.js search works identically on projected getAll results.
			const fuse = new Fuse(projectedPosts, {
				keys: ["name", "description", "tags"],
				shouldSort: false,
				threshold: 0.3,
				ignoreLocation: true,
			});
			const targetName = `Snippet${String(cardCount - 1).padStart(4, "0")}`;
			const matches = fuse.search(targetName).map(({ item }) => item.name);
			expect(matches).toContain(targetName);

			// 6. getAll with mixed existing + non-existent tags returns exact filtered subset in order.
			const filtered = await alice.query(api.ghCard.getAll, {
				tags: ["tag00", "nonexistentTag"],
				sortOrder: "ascAZ",
			});
			const expectedFilteredIds = rawPosts
				.filter((p) => p.tags?.includes("tag00"))
				.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
				.map((p) => p._id);
			expect(filtered.map((p) => p._id)).toEqual(expectedFilteredIds);
			expect(filtered.length).toBeGreaterThan(0);
		});
	}
});

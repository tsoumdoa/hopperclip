import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { previewDataValidator } from "./previewData";

export default defineSchema({
	post: defineTable({
		name: v.string(),
		description: v.optional(v.string()),
		dateCreated: v.string(),
		dateUpdated: v.string(),
		bucketUrl: v.string(),
		storageMissingSince: v.optional(v.number()),
		clerkUserId: v.optional(v.string()),
		tags: v.optional(v.array(v.string())),
		usageCount: v.optional(v.number()),
		lastUsedAt: v.optional(v.number()),
		heat: v.optional(v.number()),
		rankScore: v.optional(v.number()),
		rankDirty: v.optional(v.boolean()),
		activeShareExpiresAt: v.optional(v.string()),
	})
		.index("by_clerkUserId", ["clerkUserId"])
		.index("by_user_storageKey", ["clerkUserId", "bucketUrl"])
		.index("by_user_dateUpdated", ["clerkUserId", "dateUpdated"])
		.index("by_user_dateCreated", ["clerkUserId", "dateCreated"])
		.index("by_user_rankScore", ["clerkUserId", "rankScore"])
		.index("by_user_usageCount", ["clerkUserId", "usageCount"])
		.index("by_rankScore", ["rankScore"])
		.index("by_rankDirty", ["rankDirty"])
		.index("by_user_name", ["clerkUserId", "name"]),

	postPreviews: defineTable({
		clerkUserId: v.string(),
		storageKey: v.string(),
		version: v.number(),
		data: previewDataValidator,
	}).index("by_user_key", ["clerkUserId", "storageKey"]),

	previewBackfillClaims: defineTable({
		clerkUserId: v.string(),
		storageKey: v.string(),
		version: v.number(),
	}).index("by_user_key_version", ["clerkUserId", "storageKey", "version"]),

	shares: defineTable({
		postId: v.id("post"),
		shareToken: v.string(),
		expiryDate: v.string(),
		createdAt: v.string(),
		clerkUserId: v.string(),
	})
		.index("by_shareToken", ["shareToken"])
		.index("by_postId", ["postId"])
		.index("by_expiryDate", ["expiryDate"]),

	// This is both the upload ledger and the durable deletion outbox. Deleted
	// rows remain as tombstones: a key must never be attached or uploaded again.
	storageObjects: defineTable({
		clerkUserId: v.string(),
		key: v.string(),
		state: v.union(
			v.literal("reserved"),
			v.literal("uploaded"),
			v.literal("attached"),
			v.literal("deleting"),
			v.literal("deleted")
		),
		expiresAt: v.optional(v.number()),
		nextAttemptAt: v.optional(v.number()),
		attempts: v.number(),
		deletedAt: v.optional(v.number()),
		lastFailureAt: v.optional(v.number()),
	})
		.index("by_user_key", ["clerkUserId", "key"])
		.index("by_state_expiry", ["state", "expiresAt"])
		.index("by_state_nextAttempt", ["state", "nextAttemptAt"]),

	shareAccessLimits: defineTable({
		key: v.string(),
		tokens: v.number(),
		updatedAt: v.number(),
		expiresAt: v.number(),
	})
		.index("by_key", ["key"])
		.index("by_expiresAt", ["expiresAt"]),

	userTags: defineTable({
		clerkUserId: v.string(),
		tag: v.string(),
		count: v.number(),
	}).index("by_user_tag", ["clerkUserId", "tag"]),

	userTagState: defineTable({
		clerkUserId: v.string(),
		ready: v.boolean(),
	}).index("by_clerkUserId", ["clerkUserId"]),
});

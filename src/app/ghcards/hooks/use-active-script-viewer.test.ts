import { expect, test, vi } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import {
	activeScriptViewerKey,
	restoreViewerFocus,
} from "./use-active-script-viewer";

test("activeScriptViewerKey keys the viewer by both postId and bucketKey version", () => {
	const postA = "post-a" as Id<"post">;
	const postB = "post-b" as Id<"post">;

	const keyA1 = activeScriptViewerKey({ postId: postA, bucketKey: "v1" });
	const keyA2 = activeScriptViewerKey({ postId: postA, bucketKey: "v2" });
	const keyB1 = activeScriptViewerKey({ postId: postB, bucketKey: "v1" });

	expect(keyA1).toBe("post-a:v1");
	expect(keyA2).not.toBe(keyA1);
	expect(keyB1).not.toBe(keyA1);
});

test("restoreViewerFocus focuses the original trigger element when still connected", () => {
	const focus = vi.fn();
	const trigger = { isConnected: true, focus } as unknown as HTMLElement;

	expect(restoreViewerFocus(trigger, "post-a", undefined)).toBe(true);
	expect(focus).toHaveBeenCalledOnce();
});

test("restoreViewerFocus falls back to the card element by data-card-id when detached", () => {
	const detachedFocus = vi.fn();
	const detached = {
		isConnected: false,
		focus: detachedFocus,
	} as unknown as HTMLElement;

	const fallbackFocus = vi.fn();
	const otherCard = {
		getAttribute: (name: string) => (name === "data-card-id" ? "post-b" : null),
		focus: vi.fn(),
	} as unknown as HTMLElement;
	const matchingCard = {
		getAttribute: (name: string) => (name === "data-card-id" ? "post-a" : null),
		focus: fallbackFocus,
	} as unknown as HTMLElement;

	const fakeDoc = {
		querySelectorAll: vi.fn(() => [otherCard, matchingCard]),
	} as unknown as Pick<Document, "querySelectorAll">;

	expect(restoreViewerFocus(detached, "post-a", fakeDoc)).toBe(true);
	expect(detachedFocus).not.toHaveBeenCalled();
	expect(fallbackFocus).toHaveBeenCalledOnce();
});

test("restoreViewerFocus returns false cleanly when no target can be restored", () => {
	const fakeDoc = {
		querySelectorAll: vi.fn(() => []),
	} as unknown as Pick<Document, "querySelectorAll">;

	expect(restoreViewerFocus(null, "missing-post", fakeDoc)).toBe(false);
});

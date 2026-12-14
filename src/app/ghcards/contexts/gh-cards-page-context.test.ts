import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import {
	createCardArrivalStore,
	GhCardsPageProvider,
	useCardPreview,
	useHasCardArrival,
	useOptionalCardPreview,
	useSearchOpen,
} from "./gh-cards-page-context";

afterEach(() => vi.unstubAllGlobals());

test("card arrival store only notifies listeners for the affected card", () => {
	const store = createCardArrivalStore();
	const cardAListener = vi.fn();
	const cardBListener = vi.fn();

	const unsubA = store.subscribe("card-a", cardAListener);
	const unsubB = store.subscribe("card-b", cardBListener);

	expect(store.has("card-a")).toBe(false);
	expect(store.has("card-b")).toBe(false);

	expect(store.markArrived("card-a")).toBe(true);
	expect(store.has("card-a")).toBe(true);
	expect(store.has("card-b")).toBe(false);
	expect(cardAListener).toHaveBeenCalledTimes(1);
	expect(cardBListener).not.toHaveBeenCalled();

	// Duplicate mark is a no-op.
	expect(store.markArrived("card-a")).toBe(false);
	expect(cardAListener).toHaveBeenCalledTimes(1);

	expect(store.consume("card-a")).toBe(true);
	expect(store.has("card-a")).toBe(false);
	expect(cardAListener).toHaveBeenCalledTimes(2);
	expect(cardBListener).not.toHaveBeenCalled();

	// Consuming an absent card does not notify.
	expect(store.consume("card-a")).toBe(false);
	expect(cardAListener).toHaveBeenCalledTimes(2);

	unsubA();
	expect(store.markArrived("card-a")).toBe(true);
	expect(cardAListener).toHaveBeenCalledTimes(2);

	store.markArrived("card-b");
	expect(cardBListener).toHaveBeenCalledTimes(1);

	store.clear();
	expect(store.has("card-a")).toBe(false);
	expect(store.has("card-b")).toBe(false);
	expect(cardBListener).toHaveBeenCalledTimes(2);

	unsubB();
});

test("isolated context hooks expose initial values inside GhCardsPageProvider", () => {
	vi.stubGlobal("localStorage", {
		getItem: vi.fn().mockReturnValue("recipe"),
	});

	function Probe() {
		const preview = useCardPreview();
		const searchOpen = useSearchOpen();
		const arriving = useHasCardArrival("card-1");
		return createElement(
			"span",
			null,
			`${preview}:${String(searchOpen)}:${String(arriving)}`
		);
	}

	const html = renderToStaticMarkup(
		createElement(GhCardsPageProvider, null, createElement(Probe))
	);
	expect(html).toBe("<span>recipe:false:false</span>");
});

test("useOptionalCardPreview returns undefined outside provider while strict hooks throw", () => {
	function OptionalProbe() {
		return createElement("span", null, useOptionalCardPreview() ?? "none");
	}
	expect(renderToStaticMarkup(createElement(OptionalProbe))).toBe(
		"<span>none</span>"
	);

	function StrictPreviewProbe() {
		return createElement("span", null, useCardPreview());
	}
	expect(() => renderToStaticMarkup(createElement(StrictPreviewProbe))).toThrow(
		"useCardPreview must be used within GhCardsPageProvider"
	);

	function StrictSearchProbe() {
		return createElement("span", null, String(useSearchOpen()));
	}
	expect(() => renderToStaticMarkup(createElement(StrictSearchProbe))).toThrow(
		"useSearchOpen must be used within GhCardsPageProvider"
	);
});

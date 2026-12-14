import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { GhCardsPageProvider } from "../contexts/gh-cards-page-context";
import { GhCardGridSkeleton, GhCardSkeleton } from "./gh-card-skeleton";

afterEach(() => vi.unstubAllGlobals());

test("GhCardSkeleton reserves the matching preview band for each preference", () => {
	const thumbnailHtml = renderToStaticMarkup(
		createElement(GhCardSkeleton, { preview: "thumbnail" })
	);
	expect(thumbnailHtml).toContain('data-preview-band="thumbnail"');
	expect(thumbnailHtml).toContain("h-28");

	const recipeHtml = renderToStaticMarkup(
		createElement(GhCardSkeleton, { preview: "recipe" })
	);
	expect(recipeHtml).toContain('data-preview-band="recipe"');
	expect(recipeHtml).toContain("h-14");

	const offHtml = renderToStaticMarkup(
		createElement(GhCardSkeleton, { preview: "off" })
	);
	expect(offHtml).not.toContain("data-preview-band");
});

test("GhCardGridSkeleton reads preview preference from GhCardsPageProvider", () => {
	vi.stubGlobal("localStorage", {
		getItem: vi.fn().mockReturnValue("recipe"),
	});
	const html = renderToStaticMarkup(
		createElement(
			GhCardsPageProvider,
			null,
			createElement(GhCardGridSkeleton, { count: 3 })
		)
	);
	expect(html.match(/data-preview-band="recipe"/g)).toHaveLength(3);
	expect(html).not.toContain('data-preview-band="thumbnail"');
});

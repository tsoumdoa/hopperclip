import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const addGhDialogLoaded = vi.fn();

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
}));
vi.mock("./add-gh-dialog", () => {
	addGhDialogLoaded();
	return { AddGhDialog: () => null };
});

import { GhCardsPageProvider } from "@/app/ghcards/contexts/gh-cards-page-context";
import AddGHCard from "./add-gh-card";

describe("AddGHCard", () => {
	test("renders the New card button without eagerly loading AddGhDialog while closed", () => {
		const html = renderToStaticMarkup(
			createElement(GhCardsPageProvider, null, createElement(AddGHCard))
		);

		expect(html).toContain("New card");
		expect(addGhDialogLoaded).not.toHaveBeenCalled();
	});
});

import { SignIn } from "@clerk/tanstack-react-start";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import {
	isLibraryPathname,
	markLibraryAuthEnd,
	markLibraryAuthStart,
} from "@/app/lib/startup-timing";
import { fetchClerkAuth } from "./__root";

export const Route = createFileRoute("/_authed")({
	ssr: false,
	beforeLoad: async ({ cause, location, preload }) => {
		const trackLibraryTiming =
			!preload && cause === "enter" && isLibraryPathname(location.pathname);
		if (trackLibraryTiming) {
			markLibraryAuthStart();
		}

		const { userId } = await fetchClerkAuth();
		if (trackLibraryTiming) {
			markLibraryAuthEnd("server");
		}

		if (!userId) {
			throw new Error("Not authenticated");
		}
		return { userId };
	},
	errorComponent: ({ error }) => {
		if (error instanceof Error && error.message === "Not authenticated") {
			return (
				<div className="flex min-h-screen items-center justify-center bg-black p-12">
					<SignIn routing="hash" forceRedirectUrl="/ghcards" />
				</div>
			);
		}

		throw error;
	},
	component: () => <Outlet />,
});

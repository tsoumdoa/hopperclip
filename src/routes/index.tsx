import { SignUpButton, useAuth } from "@clerk/tanstack-react-start";
import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { useEffect } from "react";
import { MotionConfig, motion, useScroll, useTransform } from "motion/react";
import { AuthLoadingScreen } from "@/app/components/auth-loading-screen";
import { PageShell } from "@/app/components/page-shell";
import {
	ClipCardDemo,
	ClipLibraryGrid,
} from "@/app/components/landing/clip-library-demo";
import { InspectDiffVisual } from "@/app/components/landing/inspect-diff-visual";
import { Reveal } from "@/app/components/landing/reveal";
import { fetchClerkAuth } from "./__root";

const TITLE = "Hopper Clip — Grasshopper snippets, ready";
const DESCRIPTION =
	"A personal clip library for Grasshopper definitions. See each graph at a glance, copy it back in one click, share a link, and inspect it in the browser.";

export const Route = createFileRoute("/")({
	head: () => ({
		meta: [
			{ title: TITLE },
			{ property: "og:title", content: TITLE },
			{ property: "og:description", content: DESCRIPTION },
			{ property: "og:type", content: "website" },
			{ name: "twitter:card", content: "summary" },
		],
	}),
	beforeLoad: async () => {
		// The hydrated landing page already redirects via useAuth. Leave the
		// protected route responsible for verifying entry on client navigation.
		if (typeof window !== "undefined") return;
		const { userId } = await fetchClerkAuth();
		if (userId) {
			throw redirect({ to: "/ghcards" });
		}
	},
	pendingComponent: AuthLoadingScreen,
	component: Home,
});

function Home() {
	const { isLoaded, isSignedIn } = useAuth();
	const navigate = useNavigate();

	useEffect(() => {
		if (isLoaded && isSignedIn) {
			navigate({ to: "/ghcards" });
		}
	}, [isLoaded, isSignedIn, navigate]);

	if (!isLoaded) {
		return <AuthLoadingScreen />;
	}

	return (
		<PageShell>
			{isSignedIn ? <SignedInLandingContent /> : <LandingPageContent />}
		</PageShell>
	);
}

function SignedInLandingContent() {
	return (
		<div className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center py-12 md:py-20">
			<div className="flex flex-col items-center gap-6 text-center">
				<h1 className="text-3xl font-bold md:text-5xl">
					Welcome back to Hopper Clip
				</h1>
				<p className="text-lg text-neutral-400 md:text-xl">
					Head to your cards to manage and share your Grasshopper definitions.
				</p>
				<Link
					to="/ghcards"
					className="flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-semibold text-black transition-all hover:bg-neutral-200 md:text-base"
				>
					Go to My Cards
					<ArrowRight className="h-4 w-4" />
				</Link>
			</div>
		</div>
	);
}

function LandingPageContent() {
	return (
		<MotionConfig reducedMotion="user">
			<div className="mx-auto flex w-full max-w-6xl flex-1 flex-col min-[2200px]:max-w-[140rem] 2xl:max-w-[100rem]">
				<Hero />
				<PersonalBeat />
				<ShareBeat />
				<InspectBeat />
				<Closing />
			</div>
			<BottomFade />
		</MotionConfig>
	);
}

function Hero() {
	return (
		<section className="grid w-full grid-cols-1 items-end gap-8 pt-8 pb-12 md:pt-12 md:pb-16 lg:grid-cols-2 lg:gap-12 xl:gap-14 2xl:pt-16 2xl:pb-20">
			<div className="flex flex-col gap-4">
				<Reveal>
					<h1 className="max-w-2xl text-4xl leading-[1.05] font-semibold tracking-tight md:text-6xl 2xl:text-7xl">
						Your Grasshopper snippets,{" "}
						<span className="text-green-300">ready</span> when you need them.
					</h1>
				</Reveal>
				<Reveal delay={0.05}>
					<p className="max-w-lg text-base text-neutral-400 md:text-lg">
						Keep the definitions you paste over and over. Spot the right one at
						a glance — then copy, share, or inspect without hunting folders.
					</p>
				</Reveal>
				<Reveal delay={0.1}>
					<div className="flex flex-wrap items-center gap-3 pt-1">
						<SignUpButton mode="modal">
							<button
								type="button"
								className="inline-flex items-center gap-2 rounded-full bg-green-300 px-6 py-3 text-sm font-semibold text-neutral-800 transition-all hover:bg-green-200 2xl:px-7 2xl:py-3.5 2xl:text-base"
							>
								Get started
								<ArrowRight className="h-4 w-4" />
							</button>
						</SignUpButton>
						<Link
							to="/duckerweb"
							className="inline-flex items-center gap-2 rounded-full border border-white/15 px-6 py-3 text-sm font-semibold text-neutral-200 transition-colors hover:border-white/30 hover:bg-white/5 2xl:px-7 2xl:py-3.5 2xl:text-base"
						>
							Try the viewer
						</Link>
					</div>
					<p className="pt-3 text-xs text-neutral-500">
						Viewer works without an account. Open source on GitHub.
					</p>
				</Reveal>
			</div>

			<Reveal delay={0.12}>
				<div className="rounded-2xl border border-neutral-800 bg-neutral-950/80 p-5 2xl:p-7">
					<p className="mb-4 font-mono text-[10px] tracking-[0.18em] text-green-300/70 uppercase">
						your library
					</p>
					<ClipLibraryGrid />
				</div>
			</Reveal>
		</section>
	);
}

function PersonalBeat() {
	return (
		<section className="border-t border-neutral-900 py-12 md:py-16">
			<div className="grid grid-cols-1 items-center gap-8 md:grid-cols-2 md:gap-10">
				<Reveal>
					<div className="max-w-md">
						<p className="font-mono text-xs tracking-[0.2em] text-green-300/80 uppercase">
							For you first
						</p>
						<h2 className="mt-3 text-2xl font-semibold tracking-tight md:text-3xl 2xl:text-4xl">
							A personal clip library for the scripts you reuse.
						</h2>
						<p className="mt-3 text-sm leading-relaxed text-neutral-400 md:text-base">
							Paste or drop a definition and its card shows the shape of the
							graph — inputs, scripts, plugins. One click copies it back into
							Grasshopper, and the clips you reach for most rise to the top.
						</p>
					</div>
				</Reveal>
				<Reveal delay={0.08}>
					<div className="rounded-2xl border border-neutral-800 bg-neutral-950/80 p-5 md:p-6">
						<p className="mb-4 font-mono text-[10px] tracking-[0.18em] text-green-300/70 uppercase">
							try copy
						</p>
						<ClipCardDemo mode="copy" clipId="voronoi" />
					</div>
				</Reveal>
			</div>
		</section>
	);
}

function ShareBeat() {
	return (
		<section className="border-t border-neutral-900 py-12 md:py-16">
			<div className="grid grid-cols-1 items-center gap-8 md:grid-cols-2 md:gap-10">
				<Reveal className="order-2 md:order-1">
					<div className="rounded-2xl border border-neutral-800 bg-neutral-950/80 p-5 pb-14 md:p-6 md:pb-14">
						<p className="mb-4 font-mono text-[10px] tracking-[0.18em] text-green-300/70 uppercase">
							try share
						</p>
						<ClipCardDemo mode="share" clipId="solar" />
					</div>
				</Reveal>
				<Reveal delay={0.08} className="order-1 md:order-2">
					<div className="max-w-md md:ml-auto">
						<p className="font-mono text-xs tracking-[0.2em] text-green-300/80 uppercase">
							Then the team
						</p>
						<h2 className="mt-3 text-2xl font-semibold tracking-tight md:text-3xl 2xl:text-4xl">
							Share a link. Skip the file ritual.
						</h2>
						<p className="mt-3 text-sm leading-relaxed text-neutral-400 md:text-base">
							No export, attach, download, open. Hit share, send the URL — your
							teammate opens it in a browser.
						</p>
					</div>
				</Reveal>
			</div>
		</section>
	);
}

function InspectBeat() {
	return (
		<section className="border-t border-neutral-900 py-12 md:py-16">
			<div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-2 lg:gap-10">
				<Reveal>
					<div className="max-w-md">
						<p className="font-mono text-xs tracking-[0.2em] text-green-300/80 uppercase">
							See without Rhino
						</p>
						<h2 className="mt-3 text-2xl font-semibold tracking-tight md:text-3xl 2xl:text-4xl">
							Inspect the graph. Diff what changed.
						</h2>
						<p className="mt-3 text-sm leading-relaxed text-neutral-400 md:text-base">
							<span className="font-medium text-neutral-200">DuckerWeb</span>{" "}
							reads the graph in your browser — pan, zoom, or diff two versions.
							Built into Hopper Clip; free on its own.
						</p>
						<Link
							to="/duckerweb"
							className="mt-4 inline-flex items-center gap-1.5 text-sm text-green-300 underline-offset-4 hover:text-green-200 hover:underline"
						>
							Open DuckerWeb
							<ArrowRight className="h-3.5 w-3.5" />
						</Link>
					</div>
				</Reveal>
				<Reveal delay={0.08}>
					<InspectDiffVisual />
				</Reveal>
			</div>
		</section>
	);
}

function Closing() {
	return (
		<section className="border-t border-neutral-900 py-12 md:py-16">
			<Reveal>
				<div className="mx-auto max-w-2xl text-center">
					<h2 className="text-2xl font-semibold tracking-tight md:text-4xl">
						Keep. Share. <span className="text-green-300">See.</span>
					</h2>
					<p className="mt-3 text-base text-neutral-400 md:text-lg">
						Your snippets stay organized. Your team gets a link. Anyone can read
						the script without opening Grasshopper.
					</p>
					<div className="mt-6 flex flex-col items-center gap-3">
						<SignUpButton mode="modal">
							<button
								type="button"
								className="inline-flex items-center gap-2 rounded-full bg-green-300 px-7 py-3.5 text-sm font-semibold text-neutral-800 transition-all hover:bg-green-200 md:text-base"
							>
								Get started
								<ArrowRight className="h-4 w-4" />
							</button>
						</SignUpButton>
						<p className="text-sm text-neutral-500">
							Just need a quick look?{" "}
							<Link
								to="/duckerweb"
								className="text-green-300 underline-offset-4 hover:text-green-200 hover:underline"
							>
								Open DuckerWeb
							</Link>
							<span className="text-neutral-600">
								{" "}
								— free viewer, no account.
							</span>
						</p>
					</div>
				</div>
			</Reveal>
		</section>
	);
}

function BottomFade() {
	const { scrollYProgress } = useScroll();
	const opacity = useTransform(scrollYProgress, [0, 0.75, 0.95], [1, 1, 0]);
	return (
		<motion.div
			style={{ opacity }}
			aria-hidden
			className="pointer-events-none fixed inset-x-0 bottom-0 z-30 h-24 bg-gradient-to-b from-transparent to-black"
		/>
	);
}

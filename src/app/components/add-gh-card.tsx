import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, Plus } from "lucide-react";
import {
	Component,
	lazy,
	Suspense,
	useEffect,
	useState,
	type ReactNode,
} from "react";
import { toast } from "sonner";
import {
	useGhCardsPageActions,
	useGhCardsPageState,
} from "@/app/ghcards/contexts/gh-cards-page-context";
import { useNativeGhXmlPaste } from "@/app/hooks/use-native-gh-xml-paste";

const loadAddGhDialog = () =>
	import("./add-gh-dialog").then((module) => ({
		default: module.AddGhDialog,
	}));

class AddDialogErrorBoundary extends Component<
	{ onError: () => void; children: ReactNode },
	{ hasError: boolean }
> {
	state = { hasError: false };

	static getDerivedStateFromError() {
		return { hasError: true };
	}

	componentDidCatch() {
		this.props.onError();
	}

	render() {
		if (this.state.hasError) return null;
		return this.props.children;
	}
}

export default function AddGHCard() {
	const navigate = useNavigate();
	const [LazyAddGhDialog, setDialog] = useState(() => lazy(loadAddGhDialog));
	const [adding, setAdding] = useState(false);
	const { addDialogOpen, pendingFile, pendingXml, hasEditingCards } =
		useGhCardsPageState();
	const {
		setAddDialogOpen,
		openAddDialogFromPaste,
		consumePendingFile,
		consumePendingXml,
		markCardArrived,
	} = useGhCardsPageActions();

	useNativeGhXmlPaste({
		enabled: !addDialogOpen && !hasEditingCards,
		onPasteText: openAddDialogFromPaste,
	});

	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (
				(e.metaKey || e.ctrlKey) &&
				e.shiftKey &&
				e.key.toLowerCase() === "a"
			) {
				e.preventDefault();
				if (!adding && !addDialogOpen) setAddDialogOpen(true);
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
		};
	}, [setAddDialogOpen, adding, addDialogOpen]);

	const preloadDialog = () => {
		void loadAddGhDialog().catch(() => {});
	};

	const handleDialogLoadError = () => {
		setDialog(() => lazy(loadAddGhDialog));
		setAdding(false);
		setAddDialogOpen(false);
		toast.error("Failed to open Add card dialog. Please try again.");
	};

	const handleAddClick = () => {
		setAddDialogOpen((previous) => !previous);
		navigate({
			to: "/ghcards",
			search: (prev) => ({
				...prev,
				tagFilterIsStale: "true",
			}),
			replace: true,
		});
	};

	const shouldMountDialog = addDialogOpen || adding;

	return (
		<div>
			{shouldMountDialog && (
				<AddDialogErrorBoundary onError={handleDialogLoadError}>
					<Suspense fallback={null}>
						<LazyAddGhDialog
							open={addDialogOpen}
							setOpen={setAddDialogOpen}
							setAdding={setAdding}
							adding={adding}
							initialFile={pendingFile}
							onInitialFileConsumed={consumePendingFile}
							initialXml={pendingXml}
							onInitialXmlConsumed={consumePendingXml}
							onCardAdded={markCardArrived}
						/>
					</Suspense>
				</AddDialogErrorBoundary>
			)}
			<Button
				type="button"
				onMouseEnter={preloadDialog}
				onFocus={preloadDialog}
				onClick={handleAddClick}
				disabled={adding}
			>
				{adding ? (
					<Loader2 className="size-4 animate-spin" aria-hidden />
				) : (
					<Plus className="size-4" strokeWidth={2.5} aria-hidden />
				)}
				{adding ? "Adding…" : "New card"}
			</Button>
		</div>
	);
}

import {
	createContext,
	type Dispatch,
	type ReactNode,
	type SetStateAction,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { CARD_ARRIVAL_PENDING_MS } from "@/app/utils/new-card";
import { updateEditingCardIds } from "@/app/utils/gh-card-edit-state";
import {
	useCardPreviewPreference,
	type CardPreviewPreference,
} from "../hooks/use-card-preview-preference";

export type PendingGhCardImportState = {
	pendingFile: File | null;
	pendingXml: string | null;
};

export function pendingGhCardFileImport(file?: File): PendingGhCardImportState {
	return { pendingFile: file ?? null, pendingXml: null };
}

export function pendingGhCardXmlImport(xml: string): PendingGhCardImportState {
	return { pendingFile: null, pendingXml: xml };
}

export type CardArrivalStore = {
	has: (cardId: string) => boolean;
	subscribe: (cardId: string, listener: () => void) => () => void;
	markArrived: (cardId: string) => boolean;
	consume: (cardId: string) => boolean;
	clear: () => void;
};

/**
 * Per-card arrival pub/sub store so marking or consuming one card's arrival
 * only notifies the matching card instead of re-rendering every card in the grid.
 */
export function createCardArrivalStore(): CardArrivalStore {
	const arriving = new Set<string>();
	const listeners = new Map<string, Set<() => void>>();

	const notify = (cardId: string) => {
		const cardListeners = listeners.get(cardId);
		if (!cardListeners) return;
		for (const listener of Array.from(cardListeners)) {
			listener();
		}
	};

	return {
		has: (cardId) => arriving.has(cardId),
		subscribe: (cardId, listener) => {
			let cardListeners = listeners.get(cardId);
			if (!cardListeners) {
				cardListeners = new Set();
				listeners.set(cardId, cardListeners);
			}
			cardListeners.add(listener);
			return () => {
				const current = listeners.get(cardId);
				if (!current) return;
				current.delete(listener);
				if (current.size === 0) {
					listeners.delete(cardId);
				}
			};
		},
		markArrived: (cardId) => {
			if (arriving.has(cardId)) return false;
			arriving.add(cardId);
			notify(cardId);
			return true;
		},
		consume: (cardId) => {
			if (!arriving.delete(cardId)) return false;
			notify(cardId);
			return true;
		},
		clear: () => {
			const previous = Array.from(arriving);
			arriving.clear();
			for (const cardId of previous) {
				notify(cardId);
			}
		},
	};
}

type GhCardsPageState = {
	cardPreview: CardPreviewPreference;
	addDialogOpen: boolean;
	searchOpen: boolean;
	pendingFile: File | null;
	pendingXml: string | null;
	hasEditingCards: boolean;
};

type GhCardsPageActions = {
	setCardPreviewPreference: (value: CardPreviewPreference) => void;
	setAddDialogOpen: Dispatch<SetStateAction<boolean>>;
	setSearchOpen: Dispatch<SetStateAction<boolean>>;
	openAddDialog: (file?: File) => void;
	openAddDialogFromPaste: (xml: string) => void;
	consumePendingFile: () => void;
	consumePendingXml: () => void;
	setCardEditing: (cardId: string, editMode: boolean) => void;
	markCardArrived: (cardId: string) => void;
	consumeCardArrival: (cardId: string) => void;
};

const GhCardsPageStateContext = createContext<GhCardsPageState | null>(null);
const GhCardsPageActionsContext = createContext<GhCardsPageActions | null>(
	null
);
const CardPreviewContext = createContext<CardPreviewPreference | null>(null);
const SearchOpenContext = createContext<boolean | null>(null);
const CardArrivalStoreContext = createContext<CardArrivalStore | null>(null);

export function GhCardsPageProvider({ children }: { children: ReactNode }) {
	const { cardPreview, setCardPreviewPreference } = useCardPreviewPreference();
	const [addDialogOpen, setAddDialogOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [pendingFile, setPendingFile] = useState<File | null>(null);
	const [pendingXml, setPendingXml] = useState<string | null>(null);
	const [editingCardIds, setEditingCardIds] = useState<Set<string>>(
		() => new Set()
	);
	const [arrivalStore] = useState<CardArrivalStore>(() =>
		createCardArrivalStore()
	);
	const arrivalTimers = useRef(
		new Map<string, ReturnType<typeof setTimeout>>()
	);
	useEffect(() => {
		const timers = arrivalTimers.current;
		return () => {
			for (const timer of timers.values()) clearTimeout(timer);
			timers.clear();
			arrivalStore.clear();
		};
	}, [arrivalStore]);

	const openAddDialog = useCallback((file?: File) => {
		const pending = pendingGhCardFileImport(file);
		setPendingFile(pending.pendingFile);
		setPendingXml(pending.pendingXml);
		setAddDialogOpen(true);
	}, []);
	const openAddDialogFromPaste = useCallback((xml: string) => {
		const pending = pendingGhCardXmlImport(xml);
		setPendingFile(pending.pendingFile);
		setPendingXml(pending.pendingXml);
		setAddDialogOpen(true);
	}, []);

	const consumePendingFile = useCallback(() => {
		setPendingFile(null);
	}, []);
	const consumePendingXml = useCallback(() => {
		setPendingXml(null);
	}, []);

	const setCardEditing = useCallback((cardId: string, editMode: boolean) => {
		setEditingCardIds((current) =>
			updateEditingCardIds(current, cardId, editMode)
		);
	}, []);

	const consumeCardArrival = useCallback(
		(cardId: string) => {
			const existingTimer = arrivalTimers.current.get(cardId);
			if (existingTimer !== undefined) {
				clearTimeout(existingTimer);
				arrivalTimers.current.delete(cardId);
			}
			arrivalStore.consume(cardId);
		},
		[arrivalStore]
	);
	// The card consumes its marker when it renders; this only drops markers
	// for cards that never show up (filtered out, on an unloaded page).
	const markCardArrived = useCallback(
		(cardId: string) => {
			const existingTimer = arrivalTimers.current.get(cardId);
			if (existingTimer !== undefined) {
				clearTimeout(existingTimer);
			}
			arrivalStore.markArrived(cardId);
			const timer = setTimeout(() => {
				arrivalTimers.current.delete(cardId);
				consumeCardArrival(cardId);
			}, CARD_ARRIVAL_PENDING_MS);
			arrivalTimers.current.set(cardId, timer);
		},
		[arrivalStore, consumeCardArrival]
	);

	const hasEditingCards = editingCardIds.size > 0;

	const state = useMemo(
		() => ({
			cardPreview,
			addDialogOpen,
			searchOpen,
			pendingFile,
			pendingXml,
			hasEditingCards,
		}),
		[
			cardPreview,
			addDialogOpen,
			searchOpen,
			pendingFile,
			pendingXml,
			hasEditingCards,
		]
	);
	const actions = useMemo(
		() => ({
			setCardPreviewPreference,
			setAddDialogOpen,
			setSearchOpen,
			openAddDialog,
			openAddDialogFromPaste,
			consumePendingFile,
			consumePendingXml,
			setCardEditing,
			markCardArrived,
			consumeCardArrival,
		}),
		[
			setCardPreviewPreference,
			openAddDialog,
			openAddDialogFromPaste,
			consumePendingFile,
			consumePendingXml,
			setCardEditing,
			markCardArrived,
			consumeCardArrival,
		]
	);

	return (
		<GhCardsPageActionsContext.Provider value={actions}>
			<CardArrivalStoreContext.Provider value={arrivalStore}>
				<CardPreviewContext.Provider value={cardPreview}>
					<SearchOpenContext.Provider value={searchOpen}>
						<GhCardsPageStateContext.Provider value={state}>
							{children}
						</GhCardsPageStateContext.Provider>
					</SearchOpenContext.Provider>
				</CardPreviewContext.Provider>
			</CardArrivalStoreContext.Provider>
		</GhCardsPageActionsContext.Provider>
	);
}

export function useGhCardsPageState() {
	const state = useContext(GhCardsPageStateContext);
	if (!state) {
		throw new Error(
			"useGhCardsPageState must be used within GhCardsPageProvider"
		);
	}
	return state;
}

export function useGhCardsPageActions() {
	const actions = useContext(GhCardsPageActionsContext);
	if (!actions) {
		throw new Error(
			"useGhCardsPageActions must be used within GhCardsPageProvider"
		);
	}
	return actions;
}

export function useCardPreview(): CardPreviewPreference {
	const preview = useContext(CardPreviewContext);
	if (!preview) {
		throw new Error("useCardPreview must be used within GhCardsPageProvider");
	}
	return preview;
}

export function useOptionalCardPreview(): CardPreviewPreference | undefined {
	return useContext(CardPreviewContext) ?? undefined;
}

export function useSearchOpen(): boolean {
	const searchOpen = useContext(SearchOpenContext);
	if (searchOpen === null) {
		throw new Error("useSearchOpen must be used within GhCardsPageProvider");
	}
	return searchOpen;
}

export function useHasCardArrival(cardId: string): boolean {
	const store = useContext(CardArrivalStoreContext);
	if (!store) {
		throw new Error(
			"useHasCardArrival must be used within GhCardsPageProvider"
		);
	}
	const subscribe = useCallback(
		(onStoreChange: () => void) => store.subscribe(cardId, onStoreChange),
		[store, cardId]
	);
	const getSnapshot = useCallback(() => store.has(cardId), [store, cardId]);
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

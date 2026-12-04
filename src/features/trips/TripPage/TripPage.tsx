"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  ActiveAiRunDTO,
  ApplyProposalConflict,
  ApplyProposalOverride,
  ApplyProposalResponse,
  DirectChangeReceipt,
  DismissProposalResponse,
  TripChatMessageDTO,
  TripChatStateDTO,
  TripProposalDTO,
} from "@/shared/ai-chat";
import type {
  GmailBannerStatus,
  GmailConnectionState,
  PlanItemDTO,
  TripDetailDTO,
  TripExchangeRateDTO,
  TripExpenseDTO,
  TripIdeaDTO,
} from "@/shared/dto";
import { ITEM_FIELDS, itemInputOf } from "@/shared/fields";
import { useToast } from "@/components/ui/Toast/Toast";
import { TripDetails } from "@/features/trips/TripDetails/TripDetails";
import { api, lastWriteAt, markOwnWrite } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { clearEventReturn } from "@/lib/event-return";
import { fmtDay, fmtShort, plural } from "@/lib/format";
import { useLiveRevision } from "@/lib/use-live-revision";
import { isAiDraft } from "@/shared/drafts";
import { shiftLocalTime } from "@/shared/quick-add";
import { formatCleanRecommendations } from "@/shared/recommendations";
import { tripRevision } from "@/shared/revision";
import { canEdit as mayEdit, canManage as mayManage } from "@/shared/roles";
import { resolveLocal } from "@/shared/time";
import {
  computeDayFreeWindows,
  computeLodgingByNight,
  computeTripSanityChecks,
  continuingLodgingForDate,
  type DayFreeWindow,
  type TripSanityWarning,
} from "@/shared/trip-insights";
import type { AiAutoPrompt, AiChatContext } from "../AiChatPanel/AiChatPanel";
import { saveEventFields, whenDraftOf, whenFields } from "../EventPanel/event-edit";
import { AddFab } from "./AddFab/AddFab";
import { BookingList } from "./BookingList/BookingList";
import { CommandPalette } from "./CommandPalette/CommandPalette";
import { CostsSection } from "./CostsSection/CostsSection";
import { DaySection, SubHeading, TodayMark } from "./DaySection/DaySection";
import { DraftsNote } from "./DraftsNote/DraftsNote";
import { DuplicatePlacesDialog } from "./DuplicatePlacesDialog/DuplicatePlacesDialog";
import { EventPanel } from "../EventPanel/EventPanel";
import { DayKeys } from "./DayKeys/DayKeys";
import { IdeasView } from "./IdeasView/IdeasView";
import { MapPanel } from "./MapPanel/MapPanel";
import { createMapFocus } from "./MapPanel/map-focus";
import { pointing } from "./MapPanel/pointing";
import { PrepIdeaProposals } from "./PrepIdeaProposals/PrepIdeaProposals";
import { PrepView } from "./PrepView/PrepView";
import { ProposalBar } from "./ProposalBar/ProposalBar";
import { RecentlyDeleted } from "./RecentlyDeleted/RecentlyDeleted";
import { SanityChecks } from "./SanityChecks/SanityChecks";
import { ShareDialog } from "./ShareDialog/ShareDialog";
import { Timeline } from "./Timeline/Timeline";
import { TodayFocusCard } from "./TodayFocusCard/TodayFocusCard";
import { TripChatDock } from "./TripChatDock/TripChatDock";
import { TripHeader } from "./TripHeader/TripHeader";
import { TripHighlights } from "./TripHighlights/TripHighlights";
import { TripProposalBanner } from "./TripProposalBanner/TripProposalBanner";
import { TripViewNav, type TripView } from "./TripViewNav/TripViewNav";
import {
  dayNumber,
  dayTag,
  fallbackPinCenter,
  isOutside,
  pad2,
  tripDays,
  tripStops,
  withDayStayAnchor,
} from "../trip-days";
import { useLiveTripToday } from "../use-live-trip-today";
import { changesMessage, liveChanges } from "./live-changes";
import {
  buildProposalView,
  splitProposedAdditions,
  type ProposalOverviewGroup,
  type ProposalOverviewItem,
  type ProposedAddition,
} from "./proposal-view";
import { REVIEW_CHANGED, sendReview } from "./review-events";
import styles from "./TripPage.module.css";
import { animateDayEnter } from "./day-motion";
import {
  EMPTY_OPTIMISTIC,
  filterSettledProposals,
  hasOptimisticEntries,
  mergeNavSearch,
  mergeOptimisticItems,
  opSettlementKey,
  pruneResolvedOptimistic,
  rollbackReviewUpserts,
  withLiveTripData,
  type OptimisticState,
} from "./trip-page-state";
import { useTripPanels } from "./useTripPanels";

const LIT = "data-lit";
/** A change that lands this soon after this tab saved something is taken to be its own (it says so itself). */
const OWN_CHANGE_MS = 2500;
/** How long rows changed elsewhere stay lit. */
const FRESH_MS = 2400;
const VALID_ITEM_FIELDS = new Set<string>(ITEM_FIELDS);

const DESKTOP_QUERY = "(min-width: 1061px)";
const WIDE_DESKTOP_QUERY = "(min-width: 1320px)";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (callback) => {
      if (typeof window === "undefined") return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener("change", callback);
      return () => mql.removeEventListener("change", callback);
    },
    () => (typeof window === "undefined" ? false : window.matchMedia(query).matches),
    () => false,
  );
}

function mergeProposalList(list: TripProposalDTO[], updated: TripProposalDTO): TripProposalDTO[] {
  const stillPending = updated.status === "pending" && updated.ops.some((op) => op.status === "pending");
  const without = list.filter((p) => p.id !== updated.id);
  return stillPending ? [...without, updated] : without;
}

/**
 * A trip on its own page (TRIP-1 to TRIP-10, CHAT-2, CHAT-4): header, highlights, day tabs,
 * timeline and map, costs, bookings, globe location, expandable AI chat dock, and on-trip proposals.
 * This component holds the page state and actions; each part renders itself.
 */
export function TripPage({
  data,
  initialDay,
  initialView,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
  canEmail,
  placeLookup,
  aiConfigured = false,
  initialChatOpen = false,
  initialGmailStatus = "disconnected",
  initialGmailBanner = null,
  isSharedTrip = false,
  canCreateTrips = false,
}: {
  data: TripDetailDTO;
  initialDay: string | null;
  initialView: TripView;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  canEmail: boolean;
  placeLookup: boolean;
  aiConfigured?: boolean;
  initialChatOpen?: boolean;
  initialGmailStatus?: GmailConnectionState;
  initialGmailBanner?: GmailBannerStatus | null;
  isSharedTrip?: boolean;
  canCreateTrips?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const { trip, dayNotes, checklist, ideas } = data;
  const { liveToday, liveTrip } = useLiveTripToday(trip);
  const packedCount = checklist.filter((c) => c.packed).length;
  const totalChecklist = checklist.length;
  const canEdit = mayEdit(trip.role); // events, bookings, notes and AI chat
  const canManage = mayManage(trip.role); // the trip itself, sharing and deletion
  const [duplicateOpen, setDuplicateOpen] = useState(false);

  // Optimistic local timeline state (Milestone 4): instant UI updates while router.refresh() reconciles totals/version.
  const [prevDataItems, setPrevDataItems] = useState(data.items);
  const [optimistic, setOptimistic] = useState<OptimisticState>(EMPTY_OPTIMISTIC);
  if (data.items !== prevDataItems) {
    setPrevDataItems(data.items);
    if (hasOptimisticEntries(optimistic)) {
      setOptimistic((prev) => pruneResolvedOptimistic(prev, data.items));
    }
  }

  const [prevDataIdeas, setPrevDataIdeas] = useState(data.ideas);
  const [promotedIdeaIds, setPromotedIdeaIds] = useState<string[]>([]);
  if (data.ideas !== prevDataIdeas) {
    setPrevDataIdeas(data.ideas);
    if (promotedIdeaIds.length > 0) setPromotedIdeaIds([]);
  }
  const liveIdeas = useMemo(
    () => (promotedIdeaIds.length === 0 ? ideas : ideas.filter((i) => !promotedIdeaIds.includes(i.id))),
    [ideas, promotedIdeaIds],
  );

  const [prevDataRates, setPrevDataRates] = useState(data.exchangeRates);
  const [exchangeRates, setExchangeRates] = useState<TripExchangeRateDTO[]>(data.exchangeRates);
  if (data.exchangeRates !== prevDataRates) {
    setPrevDataRates(data.exchangeRates);
    setExchangeRates(data.exchangeRates);
  }

  const [prevDataExpenses, setPrevDataExpenses] = useState(data.expenses);
  const [expenses, setExpenses] = useState<TripExpenseDTO[]>(data.expenses);
  if (data.expenses !== prevDataExpenses) {
    setPrevDataExpenses(data.expenses);
    setExpenses(data.expenses);
  }

  const items = useMemo(() => mergeOptimisticItems(data.items, optimistic), [data.items, optimistic]);
  const liveData = useMemo<TripDetailDTO>(
    () => withLiveTripData(data, items, exchangeRates, expenses),
    [data, items, exchangeRates, expenses],
  );

  async function handleCopyRecommendations() {
    const text = formatCleanRecommendations(trip, items, liveIdeas);
    const copied = await copyToClipboard(text);
    if (copied) {
      toast({ message: "Copied clean recommendations (no dates, prices, or booking refs).", quiet: true });
    } else {
      toast({ message: "Couldn’t access the clipboard. Try Print / Save PDF instead." });
    }
  }

  function applySavedItem(saved: PlanItemDTO, created = false) {
    setOptimistic((prev) => {
      const nextDeletes = { ...prev.deletes };
      delete nextDeletes[saved.id];
      return {
        deletes: nextDeletes,
        upserts: {
          ...prev.upserts,
          [saved.id]: {
            item: saved,
            minVersion: saved.version,
            created: created || Boolean(prev.upserts[saved.id]?.created),
            inFlight: false,
          },
        },
      };
    });
  }

  // Keep latest live items accessible inside async handlers (e.g., direct-change Undo).
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // TRIP-11: the page follows changes made elsewhere (the AI planner, another tab, people it is shared with) on its own.
  useLiveRevision(`/api/trips/${trip.id}/revision`, tripRevision(trip));

  // MAP-2: quietly backfill pins for existing unpinned items using raw fetch so lastWriteAt() stays untouched for TRIP-11.
  const attemptedAutoPinRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!canEdit || !placeLookup) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const dest = trip.destination.trim();
    const pendingKeys = data.items
      .filter((item) => item.type !== "flight" && Boolean(item.location?.trim()) && !item.mapUrl && !item.coordinates)
      .map((item) => `${trip.id}:${item.id}:${item.location!.trim()}:${dest}`)
      .filter((key) => !attemptedAutoPinRef.current.has(key))
      .slice(0, 50);
    if (pendingKeys.length === 0) return;
    for (const key of pendingKeys) attemptedAutoPinRef.current.add(key);
    void fetch(`/api/trips/${trip.id}/auto-pin`, {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => {});
  }, [canEdit, placeLookup, trip.id, trip.destination, data.items]);

  // CHAT-2 & CHAT-4: AI chat dock state and pending on-trip proposals (preloaded from SSR for zero-jump first paint).
  const [chatOpen, setChatOpen] = useState(canEdit && initialChatOpen);
  const [chatMessages, setChatMessages] = useState<TripChatMessageDTO[]>([]);
  const [prevServerProposals, setPrevServerProposals] = useState(data.pendingProposals);
  const [pendingProposalsState, setPendingProposals] = useState<TripProposalDTO[]>(() =>
    canEdit ? data.pendingProposals : [],
  );
  const [settledProposals, setSettledProposals] = useState<{ proposalIds: string[]; opKeys: string[] }>({
    proposalIds: [],
    opKeys: [],
  });
  const settledSets = useMemo(
    () => ({
      proposalIds: new Set(settledProposals.proposalIds),
      opKeys: new Set(settledProposals.opKeys),
    }),
    [settledProposals],
  );
  const settledSetsRef = useRef(settledSets);
  useEffect(() => {
    settledSetsRef.current = settledSets;
  }, [settledSets]);

  function markProposalSettled(proposalId: string, opId?: string, clearConflicts = true) {
    if (opId) {
      const key = opSettlementKey(proposalId, opId);
      setSettledProposals((prev) => (prev.opKeys.includes(key) ? prev : { ...prev, opKeys: [...prev.opKeys, key] }));
      if (clearConflicts) {
        setProposalConflicts((prev) => prev.filter((c) => c.opId !== opId));
      }
      return;
    }
    setSettledProposals((prev) =>
      prev.proposalIds.includes(proposalId) ? prev : { ...prev, proposalIds: [...prev.proposalIds, proposalId] },
    );
  }

  if (data.pendingProposals !== prevServerProposals) {
    setPrevServerProposals(data.pendingProposals);
    setPendingProposals(canEdit ? data.pendingProposals : []);
  }
  const pendingProposals = useMemo(
    () => (canEdit ? filterSettledProposals(pendingProposalsState, settledSets) : []),
    [canEdit, pendingProposalsState, settledSets],
  );
  const [chatConfigured, setChatConfigured] = useState(aiConfigured);
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionState>(initialGmailStatus);
  const [chatLoaded, setChatLoaded] = useState(false);
  const [prevTripDetailData, setPrevTripDetailData] = useState(data);
  const [activeAiRun, setActiveAiRun] = useState<ActiveAiRunDTO | null>(() => (canEdit ? data.activeAiRun : null));
  if (data !== prevTripDetailData) {
    setPrevTripDetailData(data);
    setActiveAiRun(canEdit ? data.activeAiRun : null);
  }
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalConflicts, setProposalConflicts] = useState<ApplyProposalConflict[]>([]);
  const [chatContext, setChatContext] = useState<AiChatContext | null>(null);
  const [autoPrompt, setAutoPrompt] = useState<AiAutoPrompt | null>(null);
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const [dockWidth, setDockWidth] = useState<number | null>(null);
  const [proposalStepIndex, setProposalStepIndex] = useState(0);
  const autoPromptSeq = useRef(0);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulsedElRef = useRef<HTMLElement | null>(null);
  const prevActiveRunRef = useRef<ActiveAiRunDTO | null>(activeAiRun);
  const cancelledByThisTabRef = useRef(false);
  const runBaselineProposalIdsRef = useRef<Set<string> | null>(null);

  const effectiveChatOpen = canEdit && chatOpen;
  const [prevWatchedRun, setPrevWatchedRun] = useState<ActiveAiRunDTO | null>(activeAiRun);
  if (prevWatchedRun !== activeAiRun) {
    const endedWhileClosed = prevWatchedRun !== null && activeAiRun === null && !effectiveChatOpen;
    setPrevWatchedRun(activeAiRun);
    if (endedWhileClosed) {
      setChatLoaded(false);
    }
  }
  const effectiveChatOpenRef = useRef(effectiveChatOpen);
  useEffect(() => {
    effectiveChatOpenRef.current = effectiveChatOpen;
  }, [effectiveChatOpen]);
  const chatLoading = effectiveChatOpen && !chatLoaded;

  // Defer GET /api/trips/[tripId]/chat until the AI chat dock is actually opened.
  useEffect(() => {
    if (!canEdit || !effectiveChatOpen) return;
    let cancelled = false;
    void api<TripChatStateDTO>("GET", `/api/trips/${trip.id}/chat`).then((res) => {
      if (cancelled) return;
      setChatLoaded(true);
      // Gracefully tolerate 404/network before backend chat routes are mounted or when offline.
      if (!res.ok) return;
      setChatMessages(res.data.messages);
      setPendingProposals(filterSettledProposals(res.data.pendingProposals, settledSetsRef.current));
      setChatConfigured(res.data.aiConfigured);
      setGmailStatus(res.data.gmailStatus);
      setActiveAiRun(res.data.activeRun);
    });
    return () => {
      cancelled = true;
    };
  }, [canEdit, trip.id, effectiveChatOpen]);

  // CHAT-9: when a background run completes while the dock is closed, show a calm completion toast.
  useEffect(() => {
    const prev = prevActiveRunRef.current;
    prevActiveRunRef.current = activeAiRun;
    if (prev === null && activeAiRun !== null) {
      runBaselineProposalIdsRef.current = new Set(pendingProposals.map((p) => p.id));
      cancelledByThisTabRef.current = false;
      return;
    }
    if (prev !== null && activeAiRun === null) {
      const wasCancelledByTab = cancelledByThisTabRef.current;
      cancelledByThisTabRef.current = false;
      const baselineIds = runBaselineProposalIdsRef.current;
      runBaselineProposalIdsRef.current = null;
      if (!effectiveChatOpen && !wasCancelledByTab) {
        const newOpsCount = pendingProposals
          .filter((p) => !baselineIds || !baselineIds.has(p.id))
          .reduce((sum, p) => sum + p.ops.filter((o) => o.status === "pending").length, 0);
        toast({
          message:
            newOpsCount > 0
              ? `AI Planner finished — ${plural(newOpsCount, "proposed change")} ready to review.`
              : "AI Planner finished.",
          quiet: true,
        });
      }
    }
  }, [activeAiRun, effectiveChatOpen, pendingProposals, toast]);

  // GMAIL-3: show brief feedback toast after returning from Gmail OAuth and clean the query param.
  const handledGmailBannerRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialGmailBanner || handledGmailBannerRef.current === initialGmailBanner) return;
    handledGmailBannerRef.current = initialGmailBanner;
    if (initialGmailBanner === "connected") {
      toast({ message: "Gmail connected. Ready to scan bookings.", quiet: true });
    } else if (initialGmailBanner === "cancelled") {
      toast({ message: "Gmail connection was cancelled.", quiet: true });
    } else if (initialGmailBanner === "error") {
      toast({ message: "Couldn’t connect Gmail. Try again from Settings.", quiet: true });
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has("gmail")) {
      url.searchParams.delete("gmail");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [initialGmailBanner, toast]);

  function setChatState(next: boolean) {
    if (!canEdit) return;
    setChatOpen(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("chat", "1");
    else url.searchParams.delete("chat");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }

  const [routedDriveMinutes, setRoutedDriveMinutes] = useState<Map<string, number>>(() => new Map());
  const handleRoutedDriveMinutes = useCallback((next: Map<string, number>) => {
    setRoutedDriveMinutes((prev) => {
      let changed = false;
      for (const [k, v] of next) {
        if (prev.get(k) !== v) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const merged = new Map(prev);
      for (const [k, v] of next) merged.set(k, v);
      return merged;
    });
  }, []);

  const { byDate, inRange, days: liveDays } = useMemo(() => tripDays(trip, items), [trip, items]);
  const lodgingByNight = useMemo(() => computeLodgingByNight(items), [items]);
  const sanityWarnings = useMemo(
    () => computeTripSanityChecks(trip, items, { routedDriveMinutes }),
    [trip, items, routedDriveMinutes],
  );
  const itemById = useMemo(() => new Map<string, PlanItemDTO>(items.map((item) => [item.id, item])), [items]);

  const itemDateById = useMemo(
    () => new Map<string, string | null>(items.map((item) => [item.id, item.timelineDate])),
    [items],
  );

  const liveItemVersions = useMemo(
    () => new Map<string, number>(items.map((item) => [item.id, item.version])),
    [items],
  );

  const proposalView = useMemo(
    () =>
      canEdit
        ? buildProposalView(pendingProposals, liveDays, itemDateById, canManage, (d) => ({
            title: `${dayTag(trip, d)} · ${fmtDay(d)}`,
            shortLabel: isOutside(trip, d) ? fmtShort(d) : `Day ${dayNumber(trip, d)}`,
          }))
        : buildProposalView([], liveDays),
    [canEdit, canManage, pendingProposals, liveDays, itemDateById, trip],
  );

  const days = useMemo(
    () => (proposalView.extraDates.length ? [...new Set([...liveDays, ...proposalView.extraDates])].sort() : liveDays),
    [liveDays, proposalView.extraDates],
  );

  const undated = items.filter((i) => !i.timelineDate && !i.flightDetails);
  const undatedFlights = items.filter((i) => !i.timelineDate && i.flightDetails);
  const [picked, setDay] = useState<string>(initialDay ?? "all");
  const [view, setView] = useState<TripView>(initialView);
  // Browser Back from a phone event returns to this page without consuming the in-memory marker.
  useEffect(() => clearEventReturn(), []);
  // A day can vanish after a refresh (its last out-of-range event moved); fall back to Whole trip.
  const day = picked === "all" || days.includes(picked) ? picked : "all";
  const all = day === "all";
  const dayRef = useRef(day);
  const viewRef = useRef(view);
  const chatOpenRef = useRef(effectiveChatOpen);
  const skipNextNavPopRef = useRef(false);
  useEffect(() => {
    dayRef.current = day;
    viewRef.current = view;
    chatOpenRef.current = effectiveChatOpen;
  }, [day, view, effectiveChatOpen]);

  // Stop numbers run across the whole trip; a day tab shows the same numbers (TRIP-2).
  const allStops = useMemo(() => tripStops(trip, byDate, liveDays), [trip, byDate, liveDays]);
  const stops = useMemo(() => {
    if (all) return allStops;
    const dayStops = allStops.filter((s) => s.day === day);
    return withDayStayAnchor(dayStops, day, items, lodgingByNight, allStops);
  }, [all, allStops, day, items, lodgingByNight]);
  const numbers = new Map(allStops.map((s) => [s.id, { n: s.n, need: s.need }]));
  const toBook = items.filter((i) => i.bookingStatus === "needs_booking");
  const overdueCount = toBook.filter((i) => i.bookingDueState === "overdue").length;

  const [menuFor, setMenuFor] = useState<string | null>(null);
  // Deleted this visit and still restorable, so Undo stays reachable after the toast closes.
  const [recentlyDeleted, setRecentlyDeleted] = useState<PlanItemDTO[]>([]);

  // Animate the timeline in from the side of the newly chosen tab (later days from the right).
  const mainRef = useRef<HTMLDivElement>(null);
  const shownDay = useRef(day);
  useLayoutEffect(() => {
    const from = shownDay.current;
    shownDay.current = day;
    if (from === day || !mainRef.current) return;
    const order = ["all", ...days];
    animateDayEnter(mainRef.current, Math.sign(order.indexOf(day) - order.indexOf(from)));
  }, [day, days]);

  function selectDay(d: string, focus: boolean) {
    setDay(d);
    const url = new URL(window.location.href);
    if (d === "all") url.searchParams.delete("day");
    else url.searchParams.set("day", d);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (focus) requestAnimationFrame(() => document.getElementById(`tab-${d}`)?.focus());
  }

  function selectView(next: TripView) {
    setView(next);
    const url = new URL(window.location.href);
    if (next === "itinerary") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }

  // Linked highlight: hovering or focusing a row, a stop line or a pin lights all three (MAP-5). The same events,
  // on a row, a stop line, a day heading, a day label in the stop list or a day tab, point the map at that stop or day.
  const root = useRef<HTMLDivElement>(null);
  const [mapFocus] = useState(createMapFocus);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // A marker for several stops at nearly one place also lights for each of them (data-hl-also).
    const set = (id: string, on: boolean) =>
      el
        .querySelectorAll(`[data-hl="${CSS.escape(id)}"], [data-hl-also~="${CSS.escape(id)}"]`)
        .forEach((x) => x.toggleAttribute(LIT, on));
    const over = (e: Event) => {
      const { light, look } = pointing(
        { type: e.type, target: e.target as Element, relatedTarget: (e as MouseEvent | FocusEvent).relatedTarget },
        window.matchMedia("(any-hover: hover)").matches,
      );
      if (light) set(light.id, light.on);
      if (look !== undefined) mapFocus.set(look);
    };
    const kinds = ["mouseover", "mouseout", "focusin", "focusout"];
    kinds.forEach((t) => el.addEventListener(t, over));
    return () => kinds.forEach((t) => el.removeEventListener(t, over));
  }, [mapFocus]);

  const rowOf = (id: string) =>
    root.current?.querySelector<HTMLElement>(`[data-timeline] [data-hl="${CSS.escape(id)}"]`) ?? null;

  // What a refresh brought that this tab didn't do itself: light those rows and stop lines for a moment, and say what changed.
  const loaded = useRef(data);
  useEffect(() => {
    const before = loaded.current;
    loaded.current = data;
    if (before === data || Date.now() - lastWriteAt() < OWN_CHANGE_MS) return;
    const changes = liveChanges(before.items, data.items);
    const message = changesMessage(changes, before.trip, data.trip);
    if (message) toast({ message, quiet: true });
    const lit = [...changes.added, ...changes.changed, ...changes.pinned].flatMap((id) => [
      ...(root.current?.querySelectorAll<HTMLElement>(`[data-hl="${CSS.escape(id)}"]:not([data-pin])`) ?? []),
    ]);
    lit.forEach((el) => el.toggleAttribute(LIT, true));
    const off = () => lit.forEach((el) => el.toggleAttribute(LIT, false));
    const t = setTimeout(off, FRESH_MS);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [data, toast]);

  // After a delete, focus goes to the next event's menu, else the day's add row (TRIP-8).
  function nextFocusAfter(id: string): string {
    const row = rowOf(id);
    const menus = Array.from(row?.parentElement?.querySelectorAll<HTMLElement>("[data-menu]") ?? []);
    const idx = menus.findIndex((el) => el.dataset.menu === id);
    const nextMenu = menus[idx + 1] ?? menus[idx - 1];
    if (nextMenu) return `[data-menu="${nextMenu.dataset.menu}"]`;
    const add = row?.closest("section")?.querySelector<HTMLElement>("[data-add-day]");
    return add ? `[data-add-day="${add.dataset.addDay}"]` : "#trip-title";
  }

  // Focus a restored event's menu button on the exact render that brings it back (avoiding a blind timeout race).
  const pendingRestoreFocusRef = useRef<string | null>(null);
  useEffect(() => {
    const id = pendingRestoreFocusRef.current;
    if (!id || !items.some((item) => item.id === id)) return;
    pendingRestoreFocusRef.current = null;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(id)}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [items]);

  async function restoreEvent(item: PlanItemDTO) {
    const optimisticRestored: PlanItemDTO = { ...item, version: item.version + 1 };
    setOptimistic((prev) => {
      const nextDeletes = { ...prev.deletes };
      delete nextDeletes[item.id];
      return {
        deletes: nextDeletes,
        upserts: {
          ...prev.upserts,
          [item.id]: {
            item: optimisticRestored,
            minVersion: optimisticRestored.version,
            created: true,
            inFlight: true,
          },
        },
      };
    });
    setRecentlyDeleted((l) => l.filter((x) => x.id !== item.id));

    const back = await api<PlanItemDTO>("POST", `/api/trips/${trip.id}/items/${item.id}/restore`);
    if (!back.ok) {
      setOptimistic((prev) => {
        const nextUpserts = { ...prev.upserts };
        delete nextUpserts[item.id];
        return { ...prev, upserts: nextUpserts };
      });
      if (back.status !== 410) {
        setRecentlyDeleted((l) => [item, ...l.filter((x) => x.id !== item.id)].slice(0, 10));
      }
      toast({ message: back.status === 410 ? `"${item.title}" can no longer be restored.` : back.message });
      return;
    }
    applySavedItem(back.data, true);
    pendingRestoreFocusRef.current = item.id;
    // Drop the pending focus if the person clicks or tabs away, or if refresh never returns the item.
    const cancel = () => {
      if (pendingRestoreFocusRef.current === item.id) pendingRestoreFocusRef.current = null;
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", cancel, true);
    };
    window.addEventListener("pointerdown", cancel, { capture: true, once: true });
    window.addEventListener("keydown", cancel, { capture: true, once: true });
    setTimeout(cancel, 5000);
    markOwnWrite();
    router.refresh();
    toast({ message: "Event restored." });
  }

  async function deleteEvent(item: PlanItemDTO) {
    setMenuFor(null);
    const after = nextFocusAfter(item.id);
    setOptimistic((prev) => {
      const nextUpserts = { ...prev.upserts };
      delete nextUpserts[item.id];
      return {
        deletes: { ...prev.deletes, [item.id]: { version: item.version, inFlight: true } },
        upserts: nextUpserts,
      };
    });
    setRecentlyDeleted((l) => [item, ...l.filter((x) => x.id !== item.id)].slice(0, 10));

    const r = await api<void>("DELETE", `/api/trips/${trip.id}/items/${item.id}`, { expectedVersion: item.version });
    if (!r.ok) {
      setOptimistic((prev) => {
        const nextDeletes = { ...prev.deletes };
        delete nextDeletes[item.id];
        return { ...prev, deletes: nextDeletes };
      });
      setRecentlyDeleted((l) => l.filter((x) => x.id !== item.id));
      toast({ message: r.message });
      return;
    }
    setOptimistic((prev) => {
      const cur = prev.deletes[item.id];
      if (!cur) return prev;
      return { ...prev, deletes: { ...prev.deletes, [item.id]: { ...cur, inFlight: false } } };
    });
    markOwnWrite();
    router.refresh();
    toast({ message: "Event deleted.", actionLabel: "Undo", afterFocus: after, onAction: () => restoreEvent(item) });
  }

  // IMPORT-7 / CHAT-5: events the person has checked lose the AI draft tag; one at a time, or every draft at once, with Undo.
  const drafts = items.filter(isAiDraft);
  const [reviewing, setReviewing] = useState(false);
  async function review(list: PlanItemDTO[], reviewed: boolean): Promise<PlanItemDTO[] | null> {
    const optimisticAt = reviewed ? "1970-01-01T00:00:00.000Z" : null;
    setOptimistic((prev) => {
      const nextUpserts = { ...prev.upserts };
      for (const item of list) {
        const willChange = (item.reviewedAt !== null) !== reviewed;
        const nextItem: PlanItemDTO = {
          ...item,
          reviewedAt: optimisticAt,
          version: willChange ? item.version + 1 : item.version,
        };
        const existingUpsert = prev.upserts[item.id];
        nextUpserts[item.id] = {
          item: nextItem,
          minVersion: nextItem.version,
          created: Boolean(existingUpsert?.created),
          inFlight: true,
          rollbackTo: existingUpsert,
        };
      }
      return { ...prev, upserts: nextUpserts };
    });

    const r = await sendReview(trip.id, list, reviewed);
    if (!r.ok) {
      setOptimistic((prev) => rollbackReviewUpserts(prev, list));
      list.forEach((orig) => panels.acceptSaved(orig));
      router.refresh();
      toast({ message: r.status === 409 ? REVIEW_CHANGED : r.message });
      return null;
    }
    setOptimistic((prev) => {
      const nextUpserts = { ...prev.upserts };
      for (const saved of r.data) {
        nextUpserts[saved.id] = {
          item: saved,
          minVersion: saved.version,
          created: Boolean(prev.upserts[saved.id]?.created),
          inFlight: false,
        };
      }
      return { ...prev, upserts: nextUpserts };
    });
    r.data.forEach((saved) => panels.acceptSaved(saved));
    markOwnWrite();
    router.refresh();
    return r.data;
  }
  async function reviewEvents(list: PlanItemDTO[], afterFocus?: string) {
    setMenuFor(null);
    setReviewing(true);
    const saved = await review(list, true);
    setReviewing(false);
    if (!saved) return;
    const one = saved.length === 1;
    toast({
      message: one ? `"${saved[0]!.title}" marked as reviewed.` : `${saved.length} events marked as reviewed.`,
      actionLabel: "Undo",
      afterFocus,
      onAction: () =>
        void review(saved, false).then(
          (back) =>
            back && toast({ message: one ? "It is an AI draft again." : `${back.length} events are AI drafts again.` }),
        ),
    });
  }

  async function duplicateEvent(item: PlanItemDTO, fromPanel = false) {
    setMenuFor(null);
    const r = await api<PlanItemDTO>("POST", `/api/trips/${trip.id}/items/${item.id}/duplicate`, {
      expectedVersion: item.version,
    });
    if (!r.ok) {
      toast({ message: r.message });
      return;
    }
    applySavedItem(r.data, true);
    // From the event view, the copy opens there, ready to change; from a row, focus stays on its menu. The address
    // changes before the refresh starts, so the refresh doesn't undo it.
    if (fromPanel) panels.go(r.data, true);
    markOwnWrite();
    router.refresh();
    if (fromPanel) toast({ message: "Event duplicated. You're looking at the copy.", quiet: true });
    else {
      toast({ message: "Event duplicated." });
      document.querySelector<HTMLElement>(`[data-menu="${item.id}"]`)?.focus();
    }
  }

  // A new price defaults to the trip budget's currency first, then the last priced item, then the owner's latest.
  const lastPriced = [...items].filter((i) => i.plannedPrice).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  const defaultCurrency =
    trip.budget?.currency ?? lastPriced?.plannedPrice?.currency ?? data.recentCurrencies[0] ?? "USD";

  // Events in the order the current tab shows them, for the panel's Previous and Next.
  const shown =
    view === "bookings"
      ? [...toBook].sort((a, b) => (a.bookingDueDate ?? "9999").localeCompare(b.bookingDueDate ?? "9999"))
      : [
          ...(all ? liveDays : [day]).flatMap((d) => {
            const list = byDate.get(d) ?? [];
            return [...list.filter((i) => i.sortInstant), ...list.filter((i) => !i.sortInstant)];
          }),
          ...(all ? [...undatedFlights, ...undated] : []),
        ];
  const panels = useTripPanels({
    tripId: trip.id,
    items,
    shown,
    day,
    view,
    allows: (want) =>
      want.kind === "trip" || want.kind === "share" ? canManage : want.kind === "add" ? canEdit : true,
    closeMenu: () => setMenuFor(null),
    onPanelPop: () => {
      skipNextNavPopRef.current = true;
      const nextUrl = mergeNavSearch(window.location.href, {
        day: dayRef.current,
        view: viewRef.current,
        chatOpen: chatOpenRef.current,
      });
      if (nextUrl) window.history.replaceState(window.history.state, "", nextUrl);
    },
  });

  // Sync client-only day, view, and AI dock state if browser history moves outside side-panel transitions.
  useEffect(() => {
    const onPopState = () => {
      if (skipNextNavPopRef.current) {
        skipNextNavPopRef.current = false;
        return;
      }
      const params = new URLSearchParams(window.location.search);
      setDay(params.get("day") ?? "all");
      const rawView = params.get("view");
      setView(rawView === "bookings" || rawView === "ideas" || rawView === "prep" ? rawView : "itinerary");
      setChatOpen(canEdit && params.get("chat") === "1");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [canEdit]);

  // Move focus cleanly after a proposal card/overlay/bar disappears so keyboard focus never drops to body.
  function focusAfterProposalAction(affectedItemId?: string, fallbackSelector?: string) {
    requestAnimationFrame(() => {
      const scope = root.current;
      if (!scope) return;
      const nextAction = scope.querySelector<HTMLElement>(
        "[data-proposed-apply]:not([disabled]), [data-proposed-dismiss]:not([disabled]), [data-trip-proposal-banner] button:not([disabled])",
      );
      if (nextAction) {
        nextAction.focus();
        return;
      }
      const bar = scope.querySelector<HTMLElement>("[data-proposal-bar]");
      if (bar) {
        bar.focus();
        return;
      }
      if (affectedItemId) {
        const rowBtn = scope.querySelector<HTMLElement>(
          `[data-timeline] [data-hl="${CSS.escape(affectedItemId)}"] [data-details], [data-timeline] [data-hl="${CSS.escape(affectedItemId)}"] button`,
        );
        if (rowBtn) {
          rowBtn.focus();
          return;
        }
      }
      if (fallbackSelector) {
        const fallback = scope.querySelector<HTMLElement>(fallbackSelector);
        if (fallback) {
          fallback.focus();
          return;
        }
      }
      scope.querySelector<HTMLElement>("#trip-title")?.focus();
    });
  }

  // CHAT-4: Apply a single proposed op (optionally with an inline user override) or an entire proposal.
  async function applyProposal(
    proposalId: string,
    opId?: string,
    override?: ApplyProposalOverride,
  ): Promise<string | null> {
    const targetOp = opId ? pendingProposals.find((p) => p.id === proposalId)?.ops.find((o) => o.opId === opId) : null;
    const isDelete = targetOp?.kind === "delete_item";
    const targetItemId = targetOp?.kind === "update_item" ? targetOp.itemId : undefined;
    const afterDeleteSelector = isDelete ? nextFocusAfter(targetOp.itemId) : undefined;
    setProposalBusy(true);
    const res = await api<ApplyProposalResponse>(
      "POST",
      `/api/trips/${trip.id}/proposals/${proposalId}/apply`,
      opId ? { opId, ...(override ? { override } : {}) } : {},
    );
    setProposalBusy(false);
    if (!res.ok) {
      if (!override) toast({ message: res.message });
      return res.message;
    }
    setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
    if (res.data.proposal.status !== "pending") {
      markProposalSettled(proposalId);
    } else if (opId && !res.data.conflicts.some((c) => c.opId === opId)) {
      markProposalSettled(proposalId, opId, false);
    }
    if (res.data.conflicts.length > 0) {
      setProposalConflicts((prev) => {
        const nextIds = new Set(res.data.conflicts.map((c) => c.opId));
        return [...prev.filter((c) => !nextIds.has(c.opId)), ...res.data.conflicts];
      });
      if (override) {
        return res.data.conflicts[0]!.message;
      }
    } else if (opId) {
      setProposalConflicts((prev) => prev.filter((c) => c.opId !== opId));
    }
    if (res.data.appliedItemIds.length > 0 || res.data.conflicts.length === 0) {
      markOwnWrite();
      router.refresh();
      toast({
        message:
          res.data.conflicts.length > 0
            ? `Applied available changes (${res.data.conflicts.length} conflicted with manual edits).`
            : opId
              ? "Proposed change applied."
              : "Proposed changes applied.",
        quiet: true,
      });
    }
    focusAfterProposalAction(isDelete ? undefined : (targetItemId ?? res.data.appliedItemIds[0]), afterDeleteSelector);
    return null;
  }

  // CHAT-4: Dismiss a single proposed op or discard an entire proposal.
  async function dismissProposal(proposalId: string, opId?: string) {
    const targetOp = opId ? pendingProposals.find((p) => p.id === proposalId)?.ops.find((o) => o.opId === opId) : null;
    const targetItemId =
      targetOp && (targetOp.kind === "update_item" || targetOp.kind === "delete_item") ? targetOp.itemId : undefined;
    setProposalBusy(true);
    const res = await api<DismissProposalResponse>(
      "POST",
      `/api/trips/${trip.id}/proposals/${proposalId}/dismiss`,
      opId ? { opId } : {},
    );
    setProposalBusy(false);
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
    markProposalSettled(proposalId, opId);
    if (!opId) {
      const opIds = new Set(res.data.proposal.ops.map((o) => o.opId));
      setProposalConflicts((prev) => prev.filter((c) => !opIds.has(c.opId)));
    }
    markOwnWrite();
    toast({ message: opId ? "Proposal dismissed." : "Proposal discarded.", quiet: true });
    focusAfterProposalAction(targetItemId);
  }

  async function applyAllProposals() {
    const active = pendingProposals.filter((p) => p.status === "pending" && p.ops.some((o) => o.status === "pending"));
    if (active.length === 0) return;
    setProposalBusy(true);
    const allConflicts: ApplyProposalConflict[] = [];
    let appliedAny = false;
    let errorMessage: string | null = null;

    for (const prop of active) {
      const hasOwnerOnly = !canManage && prop.ops.some((o) => o.status === "pending" && o.kind === "set_trip_details");
      const editableOpIds = hasOwnerOnly
        ? prop.ops.filter((o) => o.status === "pending" && o.kind !== "set_trip_details").map((o) => o.opId)
        : null;
      if (editableOpIds && editableOpIds.length === 0) continue;

      const res = await api<ApplyProposalResponse>(
        "POST",
        `/api/trips/${trip.id}/proposals/${prop.id}/apply`,
        editableOpIds ? { opIds: editableOpIds } : {},
      );
      if (!res.ok) {
        errorMessage = res.message;
        continue;
      }
      setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
      if (res.data.proposal.status !== "pending") {
        markProposalSettled(prop.id);
      } else if (editableOpIds) {
        for (const id of editableOpIds) {
          if (!res.data.conflicts.some((c) => c.opId === id)) markProposalSettled(prop.id, id, false);
        }
      }
      if (res.data.conflicts.length > 0) allConflicts.push(...res.data.conflicts);
      if (res.data.appliedItemIds.length > 0 || res.data.conflicts.length === 0) appliedAny = true;
    }

    setProposalBusy(false);
    setProposalConflicts(allConflicts);
    if (appliedAny) {
      markOwnWrite();
      router.refresh();
    }
    if (errorMessage) {
      toast({ message: errorMessage });
    } else if (allConflicts.length > 0) {
      toast({
        message: appliedAny
          ? `Applied available changes; ${allConflicts.length} had conflicts.`
          : "Proposed changes conflicted with manual edits.",
      });
    } else if (appliedAny) {
      toast({ message: "All proposed changes applied.", quiet: true });
    }
    focusAfterProposalAction();
  }

  /** CHAT-11: Apply all applicable ops in one overview group atomically per proposal using `{ opIds }`. */
  async function applyProposalGroup(group: ProposalOverviewGroup) {
    if (group.applicableItems.length === 0) return;
    const byProposal = new Map<string, string[]>();
    for (const item of group.applicableItems) {
      const list = byProposal.get(item.proposalId);
      if (list) list.push(item.opId);
      else byProposal.set(item.proposalId, [item.opId]);
    }
    const groupOpIds = new Set(group.applicableItems.map((i) => i.opId));

    setProposalBusy(true);
    const groupConflicts: ApplyProposalConflict[] = [];
    let appliedAny = false;
    let errorMessage: string | null = null;

    for (const [proposalId, opIds] of byProposal) {
      const res = await api<ApplyProposalResponse>("POST", `/api/trips/${trip.id}/proposals/${proposalId}/apply`, {
        opIds,
      });
      if (!res.ok) {
        errorMessage = res.message;
        continue;
      }
      setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
      if (res.data.proposal.status !== "pending") {
        markProposalSettled(proposalId);
      } else {
        for (const id of opIds) {
          if (!res.data.conflicts.some((c) => c.opId === id)) markProposalSettled(proposalId, id, false);
        }
      }
      if (res.data.conflicts.length > 0) groupConflicts.push(...res.data.conflicts);
      if (res.data.appliedItemIds.length > 0 || res.data.conflicts.length === 0) appliedAny = true;
    }

    setProposalBusy(false);
    setProposalConflicts((prev) => {
      const remaining = prev.filter((c) => !groupOpIds.has(c.opId));
      return groupConflicts.length > 0 ? [...remaining, ...groupConflicts] : remaining;
    });
    if (appliedAny) {
      markOwnWrite();
      router.refresh();
    }
    if (errorMessage) {
      toast({ message: errorMessage });
    } else if (groupConflicts.length > 0) {
      toast({
        message: appliedAny
          ? `Applied available ${group.shortLabel} changes; ${groupConflicts.length} had conflicts.`
          : "Proposed changes conflicted with manual edits.",
      });
    } else if (appliedAny) {
      toast({ message: `Applied ${group.shortLabel} changes.`, quiet: true });
    }
    focusAfterProposalAction();
  }

  /** CHAT-11: Dismiss all ops in one overview group atomically per proposal using `{ opIds }`. */
  async function dismissProposalGroup(group: ProposalOverviewGroup) {
    if (group.items.length === 0) return;
    const byProposal = new Map<string, string[]>();
    for (const item of group.items) {
      const list = byProposal.get(item.proposalId);
      if (list) list.push(item.opId);
      else byProposal.set(item.proposalId, [item.opId]);
    }
    const groupOpIds = new Set(group.items.map((i) => i.opId));

    setProposalBusy(true);
    let dismissedAny = false;
    let errorMessage: string | null = null;
    for (const [proposalId, opIds] of byProposal) {
      const res = await api<DismissProposalResponse>("POST", `/api/trips/${trip.id}/proposals/${proposalId}/dismiss`, {
        opIds,
      });
      if (!res.ok) {
        errorMessage = res.message;
        continue;
      }
      dismissedAny = true;
      setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
      if (res.data.proposal.status !== "pending") {
        markProposalSettled(proposalId);
      } else {
        for (const id of opIds) markProposalSettled(proposalId, id, false);
      }
    }

    setProposalBusy(false);
    if (dismissedAny) {
      setProposalConflicts((prev) => prev.filter((c) => !groupOpIds.has(c.opId)));
      markOwnWrite();
      router.refresh();
    }
    toast({ message: errorMessage ?? `Dismissed ${group.shortLabel} proposals.`, quiet: !errorMessage });
    focusAfterProposalAction();
  }

  async function discardAllProposals() {
    const active = pendingProposals.filter((p) => p.status === "pending" && p.ops.some((o) => o.status === "pending"));
    if (active.length === 0) return;
    setProposalBusy(true);
    let errorMessage: string | null = null;
    for (const prop of active) {
      const res = await api<DismissProposalResponse>("POST", `/api/trips/${trip.id}/proposals/${prop.id}/dismiss`, {});
      if (!res.ok) {
        errorMessage = res.message;
        continue;
      }
      setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
      markProposalSettled(prop.id);
    }
    setProposalBusy(false);
    setProposalConflicts([]);
    markOwnWrite();
    toast({ message: errorMessage ?? "All proposed changes discarded.", quiet: !errorMessage });
    focusAfterProposalAction();
  }

  // CHAT-4: Undo a direct-applied AI change (either deleting a newly created item or restoring previous fields).
  async function undoDirectChange(receipt: DirectChangeReceipt): Promise<boolean> {
    const payload = receipt.undoPayload;
    if (!payload) return false;

    if (payload.kind === "delete_created") {
      const live = itemsRef.current.find((candidate) => candidate.id === receipt.itemId);
      if (live && live.version !== receipt.itemVersion) {
        toast({ message: `"${receipt.title}" was changed manually since the AI added it, so Undo was skipped.` });
        return false;
      }
      const res = await api<void>("DELETE", `/api/trips/${trip.id}/items/${receipt.itemId}`, {
        expectedVersion: receipt.itemVersion,
      });
      if (!res.ok) {
        toast({
          message: res.status === 409 ? "That event was changed since the AI added it." : res.message,
        });
        return false;
      }
      setOptimistic((prev) => {
        const nextUpserts = { ...prev.upserts };
        delete nextUpserts[receipt.itemId];
        return {
          deletes: {
            ...prev.deletes,
            [receipt.itemId]: { version: receipt.itemVersion, inFlight: false },
          },
          upserts: nextUpserts,
        };
      });
      markOwnWrite();
      router.refresh();
      toast({ message: `Undid "${receipt.title}".`, quiet: true });
      return true;
    }

    // Restore previous fields via PATCH /api/trips/${tripId}/items/${itemId}/fields.
    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload.before)) {
      if (VALID_ITEM_FIELDS.has(key)) changes[key] = value;
    }
    const changeKeys = Object.keys(changes);
    if (changeKeys.length === 0) return false;

    let live = itemsRef.current.find((candidate) => candidate.id === receipt.itemId) ?? null;
    if (!live) {
      const detail = await api<TripDetailDTO>("GET", `/api/trips/${trip.id}`);
      if (detail.ok) {
        live = detail.data.items.find((candidate) => candidate.id === receipt.itemId) ?? null;
      }
    }
    if (!live) {
      toast({ message: `"${receipt.title}" is no longer on this trip.` });
      return false;
    }
    if (live.version !== receipt.itemVersion) {
      toast({ message: `"${receipt.title}" was changed manually since the AI edit, so Undo was skipped.` });
      return false;
    }

    const currentInput = itemInputOf(live) as Record<string, unknown>;
    const base: Record<string, unknown> = {};
    for (const key of changeKeys) {
      base[key] = currentInput[key];
    }

    const res = await api<PlanItemDTO>("PATCH", `/api/trips/${trip.id}/items/${receipt.itemId}/fields`, {
      changes,
      base,
    });
    if (!res.ok) {
      toast({ message: res.message });
      return false;
    }
    applySavedItem(res.data);
    panels.acceptSaved(res.data);
    markOwnWrite();
    router.refresh();
    toast({ message: `Undid change to "${receipt.title}".`, quiet: true });
    return true;
  }

  function handleDirectChange(receipt: DirectChangeReceipt) {
    markOwnWrite();
    router.refresh();
    // When the AI chat dock/sheet is open, the green Applied receipt card with inline Undo is already visible in-thread.
    if (effectiveChatOpenRef.current) return;
    toast({
      message: receipt.summary,
      actionLabel: receipt.undoPayload ? "Undo" : undefined,
      onAction: receipt.undoPayload ? () => void undoDirectChange(receipt) : undefined,
    });
  }

  function askAiAboutEvent(item: PlanItemDTO) {
    if (!canEdit || !chatConfigured) return;
    const dayLabel = item.timelineDate
      ? isOutside(trip, item.timelineDate)
        ? fmtDay(item.timelineDate)
        : `Day ${dayNumber(trip, item.timelineDate)}`
      : null;
    setChatContext({ kind: "event", itemId: item.id, title: item.title, date: item.timelineDate, dayLabel });
    if (!effectiveChatOpen) setChatState(true);
    setChatFocusRequest((n) => n + 1);
  }

  function askAiAboutDay(date: string) {
    if (!canEdit || !chatConfigured) return;
    const label = isOutside(trip, date) ? fmtDay(date) : `Day ${dayNumber(trip, date)} · ${fmtDay(date)}`;
    setChatContext({ kind: "day", date, label });
    if (!effectiveChatOpen) setChatState(true);
    setChatFocusRequest((n) => n + 1);
  }

  function fillDayWithAi(date: string) {
    if (!canEdit || !chatConfigured) return;
    const outsideDay = isOutside(trip, date);
    const num = dayNumber(trip, date);
    const label = outsideDay ? fmtDay(date) : `Day ${num} · ${fmtDay(date)}`;
    const dayPromptTitle = outsideDay ? fmtDay(date) : `Day ${num} (${date})`;
    autoPromptSeq.current += 1;
    setChatContext(null);
    if (!effectiveChatOpen) setChatState(true);
    setAutoPrompt({
      id: autoPromptSeq.current,
      text: `Plan ${dayPromptTitle} around my trip destination, budget, and existing stops.`,
      context: { kind: "day", date, label },
    });
  }

  function jumpToSanityWarning(warning: TripSanityWarning) {
    let switchedTab = false;
    if (view !== "itinerary") {
      selectView("itinerary");
      switchedTab = true;
    }
    if (day !== "all" && day !== warning.date && days.includes(warning.date)) {
      selectDay(warning.date, false);
      switchedTab = true;
    }
    const targetItem = warning.itemIds.length > 0 ? (itemById.get(warning.itemIds[0]!) ?? null) : null;
    const scrollToTarget = (attempts = 0) => {
      const selector = targetItem
        ? `[data-timeline] [data-hl="${CSS.escape(targetItem.id)}"]`
        : `[data-day-section="${CSS.escape(warning.date)}"]`;
      const el = root.current?.querySelector<HTMLElement>(selector);
      if (!el) {
        if (attempts < 4) requestAnimationFrame(() => scrollToTarget(attempts + 1));
        return;
      }
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
      if (targetItem) {
        panels.openEvent(targetItem, { trigger: `[data-sanity-jump="${warning.id}"]` });
      }
    };
    if (switchedTab) requestAnimationFrame(() => requestAnimationFrame(() => scrollToTarget()));
    else requestAnimationFrame(() => scrollToTarget());
  }

  function brainstormIdeasWithAi() {
    if (!canEdit || !chatConfigured) return;
    autoPromptSeq.current += 1;
    setChatContext(null);
    if (!effectiveChatOpen) setChatState(true);
    setAutoPrompt({
      id: autoPromptSeq.current,
      text: `Brainstorm 4–6 candidate restaurants, sights, or backup activities for ${trip.destination} that fit this trip and save them to my Ideas shortlist.`,
    });
  }

  function suggestPrepWithAi() {
    if (!canEdit || !chatConfigured) return;
    autoPromptSeq.current += 1;
    setChatContext(null);
    if (!effectiveChatOpen) setChatState(true);
    setAutoPrompt({
      id: autoPromptSeq.current,
      text: `Suggest a tailored packing and pre-trip checklist for ${trip.destination} (${trip.startDate} to ${trip.endDate}) based on my itinerary, avoiding items already on my checklist.`,
    });
  }

  function handleIdeaPromoted(item: PlanItemDTO) {
    applySavedItem(item, true);
    markOwnWrite();
    router.refresh();
    toast({
      message: `Added "${item.title}" to itinerary.`,
      actionLabel: "Open event",
      onAction: () => {
        selectView("itinerary");
        panels.openEvent(item);
      },
      quiet: true,
    });
  }

  async function promoteIdeaAt(idea: TripIdeaDTO, date: string, time: string): Promise<string | null> {
    if (!canEdit) return "You do not have permission to edit this trip.";
    const res = await api<{ item: PlanItemDTO; deletedIdeaId: string }>(
      "POST",
      `/api/trips/${trip.id}/ideas/${idea.id}/promote`,
      {
        localDate: date,
        localTime: time || null,
        bookingStatus: "not_required",
      },
    );
    if (!res.ok) {
      return res.fields[0]?.message ?? res.message;
    }
    setPromotedIdeaIds((prev) => (prev.includes(idea.id) ? prev : [...prev, idea.id]));
    handleIdeaPromoted(res.data.item);
    return null;
  }

  function handleQuickAddOptimistic(tempItem: PlanItemDTO) {
    setOptimistic((prev) => ({
      ...prev,
      upserts: {
        ...prev.upserts,
        [tempItem.id]: {
          item: tempItem,
          minVersion: 0,
          created: true,
          inFlight: true,
        },
      },
    }));
  }

  function handleQuickAddFailed(tempId: string) {
    setOptimistic((prev) => {
      if (!(tempId in prev.upserts)) return prev;
      const nextUpserts = { ...prev.upserts };
      delete nextUpserts[tempId];
      return { ...prev, upserts: nextUpserts };
    });
  }

  function handleQuickAddCreated(saved: PlanItemDTO, tempId?: string) {
    setOptimistic((prev) => {
      const nextDeletes = { ...prev.deletes };
      delete nextDeletes[saved.id];
      const nextUpserts = { ...prev.upserts };
      if (tempId) delete nextUpserts[tempId];
      nextUpserts[saved.id] = {
        item: saved,
        minVersion: saved.version,
        created: true,
        inFlight: false,
      };
      return { deletes: nextDeletes, upserts: nextUpserts };
    });
    markOwnWrite();
    router.refresh();
    toast({
      message: `Added "${saved.title}"${saved.coordinates?.source === "map_link" ? " and pinned on the map" : ""}.`,
      actionLabel: "Open",
      onAction: () => panels.openEvent(saved),
      quiet: true,
    });
  }

  function resolveSortInstantOptimistic(localDate: string | null, localTime: string | null, itemZone: string | null) {
    if (!localDate || !localTime) return null;
    const zone = itemZone ?? trip.timeZone;
    const resolved = resolveLocal(localDate, localTime, zone, null);
    return resolved.ok ? new Date(resolved.epochMs).toISOString() : null;
  }

  async function shiftEventTime(item: PlanItemDTO, deltaMinutes: number) {
    if (!canEdit || item.flightDetails || !item.localDate || !item.localTime) return;
    setMenuFor(null);
    const nextTime = shiftLocalTime(item.localTime, deltaMinutes);
    if (!nextTime) {
      toast({ message: "Can’t shift past midnight on the same day." });
      return;
    }
    const start = whenFields(whenDraftOf(item));
    const next = { ...start, localTime: nextTime, timeDisambiguation: null };
    const optimisticItem: PlanItemDTO = {
      ...item,
      localTime: nextTime,
      timeDisambiguation: null,
      sortInstant: resolveSortInstantOptimistic(item.localDate, nextTime, item.timeZone) ?? item.sortInstant,
      version: item.version + 1,
    };
    const prevUpsert = optimistic.upserts[item.id];
    setOptimistic((prev) => ({
      ...prev,
      upserts: {
        ...prev.upserts,
        [item.id]: {
          item: optimisticItem,
          minVersion: optimisticItem.version,
          created: Boolean(prevUpsert?.created),
          inFlight: true,
        },
      },
    }));

    const res = await saveEventFields(trip.id, item.id, next, start);
    if (!res.ok) {
      setOptimistic((prev) => {
        const nextUpserts = { ...prev.upserts };
        if (prevUpsert) nextUpserts[item.id] = prevUpsert;
        else delete nextUpserts[item.id];
        return { ...prev, upserts: nextUpserts };
      });
      toast({ message: res.message });
      return;
    }
    applySavedItem(res.item);
    if (panels.item?.id === item.id) panels.acceptSaved(res.item);
    markOwnWrite();
    router.refresh();
    toast({
      message: `Shifted "${item.title}" to ${nextTime}.`,
      actionLabel: "Undo",
      onAction: () => {
        void (async () => {
          const cur = itemsRef.current.find((x) => x.id === item.id) ?? res.item;
          const undoRes = await saveEventFields(
            trip.id,
            item.id,
            whenFields(whenDraftOf(item)),
            whenFields(whenDraftOf(cur)),
          );
          if (!undoRes.ok) {
            toast({ message: undoRes.message });
            return;
          }
          applySavedItem(undoRes.item);
          if (panels.item?.id === item.id) panels.acceptSaved(undoRes.item);
          markOwnWrite();
          router.refresh();
          toast({ message: `Restored "${item.title}" to ${item.localTime}.`, quiet: true });
        })();
      },
    });
  }

  async function moveEventToDay(item: PlanItemDTO, targetDate: string | null) {
    if (!canEdit || item.flightDetails || item.localDate === targetDate) return;
    setMenuFor(null);
    const start = whenFields(whenDraftOf(item));
    const nextLocalTime = targetDate ? start.localTime : null;
    const next = {
      ...start,
      localDate: targetDate,
      localTime: nextLocalTime,
      timeDisambiguation: null,
    };
    const optimisticItem: PlanItemDTO = {
      ...item,
      localDate: targetDate,
      timelineDate: targetDate,
      localTime: nextLocalTime,
      timeDisambiguation: null,
      sortInstant: resolveSortInstantOptimistic(targetDate, nextLocalTime, item.timeZone),
      version: item.version + 1,
    };
    const prevUpsert = optimistic.upserts[item.id];
    setOptimistic((prev) => ({
      ...prev,
      upserts: {
        ...prev.upserts,
        [item.id]: {
          item: optimisticItem,
          minVersion: optimisticItem.version,
          created: Boolean(prevUpsert?.created),
          inFlight: true,
        },
      },
    }));

    const res = await saveEventFields(trip.id, item.id, next, start);
    if (!res.ok) {
      setOptimistic((prev) => {
        const nextUpserts = { ...prev.upserts };
        if (prevUpsert) nextUpserts[item.id] = prevUpsert;
        else delete nextUpserts[item.id];
        return { ...prev, upserts: nextUpserts };
      });
      toast({ message: res.message });
      return;
    }
    applySavedItem(res.item);
    if (panels.item?.id === item.id) panels.acceptSaved(res.item);
    markOwnWrite();
    router.refresh();
    const targetLabel = targetDate ? fmtShort(targetDate) : "Undated";
    toast({
      message: `Moved "${item.title}" to ${targetLabel}.`,
      actionLabel: "Undo",
      onAction: () => {
        void (async () => {
          const cur = itemsRef.current.find((x) => x.id === item.id) ?? res.item;
          const undoRes = await saveEventFields(
            trip.id,
            item.id,
            whenFields(whenDraftOf(item)),
            whenFields(whenDraftOf(cur)),
          );
          if (!undoRes.ok) {
            toast({ message: undoRes.message });
            return;
          }
          applySavedItem(undoRes.item);
          if (panels.item?.id === item.id) panels.acceptSaved(undoRes.item);
          markOwnWrite();
          router.refresh();
          toast({
            message: `Moved "${item.title}" back to ${item.localDate ? fmtShort(item.localDate) : "Undated"}.`,
            quiet: true,
          });
        })();
      },
    });
  }

  function askAiToFixWarning(warning: TripSanityWarning) {
    if (!canEdit || !chatConfigured) return;
    const outsideDay = isOutside(trip, warning.date);
    const num = dayNumber(trip, warning.date);
    const label = outsideDay ? fmtDay(warning.date) : `Day ${num} · ${fmtDay(warning.date)}`;
    autoPromptSeq.current += 1;
    setChatContext(null);
    if (!effectiveChatOpen) setChatState(true);
    setAutoPrompt({
      id: autoPromptSeq.current,
      text: `Please help fix this schedule issue on ${label} (${warning.date}): ${warning.title}. ${warning.detail}`,
      context: { kind: "day", date: warning.date, label },
    });
  }

  function handleProposalReceived(proposal: TripProposalDTO) {
    setPendingProposals((prev) => mergeProposalList(prev, proposal));
    setProposalConflicts([]);
  }

  function handleChatCleared() {
    for (const p of pendingProposals) markProposalSettled(p.id);
    setChatMessages([]);
    setPendingProposals([]);
    setProposalConflicts([]);
  }

  function navigateToProposalTarget(
    target: { selector: string; date: string | null; view?: TripView; kind?: string },
    focusAction: boolean,
  ) {
    let switchedTab = false;
    const targetView: TripView = target.view ?? "itinerary";
    if (view !== targetView) {
      selectView(targetView);
      switchedTab = true;
    }
    if (targetView === "itinerary" && target.kind !== "set_trip_details") {
      if (day !== "all" && target.date !== day) {
        selectDay(target.date ?? "all", false);
        switchedTab = true;
      }
    }

    const highlightTarget = (attempts = 0) => {
      const bar = root.current?.querySelector<HTMLElement>("[data-proposal-bar]");
      if (focusAction && bar?.querySelector("[data-proposal-overview]") && attempts < 4) {
        requestAnimationFrame(() => highlightTarget(attempts + 1));
        return;
      }
      const el = root.current?.querySelector<HTMLElement>(target.selector);
      if (!el) {
        if (attempts < 4) requestAnimationFrame(() => highlightTarget(attempts + 1));
        return;
      }
      if (pulsedElRef.current && pulsedElRef.current !== el) {
        pulsedElRef.current.removeAttribute("data-proposal-focus");
      }
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const barIsStickyAbove =
        Boolean(bar) &&
        getComputedStyle(bar!).position === "sticky" &&
        Boolean(bar!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (barIsStickyAbove && bar) {
        const barHeight = bar.getBoundingClientRect().height;
        const barClearance = barHeight + 24;
        const elRect = el.getBoundingClientRect();
        const idealTop = Math.max(barClearance, (window.innerHeight - elRect.height) / 2);
        const targetScrollY = Math.max(0, window.scrollY + elRect.top - idealTop);
        window.scrollTo({ top: targetScrollY, behavior: reduce ? "auto" : "smooth" });
      } else {
        el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
      }
      el.setAttribute("data-proposal-focus", "true");
      pulsedElRef.current = el;
      pulseTimerRef.current = setTimeout(() => {
        el.removeAttribute("data-proposal-focus");
        if (pulsedElRef.current === el) pulsedElRef.current = null;
      }, 1500);
      if (focusAction) {
        const actionEl =
          el.querySelector<HTMLElement>("[data-proposed-apply]:not([disabled]), button:not([disabled])") ?? el;
        actionEl.focus({ preventScroll: true });
      }
    };
    if (switchedTab) {
      requestAnimationFrame(() => requestAnimationFrame(() => highlightTarget()));
    } else {
      requestAnimationFrame(() => highlightTarget());
    }
  }

  function stepToProposal(nextIndex: number) {
    const targets = proposalView.orderedTargets;
    if (targets.length === 0) return;
    const normalized = ((nextIndex % targets.length) + targets.length) % targets.length;
    setProposalStepIndex(normalized);
    navigateToProposalTarget(targets[normalized]!, false);
  }

  function jumpToProposalTarget(item: ProposalOverviewItem) {
    const idx = proposalView.orderedTargets.findIndex((t) => t.opId === item.opId);
    if (idx >= 0) setProposalStepIndex(idx);
    navigateToProposalTarget(item, true);
  }

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    };
  }, []);

  function handleJumpToPlan(closeChat = false) {
    if (!closeChat && proposalView.orderedTargets.length > 0) {
      stepToProposal(0);
      return;
    }
    const url = new URL(window.location.href);
    let urlChanged = false;
    if (closeChat) {
      setChatOpen(false);
      url.searchParams.delete("chat");
      urlChanged = true;
    }
    if (view === "bookings") {
      const nextView = proposalView.orderedTargets[0]?.view ?? "itinerary";
      setView(nextView);
      if (nextView === "itinerary") url.searchParams.delete("view");
      else url.searchParams.set("view", nextView);
      urlChanged = true;
    }
    if (urlChanged) {
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    const focusTarget = (attempts = 0) => {
      const appRoot = document.getElementById("app-root");
      if (appRoot?.inert && attempts < 4) {
        requestAnimationFrame(() => focusTarget(attempts + 1));
        return;
      }
      const target = root.current?.querySelector<HTMLElement>("[data-proposal-bar]");
      if (!target) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
      target.focus();
    };
    requestAnimationFrame(() => focusTarget());
  }

  const ownerOnlyPendingCount = canManage
    ? 0
    : pendingProposals
        .filter((p) => p.status === "pending")
        .flatMap((p) => p.ops)
        .filter((op) => op.status === "pending" && op.kind === "set_trip_details").length;

  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const isWideDesktop = useMediaQuery(WIDE_DESKTOP_QUERY);

  const openPin = (id: string) => {
    const event = items.find((candidate) => candidate.id === id);
    if (event) panels.openEvent(event);
  };

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [kbdEventId, setKbdEventId] = useState<string | null>(null);

  const eventPanelMounted = Boolean((panels.panel?.kind === "event" && panels.item) || panels.panel?.kind === "add");
  const eventPanelOpen = eventPanelMounted && Boolean(panels.panel?.open);
  const eventPresentation: "dock" | "panel" = isWideDesktop || (isDesktop && !effectiveChatOpen) ? "dock" : "panel";
  const eventDocked = eventPanelOpen && eventPresentation === "dock";
  const activeEventId = panels.panel?.kind === "event" && panels.panel.open ? panels.panel.id : null;
  const highlightedEventId = activeEventId ?? kbdEventId;
  const eventModalOpen = eventPanelOpen && !(panels.panel?.kind === "event" && eventDocked);

  const onGlobalKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const isEditableElement = (el: HTMLElement | null) =>
      Boolean(
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable ||
          el.closest('[contenteditable="true"]')),
      );
    const isMac =
      typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

    onGlobalKeyRef.current = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        // Preserve macOS native Ctrl+K kill-to-end-of-line inside editable controls.
        if (!e.metaKey && e.ctrlKey && isMac && isEditableElement(target)) return;
        if (!paletteOpen && document.querySelector("[data-modal]:not([data-command-palette])")) return;
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "j" && e.key !== "k") return;
      if (view !== "itinerary" || paletteOpen || eventModalOpen || shown.length === 0) return;

      if (isEditableElement(target) || target?.closest('[role="dialog"], [role="menu"]')) {
        return;
      }

      const currentId = activeEventId ?? kbdEventId;
      const idx = currentId ? shown.findIndex((item) => item.id === currentId) : -1;
      const delta = e.key === "j" ? 1 : -1;
      const nextIdx = idx === -1 ? (delta > 0 ? 0 : shown.length - 1) : (idx + delta + shown.length) % shown.length;
      const targetItem = shown[nextIdx];
      if (!targetItem) return;

      e.preventDefault();
      setKbdEventId(targetItem.id);
      mapFocus.set(targetItem.coordinates ? { kind: "event", id: targetItem.id } : null);
      const row = root.current?.querySelector<HTMLElement>(`[data-timeline] [data-hl="${CSS.escape(targetItem.id)}"]`);
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      row?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
      if (eventDocked && panels.panel?.kind === "event" && panels.panel.open) {
        panels.go(targetItem);
      } else {
        row?.querySelector<HTMLElement>("[data-details]")?.focus({ preventScroll: true });
      }
    };
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onGlobalKeyRef.current(e);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const timeline = (
    list: PlanItemDTO[],
    numbered: boolean,
    proposedAdditions: ProposedAddition[] = [],
    extra?: { freeWindows?: DayFreeWindow[]; freeWindowDate?: string },
  ) => (
    <Timeline
      items={list}
      numbers={numbered ? numbers : null}
      canEdit={canEdit}
      tripZone={trip.timeZone}
      tripDates={inRange}
      menuFor={menuFor}
      onMenu={setMenuFor}
      onOpen={(i) => panels.openEvent(i)}
      onEdit={(i) => panels.openEvent(i, { focusTitle: true })}
      onReview={(i) => void reviewEvents([i], `[data-menu="${i.id}"]`)}
      onDuplicate={duplicateEvent}
      onDelete={deleteEvent}
      onShiftTime={canEdit ? (i, delta) => void shiftEventTime(i, delta) : undefined}
      onMoveToDay={canEdit ? (i, d) => void moveEventToDay(i, d) : undefined}
      onAskAi={canEdit && chatConfigured ? askAiAboutEvent : undefined}
      freeWindows={extra?.freeWindows}
      freeWindowDate={extra?.freeWindowDate}
      ideas={canEdit ? liveIdeas : undefined}
      onPromoteIdeaAt={canEdit ? promoteIdeaAt : undefined}
      activeEventId={highlightedEventId}
      proposedAdditions={proposedAdditions}
      editsByItemId={canEdit ? proposalView.editsByItemId : undefined}
      deletesByItemId={canEdit ? proposalView.deletesByItemId : undefined}
      proposalBusy={proposalBusy}
      isSharedTrip={isSharedTrip}
      recentCurrencies={data.recentCurrencies}
      defaultCurrency={defaultCurrency}
      onApplyProposalOp={canEdit ? (pid, oid, ov) => applyProposal(pid, oid, ov) : undefined}
      onDismissProposalOp={canEdit ? (pid, oid) => void dismissProposal(pid, oid) : undefined}
    />
  );

  const proposalBarNode =
    canEdit && (proposalView.pendingCount > 0 || proposalConflicts.length > 0) ? (
      <ProposalBar
        pendingCount={proposalView.pendingCount}
        counts={proposalView.counts}
        overviewGroups={proposalView.overviewGroups}
        summaries={proposalView.summaries}
        busy={proposalBusy}
        conflicts={proposalConflicts}
        ownerOnlyCount={ownerOnlyPendingCount}
        isSharedTrip={isSharedTrip}
        hasEmailEvidence={proposalView.hasEmailEvidence}
        stepIndex={proposalStepIndex}
        stepTotal={proposalView.orderedTargets.length}
        onStepPrev={() => stepToProposal(proposalStepIndex - 1)}
        onStepNext={() => stepToProposal(proposalStepIndex + 1)}
        onJumpToTarget={jumpToProposalTarget}
        onApplyGroup={(group) => void applyProposalGroup(group)}
        onDismissGroup={(group) => void dismissProposalGroup(group)}
        onApplyAll={() => void applyAllProposals()}
        onDiscardAll={() => void discardAllProposals()}
        onDismissConflicts={() => setProposalConflicts([])}
      />
    ) : null;

  return (
    <div
      className={styles.wrap}
      ref={root}
      style={dockWidth ? ({ "--ai-dock-w": `${dockWidth}px` } as React.CSSProperties) : undefined}
      data-chat-open={effectiveChatOpen ? "true" : undefined}
      data-event-dock={eventDocked ? "true" : undefined}
    >
      <div className={styles.planPane}>
        <article className={styles.trip}>
          <div className={styles.hero} data-view={view}>
            <div className={styles.heading}>
              <TripHeader
                trip={trip}
                canEdit={canEdit}
                canManage={canManage}
                canCreateTrips={canCreateTrips}
                compact={view !== "itinerary"}
                activeDay={day}
                items={items}
                onOpenEvent={(i) => panels.openEvent(i, { trigger: "[data-up-next]" })}
                onAdd={() => panels.openAdd(all ? "" : day, "[data-add-top]")}
                onEdit={() => panels.openTrip("details", "[data-edit-trip]")}
                onShare={() => panels.openShare("[data-share-trip]")}
                onCopyRecommendations={() => void handleCopyRecommendations()}
                onDuplicatePlaces={canCreateTrips ? () => setDuplicateOpen(true) : undefined}
                chatOpen={effectiveChatOpen}
                pendingProposalCount={canEdit ? proposalView.pendingCount : 0}
                aiRunning={canEdit && Boolean(activeAiRun)}
                aiRunDetail={canEdit ? (activeAiRun?.currentDetail ?? null) : null}
                onToggleChat={canEdit ? () => setChatState(!effectiveChatOpen) : undefined}
                onOpenPalette={() => setPaletteOpen(true)}
              />
              {canManage && proposalView.tripDetailOp ? (
                <TripProposalBanner
                  trip={trip}
                  proposalId={proposalView.tripDetailOp.proposalId}
                  op={proposalView.tripDetailOp.op}
                  busy={proposalBusy}
                  recentCurrencies={data.recentCurrencies}
                  onApply={(pid, oid, ov) => applyProposal(pid, oid, ov)}
                  onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
                />
              ) : null}
            </div>
            <div className={styles.sectionNav}>
              <TripViewNav
                selected={view}
                toBook={toBook.length}
                overdue={overdueCount}
                ideasCount={liveIdeas.length}
                packedCount={packedCount}
                totalChecklist={totalChecklist}
                onSelect={selectView}
              />
              {view === "itinerary" ? <TripHighlights data={liveData} /> : null}
            </div>
            {view === "itinerary" && sanityWarnings.length > 0 ? (
              <SanityChecks
                tripId={trip.id}
                warnings={sanityWarnings}
                canEdit={canEdit}
                aiConfigured={chatConfigured}
                onJumpToWarning={jumpToSanityWarning}
                onAskAiToFix={canEdit && chatConfigured ? askAiToFixWarning : undefined}
              />
            ) : null}
          </div>
          {view === "bookings" ? (
            <BookingList
              trip={trip}
              items={items}
              canEdit={canEdit}
              recentCurrencies={data.recentCurrencies}
              defaultCurrency={defaultCurrency}
              members={data.members}
              currentUserId={data.currentUserId}
              onOpen={(i) => panels.openEvent(i, { trigger: `[data-task-open="${i.id}"]` })}
            />
          ) : view === "ideas" ? (
            <>
              {proposalBarNode}
              {canEdit ? (
                <PrepIdeaProposals
                  trip={trip}
                  checklistOps={[]}
                  ideaOps={proposalView.ideaOps}
                  promoteIdeaOps={proposalView.promoteIdeaOps}
                  busy={proposalBusy}
                  onApply={(pid, oid) => void applyProposal(pid, oid)}
                  onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
                />
              ) : null}
              <IdeasView
                trip={trip}
                ideas={liveIdeas}
                canEdit={canEdit}
                aiConfigured={chatConfigured}
                defaultCurrency={defaultCurrency}
                recentCurrencies={data.recentCurrencies}
                onBrainstormWithAi={canEdit && chatConfigured ? brainstormIdeasWithAi : undefined}
                onPromoted={handleIdeaPromoted}
              />
            </>
          ) : view === "prep" ? (
            <>
              {proposalBarNode}
              {canEdit ? (
                <PrepIdeaProposals
                  trip={trip}
                  checklistOps={proposalView.checklistOps}
                  ideaOps={[]}
                  promoteIdeaOps={[]}
                  busy={proposalBusy}
                  onApply={(pid, oid) => void applyProposal(pid, oid)}
                  onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
                />
              ) : null}
              <PrepView
                trip={trip}
                items={checklist}
                canEdit={canEdit}
                aiConfigured={chatConfigured}
                onSuggestWithAi={canEdit && chatConfigured ? suggestPrepWithAi : undefined}
              />
            </>
          ) : (
            <>
              {proposalBarNode}
              {canEdit ? (
                <PrepIdeaProposals
                  trip={trip}
                  checklistOps={proposalView.checklistOps}
                  ideaOps={proposalView.ideaOps}
                  promoteIdeaOps={proposalView.promoteIdeaOps}
                  busy={proposalBusy}
                  onApply={(pid, oid) => void applyProposal(pid, oid)}
                  onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
                />
              ) : null}
              {canEdit && drafts.length ? (
                <DraftsNote
                  count={drafts.length}
                  busy={reviewing}
                  compact={proposalView.pendingCount > 0}
                  onReviewAll={() => void reviewEvents(drafts)}
                />
              ) : null}
              <DayKeys
                trip={liveTrip}
                days={days}
                byDate={byDate}
                eventCount={items.length}
                pinCount={allStops.length}
                selected={day}
                onSelect={selectDay}
                proposedByDate={canEdit ? proposalView.pendingCountByDate : undefined}
                totalProposedCount={canEdit ? proposalView.pendingCount : 0}
              />

              <div id="trip-panel" role="tabpanel" aria-labelledby={`tab-${day}`} className={styles.grid}>
                <div className={styles.mainColumn}>
                  <div className={styles.main} ref={mainRef}>
                    {liveTrip.status === "ongoing" && day === liveToday ? (
                      <TodayFocusCard
                        trip={trip}
                        items={items}
                        lodgingNights={lodgingByNight.get(liveToday) ?? []}
                        lodgingByNight={lodgingByNight}
                        onOpenEvent={(i) => panels.openEvent(i, { trigger: "[data-today-focus]" })}
                        onOpenLodging={(itemId) => {
                          const found = itemById.get(itemId);
                          if (found) panels.openEvent(found, { trigger: "[data-today-stay]" });
                        }}
                      />
                    ) : null}
                    {(all ? days : [day]).map((d) => {
                      const list = byDate.get(d) ?? [];
                      const timed = list.filter((i) => i.sortInstant);
                      const unscheduled = list.filter((i) => !i.sortInstant);
                      const dayAdditions = canEdit ? (proposalView.additionsByDate.get(d) ?? []) : [];
                      const { timed: proposedTimed, unscheduled: proposedUnscheduled } =
                        splitProposedAdditions(dayAdditions);
                      const hasTimed = timed.length > 0 || proposedTimed.length > 0;
                      const hasUnscheduled = unscheduled.length > 0 || proposedUnscheduled.length > 0;
                      const dayProposedCount = canEdit ? (proposalView.pendingCountByDate.get(d) ?? 0) : 0;
                      const outside = isOutside(trip, d);
                      const continuingLodging = continuingLodgingForDate(lodgingByNight, d);
                      const dayNote = dayNotes[d] ?? null;
                      const dayFreeWindows = computeDayFreeWindows(timed);
                      return (
                        <DaySection
                          key={d}
                          title={fmtDay(d)}
                          meta={
                            <>
                              {outside
                                ? "Outside trip dates"
                                : `Day ${pad2(dayNumber(trip, d))} of ${pad2(inRange.length)}`}
                              {d === liveToday ? <TodayMark /> : null}
                            </>
                          }
                          outside={outside}
                          empty={!hasTimed && !hasUnscheduled}
                          dayNote={dayNote}
                          tripId={trip.id}
                          tripZone={trip.timeZone}
                          date={d}
                          canEditDayNote={canEdit}
                          onDayNoteSaved={() => router.refresh()}
                          continuingLodging={continuingLodging}
                          onOpenLodging={(itemId) => {
                            const found = itemById.get(itemId);
                            if (found) panels.openEvent(found, { trigger: `[data-stay-item="${itemId}"]` });
                          }}
                          proposedCount={dayProposedCount}
                          onAdd={canEdit ? () => panels.openAdd(d, `[data-add-day="${d}"]`) : undefined}
                          onQuickAddOptimistic={canEdit ? handleQuickAddOptimistic : undefined}
                          onQuickAddCreated={canEdit ? handleQuickAddCreated : undefined}
                          onQuickAddFailed={canEdit ? handleQuickAddFailed : undefined}
                          onQuickAddFullDetails={
                            canEdit
                              ? (prefill) => panels.openAdd(d, `[data-quick-add="${d}"]`, undefined, prefill)
                              : undefined
                          }
                          onFillWithAi={
                            canEdit && chatConfigured && !hasTimed && !hasUnscheduled
                              ? () => fillDayWithAi(d)
                              : undefined
                          }
                          onAskDayAi={
                            canEdit && chatConfigured && (hasTimed || hasUnscheduled)
                              ? () => askAiAboutDay(d)
                              : undefined
                          }
                          addKey={d}
                          highlightDay={d}
                        >
                          {hasTimed || hasUnscheduled ? (
                            <>
                              {hasTimed
                                ? timeline(timed, true, proposedTimed, {
                                    freeWindows: dayFreeWindows,
                                    freeWindowDate: d,
                                  })
                                : null}
                              {hasUnscheduled ? (
                                <>
                                  <SubHeading>Unscheduled</SubHeading>
                                  {timeline(unscheduled, true, proposedUnscheduled)}
                                </>
                              ) : null}
                            </>
                          ) : (
                            <p className="note">Nothing planned.</p>
                          )}
                        </DaySection>
                      );
                    })}
                    {all &&
                    (undatedFlights.length > 0 || (canEdit && proposalView.undatedFlightAdditions.length > 0)) ? (
                      <DaySection
                        title="Undated flights"
                        meta="No departure date yet"
                        note="Flights still to be scheduled. Edit one to add a planned date or its times."
                        proposedCount={canEdit ? proposalView.undatedFlightAdditions.length : 0}
                      >
                        {timeline(undatedFlights, false, canEdit ? proposalView.undatedFlightAdditions : [])}
                      </DaySection>
                    ) : null}
                    {all && (undated.length > 0 || (canEdit && proposalView.undatedOtherAdditions.length > 0)) ? (
                      <DaySection
                        title="Undated"
                        meta="No date yet"
                        note="These events have no date. Edit one to place it on a day."
                        proposedCount={canEdit ? proposalView.undatedOtherAdditions.length : 0}
                      >
                        {timeline(undated, false, canEdit ? proposalView.undatedOtherAdditions : [])}
                      </DaySection>
                    ) : null}
                    {canEdit && recentlyDeleted.length ? (
                      <RecentlyDeleted items={recentlyDeleted} onRestore={restoreEvent} />
                    ) : null}
                  </div>
                  <CostsSection
                    data={liveData}
                    canManage={canManage}
                    canEdit={canEdit}
                    defaultCurrency={defaultCurrency}
                    onSetBudget={() => panels.openTrip("budget", "[data-set-budget]")}
                    onExchangeRatesChanged={(nextRates) => {
                      setExchangeRates(nextRates);
                      markOwnWrite();
                      router.refresh();
                    }}
                    onExpensesChanged={(nextExpenses) => {
                      setExpenses(nextExpenses);
                      markOwnWrite();
                      router.refresh();
                    }}
                  />
                </div>
                <MapPanel
                  key={day}
                  day={day}
                  stops={stops}
                  items={all ? items : undefined}
                  focus={mapFocus}
                  onPin={openPin}
                  mapsKey={mapsKey}
                  vectorTileUrl={vectorTileUrl}
                  vectorGlyphsUrl={vectorGlyphsUrl}
                  onRoutedDriveMinutes={handleRoutedDriveMinutes}
                />
              </div>
            </>
          )}
        </article>
      </div>

      {eventPanelMounted && panels.panel ? (
        <EventPanel
          trip={trip}
          item={panels.panel.kind === "event" ? panels.item : null}
          defaultDate={panels.panel.kind === "add" ? panels.panel.date : ""}
          addPrefill={panels.panel.kind === "add" ? (panels.panel.prefill ?? null) : null}
          open={panels.panel.open}
          gone={panels.gone}
          canEdit={canEdit}
          placeLookup={placeLookup}
          num={panels.item && panels.panel.kind === "event" ? (numbers.get(panels.item.id) ?? null) : null}
          mapsKey={mapsKey}
          fallbackCenter={fallbackPinCenter(
            items,
            panels.panel.kind === "event"
              ? panels.item?.timelineDate
              : panels.panel.kind === "add"
                ? panels.panel.date
                : day,
            trip.atlasLocation,
          )}
          vectorTileUrl={vectorTileUrl}
          vectorGlyphsUrl={vectorGlyphsUrl}
          defaultCurrency={defaultCurrency}
          recentCurrencies={data.recentCurrencies}
          members={data.members}
          currentUserId={data.currentUserId}
          focusTitle={panels.panel.kind === "event" && panels.panel.focusTitle}
          presentation={eventPresentation}
          className={eventPresentation === "dock" ? styles.eventDock : undefined}
          triggerSelector={panels.panel.trigger ?? undefined}
          prev={panels.previous}
          next={panels.next}
          guardRef={panels.guard}
          onGo={(event) => panels.go(event)}
          onClose={() => void panels.close()}
          onExited={panels.exited}
          onSaved={(saved) => {
            applySavedItem(saved);
            panels.acceptSaved(saved);
            markOwnWrite();
            router.refresh();
          }}
          onCreated={(saved) => {
            applySavedItem(saved, true);
            panels.created(saved);
            markOwnWrite();
            router.refresh();
            toast({
              message: `Event added${saved.coordinates?.source === "map_link" ? " and pinned on the map" : saved.mapUrl && !saved.coordinates ? ". The map link has no coordinates the app can read, so it is not on the map" : ""}.`,
              quiet: true,
            });
          }}
          onNotesSaved={(saved) => {
            applySavedItem(saved);
            panels.acceptSaved(saved);
            markOwnWrite();
            router.refresh();
          }}
          onDuplicate={(i) => void duplicateEvent(i, true)}
          onDelete={(i) => void panels.close().then(() => deleteEvent(i))}
          onAskAi={canEdit && chatConfigured ? askAiAboutEvent : undefined}
          onReview={canEdit ? async (i, reviewed) => (await review([i], reviewed))?.[0] ?? null : undefined}
        />
      ) : null}

      {canEdit ? (
        <TripChatDock
          open={effectiveChatOpen}
          tripId={trip.id}
          tripTitle={trip.title}
          messages={chatMessages}
          onMessagesChange={setChatMessages}
          pendingProposals={pendingProposals}
          liveItemVersions={liveItemVersions}
          aiConfigured={chatConfigured}
          gmailStatus={gmailStatus}
          onGmailExpired={() => setGmailStatus("expired")}
          hasItems={items.length > 0}
          pendingProposalCount={proposalView.pendingCount}
          loading={chatLoading}
          activeRun={activeAiRun}
          onActiveRunChange={setActiveAiRun}
          onRunCancelled={() => {
            cancelledByThisTabRef.current = true;
          }}
          onRefreshTrip={() => router.refresh()}
          hasEventDock={eventDocked}
          chatContext={chatContext}
          onClearContext={() => setChatContext(null)}
          autoPrompt={autoPrompt}
          focusRequest={chatFocusRequest}
          onDockWidthChange={setDockWidth}
          onDirectChange={handleDirectChange}
          onProposal={handleProposalReceived}
          onUndoDirectChange={undoDirectChange}
          onCleared={handleChatCleared}
          onClose={() => setChatState(false)}
          onJumpToPlan={handleJumpToPlan}
        />
      ) : null}

      {canEdit && view === "itinerary" && proposalView.pendingCount === 0 && panels.panel?.kind !== "add" ? (
        <AddFab onClick={() => panels.openAdd(all ? "" : day, "[data-fab]")} />
      ) : null}
      {panels.panel?.kind === "share" && canManage ? (
        <ShareDialog
          trip={trip}
          canEmail={canEmail}
          open={panels.panel.open}
          triggerSelector={panels.panel.trigger}
          guardRef={panels.guard}
          onClose={() => void panels.close()}
          onExited={panels.exited}
        />
      ) : null}
      {panels.panel?.kind === "trip" && canManage ? (
        <TripDetails
          trip={trip}
          itemDates={items.map((i) => i.timelineDate).filter((d): d is string => !!d)}
          recentCurrencies={data.recentCurrencies}
          fallbackCenter={
            allStops[0]
              ? { latitude: allStops[0].lat, longitude: allStops[0].lon }
              : fallbackPinCenter(items, null, null)
          }
          vectorTileUrl={vectorTileUrl}
          vectorGlyphsUrl={vectorGlyphsUrl}
          open={panels.panel.open}
          focus={panels.panel.focus}
          triggerSelector={panels.panel.trigger}
          guardRef={panels.guard}
          onClose={() => void panels.close()}
          onExited={panels.exited}
        />
      ) : null}
      <CommandPalette
        open={paletteOpen}
        trip={trip}
        days={days}
        dayNotes={dayNotes}
        items={items}
        ideas={liveIdeas}
        canEdit={canEdit}
        canCreateTrips={canCreateTrips}
        aiConfigured={chatConfigured}
        onClose={() => setPaletteOpen(false)}
        onSelectView={selectView}
        onSelectDay={(d) => selectDay(d, false)}
        onOpenEvent={(i) => panels.openEvent(i)}
        onAddEvent={() => panels.openAdd(all ? "" : day, "[data-add-top]")}
        onToggleChat={() => setChatState(!effectiveChatOpen)}
        onCopyRecommendations={() => void handleCopyRecommendations()}
        onDuplicatePlaces={canCreateTrips ? () => setDuplicateOpen(true) : undefined}
      />
      {canCreateTrips && duplicateOpen ? (
        <DuplicatePlacesDialog
          trip={trip}
          items={items}
          ideas={liveIdeas}
          triggerSelector="[data-export-trip]"
          onClose={() => setDuplicateOpen(false)}
        />
      ) : null}
    </div>
  );
}

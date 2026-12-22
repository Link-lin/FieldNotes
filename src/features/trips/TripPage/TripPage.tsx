"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  proposalPreviewTitles,
  type ActiveAiRunDTO,
  type ApplyProposalConflict,
  type ApplyProposalOverride,
  type ApplyProposalResponse,
  type DirectChangeReceipt,
  type DismissProposalResponse,
  type ProposalSummaryDTO,
  type TripChatMessageDTO,
  type TripChatStateDTO,
  type TripProposalDTO,
} from "@/shared/ai-chat";
import type {
  ChecklistItemDTO,
  GmailBannerStatus,
  GmailConnectionState,
  MoneyDTO,
  PlanItemDTO,
  TripDetailDTO,
  TripExpenseDTO,
  TripIdeaDTO,
  TripSummaryDTO,
} from "@/shared/dto";
import { ITEM_FIELDS, itemInputOf } from "@/shared/fields";
import { useToast } from "@/components/ui/Toast/Toast";
import { TripDetails } from "@/features/trips/TripDetails/TripDetails";
import { newDeviceId } from "@/lib/device-id";
import { api, lastWriteAt, markOwnWrite } from "@/lib/api";
import { useMediaQuery } from "@/lib/client-value";
import { copyToClipboard } from "@/lib/clipboard";
import { focusById, focusSoon, scrollBehavior, updateUrlParams } from "@/lib/dom";
import { clearEventReturn } from "@/lib/event-return";
import { fmtDay, fmtShort, fmtWeekday, plural } from "@/lib/format";
import { isSavedCopy, useOnline } from "@/lib/connection";
import { saveTrip } from "@/lib/offline/save";
import type { Entry } from "@/lib/outbox";
import { onOutbox, outbox, useOutbox } from "@/lib/outbox-client";
import { applyOutbox, itemFromInput, promotedItem } from "@/lib/outbox-view";
import { UnsentContext } from "@/lib/unsent";
import { useGmailBannerToast } from "@/lib/use-action";
import { useLiveRevision } from "@/lib/use-live-revision";
import { isAiDraft } from "@/shared/drafts";
import { needsBooking } from "@/shared/outcome";
import type { ItemInput } from "@/shared/schemas";
import { formatCleanRecommendations } from "@/shared/recommendations";
import { tripRevision } from "@/shared/revision";
import { buildLiveDay } from "@/shared/live-day";
import { hoursPlace } from "@/shared/opening-hours";
import { canEdit as mayEdit, canManage as mayManage } from "@/shared/roles";
import { dateInZone } from "@/shared/time";
import { rainOn, swapForWeather, type DrierDay, type RainKind } from "@/shared/weather";
import {
  computeDayFreeWindows,
  computeLodgingByNight,
  computeTripSanityChecks,
  continuingLodgingForDate,
  type DayFreeWindow,
  type TripSanityWarning,
} from "@/shared/trip-insights";
import type { AiAutoPrompt, AiChatContext } from "../AiChatPanel/AiChatPanel";
import { useEventChanges } from "../event-changes";
import { TripStoryCard } from "../live-day/TripStoryCard";
import { SwapDays } from "./SwapDays/SwapDays";
import { useForecast, wantedPlaces } from "../weather/use-forecast";
import { OpenMeteo } from "../weather/WeatherLine";
import { cardWeather, dayHeading } from "../weather/words";
import { AskBar } from "./AskBar/AskBar";
import { EmptyTrip } from "./EmptyTrip/EmptyTrip";
import { SidePlace } from "./SidePlace/SidePlace";
import { useAttention } from "./AttentionLine/AttentionLine";
import { useDismissedChecks } from "./AttentionLine/dismissed-checks";
import { BookingList } from "./BookingList/BookingList";
import { CommandPalette } from "./CommandPalette/CommandPalette";
import { CostsSection } from "./CostsSection/CostsSection";
import { DaySection, SubHeading } from "./DaySection/DaySection";
import { DayStrip } from "./DayStrip/DayStrip";
import { DuplicatePlacesDialog } from "./DuplicatePlacesDialog/DuplicatePlacesDialog";
import { EventPanel } from "../EventPanel/EventPanel";
import { IdeasView } from "./IdeasView/IdeasView";
import { MapPanel } from "./MapPanel/MapPanel";
import { createMapFocus } from "./MapPanel/map-focus";
import { pointing } from "./MapPanel/pointing";
import { PrepIdeaProposals } from "./PrepIdeaProposals/PrepIdeaProposals";
import { PrepView } from "./PrepView/PrepView";
import { ProposalBar } from "./ProposalBar/ProposalBar";
import { RecentlyDeleted } from "./RecentlyDeleted/RecentlyDeleted";
import { ShareDialog } from "./ShareDialog/ShareDialog";
import { daySun, sunPlace } from "@/shared/day-sun";
import { Timeline } from "./Timeline/Timeline";
import { CommandAnswer } from "../live-day/CommandAnswer";
import { SkyCard, skyCardState } from "../live-day/SkyCard";
import { useLiveDay } from "../live-day/use-live-day";
import { useTripKeys } from "./use-trip-keys";
import { useRowFlip } from "../live-day/use-row-flip";
import { TripChatDock } from "./TripChatDock/TripChatDock";
import { TripHeader } from "./TripHeader/TripHeader";
import { TripHighlights } from "./TripHighlights/TripHighlights";
import { TripProposalBanner } from "./TripProposalBanner/TripProposalBanner";
import { TripViewNav, type TripView } from "./TripViewNav/TripViewNav";
import { dayNumber, dayTag, fallbackPinCenter, isOutside, tripDays, tripStops, withDayStayAnchor } from "../trip-days";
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
  applyProposalItemsToOptimistic,
  dropOptimisticUpsert,
  EMPTY_OPTIMISTIC,
  filterSettledProposals,
  hasOptimisticEntries,
  mergeNavSearch,
  mergeOptimisticItems,
  mergeTripSummary,
  opSettlementKey,
  pruneResolvedOptimistic,
  reconcileClearOverdue,
  reconcileAddedItem,
  reconcilePendingTemps,
  rollbackOptimisticClearOverdue,
  rollbackReviewUpserts,
  setOptimisticDelete,
  startOptimisticClearOverdue,
  upsertOptimistic,
  withLiveTripData,
  type OptimisticState,
} from "./trip-page-state";
import { useTripPanels } from "./useTripPanels";

const [LIT, OWN_CHANGE_MS, FRESH_MS] = ["data-lit", 2500, 2400];
const VALID_ITEM_FIELDS = new Set<string>(ITEM_FIELDS);
const DESKTOP_QUERY = "(min-width: 1061px)";

function mergeProposalList(list: TripProposalDTO[], updated: TripProposalDTO): TripProposalDTO[] {
  const pending = updated.status === "pending" && updated.ops.some((op) => op.status === "pending");
  const rest = list.filter((p) => p.id !== updated.id);
  return pending ? [...rest, updated] : rest;
}

function toProposalSummary(proposal: TripProposalDTO, prev?: ProposalSummaryDTO): ProposalSummaryDTO {
  const { previewTitles, totalCount } = proposalPreviewTitles(proposal.ops);
  return {
    status: proposal.status,
    summary: proposal.summary,
    previewTitles: prev?.previewTitles.length ? prev.previewTitles : previewTitles,
    totalCount: prev?.totalCount ?? totalCount,
  };
}

function groupByProposal(
  items: Array<{ proposalId: string; opId: string }>,
): Array<{ proposalId: string; opIds: string[] }> {
  const grouped = new Map<string, string[]>();
  for (const { proposalId, opId } of items) {
    const list = grouped.get(proposalId);
    if (list) list.push(opId);
    else grouped.set(proposalId, [opId]);
  }
  return [...grouped].map(([proposalId, opIds]) => ({ proposalId, opIds }));
}

function scheduleAfterSwitch(switchedTab: boolean, fn: () => void) {
  if (switchedTab) requestAnimationFrame(() => requestAnimationFrame(fn));
  else requestAnimationFrame(fn);
}

/** Keeps client state synced when an updated SSR prop identity arrives (render-time sync pattern). */
function useSynced<T>(prop: T, map?: (p: T, cur?: T) => T): [T, React.Dispatch<React.SetStateAction<T>>];
function useSynced<S, P>(prop: P, map: (p: P, cur?: S) => S): [S, React.Dispatch<React.SetStateAction<S>>];
function useSynced<S, P = S>(
  prop: P,
  map: (p: P, cur?: S) => S = (p) => p as unknown as S,
): [S, React.Dispatch<React.SetStateAction<S>>] {
  const [prev, setPrev] = useState(prop);
  const [val, setVal] = useState<S>(() => map(prop));
  if (prop !== prev) {
    setPrev(prop);
    setVal(map(prop, val));
  }
  return [val, setVal];
}

/**
 * A trip on its own page (TRIP-1 to TRIP-10, CHAT-2, CHAT-4): header, highlights, day tabs,
 * timeline and map, costs, bookings, globe location, expandable AI chat dock, and on-trip proposals.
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
  weatherOn = false,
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
  /** Whether this installation shows weather at all (TRIP-20). */
  weatherOn?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [trip, setTrip] = useSynced(data.trip);
  const [dayNotes, setDayNotes] = useSynced(data.dayNotes);
  const [baseChecklist, setChecklist] = useSynced(data.checklist, (next, cur) =>
    reconcilePendingTemps(next, cur ?? [], "opt-prep-"),
  );
  const [baseIdeas, setIdeas] = useSynced(data.ideas);
  const { nowMs, liveToday, liveTrip } = useLiveTripToday(trip);
  const [canEdit, canManage] = [mayEdit(trip.role), mayManage(trip.role)];
  const [duplicateOpen, setDuplicateOpen] = useState(false);

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      router.refresh();
    }, 250);
  }, [router]);
  useEffect(
    () => () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    },
    [],
  );

  const [prevDataItems, setPrevDataItems] = useState(data.items);
  const [optimistic, setOptimistic] = useState<OptimisticState>(EMPTY_OPTIMISTIC);
  if (data.items !== prevDataItems) {
    setPrevDataItems(data.items);
    if (hasOptimisticEntries(optimistic)) setOptimistic((prev) => pruneResolvedOptimistic(prev, data.items));
  }
  const [exchangeRates, setExchangeRates] = useSynced(data.exchangeRates);
  const [baseExpenses, setExpenses] = useSynced(data.expenses);

  // What waits to be sent is laid over what the server sent (TRIP-13).
  const entries = useOutbox();
  const {
    items,
    ideas,
    checklist,
    expenses,
    unsent: unsentIds,
    held,
  } = useMemo(() => {
    const view = applyOutbox(
      data,
      {
        items: mergeOptimisticItems(data.items, optimistic),
        ideas: baseIdeas,
        checklist: baseChecklist,
        expenses: baseExpenses,
      },
      entries,
    );
    return { ...view, items: view.items.filter((i) => !(i.id in optimistic.deletes)) };
  }, [data, optimistic, baseIdeas, baseChecklist, baseExpenses, entries]);
  const unsent = useMemo(() => ({ ids: unsentIds, held }), [unsentIds, held]);
  const liveData = useMemo<TripDetailDTO>(
    () => withLiveTripData(data, items, exchangeRates, expenses, trip),
    [data, items, exchangeRates, expenses, trip],
  );
  const changes = useEventChanges(trip);
  const [swap, setSwap] = useState<{ from: string; with?: string } | null>(null);

  // Saved again whenever what is shown is newer, so the copy on the device is what was last seen.
  useEffect(() => {
    if (!online) return;
    const timer = setTimeout(() => void saveTrip(trip.id, data.readAt), 1500);
    return () => clearTimeout(timer);
  }, [online, trip.id, data.readAt]);

  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const applySavedItem = (saved: PlanItemDTO, created = false) =>
    setOptimistic((prev) => upsertOptimistic(prev, saved, { created }));

  const applyTripSummary = useCallback(
    (summary: TripSummaryDTO, extra?: { budget?: MoneyDTO | null; immediateRefresh?: boolean }) => {
      setTrip((prev) =>
        mergeTripSummary(prev, summary, extra && "budget" in extra ? (extra.budget ?? null) : undefined),
      );
      markOwnWrite();
      if (extra?.immediateRefresh) router.refresh();
      else scheduleRefresh();
    },
    [setTrip, router, scheduleRefresh],
  );

  async function handleCopyRecommendations() {
    const copied = await copyToClipboard(formatCleanRecommendations(trip, items, ideas));
    toast(
      copied
        ? { message: "Copied clean recommendations (no dates, prices, or booking refs).", quiet: true }
        : { message: "Couldn’t access the clipboard. Try Print / Save PDF instead." },
    );
  }

  useLiveRevision(`/api/trips/${trip.id}/revision`, tripRevision(trip));

  const askedLookupRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!canEdit || !placeLookup || !online) return;
    const dest = trip.destination.trim();
    const unpinned = data.items
      .filter((item) => item.type !== "flight" && Boolean(item.location?.trim()) && !item.mapUrl && !item.coordinates)
      .map((item) => `${trip.id}:${item.id}:${item.location!.trim()}:${dest}`);
    // Only the server knows which hours it has and how old they are: it is asked once for each place in the plan.
    const placed = data.items.flatMap((item) => {
      const place = hoursPlace(item);
      return place ? [`${trip.id}:${item.id}:${place.key}`] : [];
    });
    const asking = [...unpinned, ...placed].filter((key) => !askedLookupRef.current.has(key));
    if (asking.length === 0) return;
    for (const key of asking) askedLookupRef.current.add(key);
    void fetch(`/api/trips/${trip.id}/place-lookups`, { method: "POST", credentials: "same-origin" }).catch(() => {});
  }, [canEdit, placeLookup, online, trip.id, trip.destination, data.items]);

  const [chatOpen, setChatOpen] = useState(canEdit && initialChatOpen);
  const [chatMessages, setChatMessages] = useState<TripChatMessageDTO[]>([]);
  const [pendingProposalsState, setPendingProposals] = useSynced(data.pendingProposals, (list) =>
    canEdit ? list : [],
  );
  const [settledProposals, setSettledProposals] = useState<{ proposalIds: string[]; opKeys: string[] }>({
    proposalIds: [],
    opKeys: [],
  });
  const settledSets = useMemo(
    () => ({ proposalIds: new Set(settledProposals.proposalIds), opKeys: new Set(settledProposals.opKeys) }),
    [settledProposals],
  );
  const settledSetsRef = useRef(settledSets);
  useEffect(() => {
    settledSetsRef.current = settledSets;
  }, [settledSets]);
  const pendingProposals = useMemo(
    () => (canEdit ? filterSettledProposals(pendingProposalsState, settledSets) : []),
    [canEdit, pendingProposalsState, settledSets],
  );

  const [chatConfigured, setChatConfigured] = useState(aiConfigured);
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionState>(initialGmailStatus);
  const [chatLoaded, setChatLoaded] = useState(false);
  const [activeAiRun, setActiveAiRun] = useSynced<ActiveAiRunDTO | null, TripDetailDTO>(data, (d) =>
    canEdit ? d.activeAiRun : null,
  );
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalConflicts, setProposalConflicts] = useState<ApplyProposalConflict[]>([]);
  const [stagedEditsState, setStagedEditsState] = useState<Record<string, ApplyProposalOverride>>({});
  const [blockedOpIdsState, setBlockedOpIdsState] = useState<string[]>([]);
  const [proposalSummaries, setProposalSummaries] = useState<Record<string, ProposalSummaryDTO>>({});
  const [chatContext, setChatContext] = useState<AiChatContext | null>(null);
  const [autoPrompt, setAutoPrompt] = useState<AiAutoPrompt | null>(null);
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const [proposalStepIndex, setProposalStepIndex] = useState(0);
  const autoPromptSeq = useRef(0);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulsedElRef = useRef<HTMLElement | null>(null);
  const prevActiveRunRef = useRef<ActiveAiRunDTO | null>(activeAiRun);
  const cancelledByThisTabRef = useRef(false);
  const runBaselineProposalIdsRef = useRef<Set<string> | null>(null);

  const effectiveChatOpen = canEdit && chatOpen;
  const effectiveChatOpenRef = useRef(effectiveChatOpen);
  useEffect(() => {
    effectiveChatOpenRef.current = effectiveChatOpen;
  }, [effectiveChatOpen]);

  function markProposalSettled(proposalId: string, opId?: string, clearConflicts = true) {
    if (opId) {
      const key = opSettlementKey(proposalId, opId);
      setSettledProposals((prev) => (prev.opKeys.includes(key) ? prev : { ...prev, opKeys: [...prev.opKeys, key] }));
      if (clearConflicts) setProposalConflicts((prev) => prev.filter((c) => c.opId !== opId));
      return;
    }
    setSettledProposals((prev) =>
      prev.proposalIds.includes(proposalId) ? prev : { ...prev, proposalIds: [...prev.proposalIds, proposalId] },
    );
  }

  useEffect(() => {
    if (!canEdit || !effectiveChatOpen) return;
    let cancelled = false;
    void api<TripChatStateDTO>("GET", `/api/trips/${trip.id}/chat`).then((res) => {
      if (cancelled) return;
      setChatLoaded(true);
      if (!res.ok) return;
      setChatMessages(res.data.messages);
      setPendingProposals(filterSettledProposals(res.data.pendingProposals, settledSetsRef.current));
      if (res.data.proposalSummaries) setProposalSummaries((prev) => ({ ...prev, ...res.data.proposalSummaries }));
      setChatConfigured(res.data.aiConfigured);
      setGmailStatus(res.data.gmailStatus);
      setActiveAiRun(res.data.activeRun);
    });
    return () => {
      cancelled = true;
      setChatLoaded(false);
    };
  }, [canEdit, trip.id, effectiveChatOpen, setActiveAiRun, setPendingProposals]);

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

  useGmailBannerToast(initialGmailBanner, toast);

  function setChatState(next: boolean) {
    if (!canEdit) return;
    const apply = () => {
      setChatOpen(next);
      updateUrlParams((p) => (next ? p.set("chat", "1") : p.delete("chat")));
    };
    // The side place holds one thing: an open event makes way for the planner, after asking about unsaved changes.
    if (next) panels.closeThen(apply);
    else apply();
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
  // What the server rendered by: the listed hours are in the page, so what they say is there from the first paint.
  const checkedAtMs = nowMs ?? data.readAt;
  const sanityWarnings = useMemo(
    () =>
      computeTripSanityChecks(trip, items, {
        routedDriveMinutes,
        listed: { hours: data.openingHours, today: liveToday, nowMs: checkedAtMs },
      }),
    [trip, items, routedDriveMinutes, data.openingHours, liveToday, checkedAtMs],
  );
  const { dismissed } = useDismissedChecks(trip.id);
  const listed = useMemo(
    () => new Map(sanityWarnings.flatMap((w) => (w.listed && !dismissed.has(w.id) ? [[w.itemIds[0]!, w.listed]] : []))),
    [sanityWarnings, dismissed],
  );
  // For the card's place, before the browser knows the minute.
  const nextListed = listed.has(buildLiveDay(items, liveToday, data.readAt).next?.item.id ?? "");
  const itemById = useMemo(() => new Map<string, PlanItemDTO>(items.map((item) => [item.id, item])), [items]);
  const itemDateById = useMemo(() => new Map<string, string | null>(items.map((i) => [i.id, i.timelineDate])), [items]);
  const liveItemVersions = useMemo(() => new Map<string, number>(items.map((i) => [i.id, i.version])), [items]);

  const pendingOpIds = useMemo(
    () => new Set(pendingProposals.flatMap((p) => p.ops.filter((o) => o.status === "pending").map((o) => o.opId))),
    [pendingProposals],
  );
  const stagedEdits = useMemo(() => {
    const out: Record<string, ApplyProposalOverride> = {};
    for (const [id, ov] of Object.entries(stagedEditsState)) {
      if (pendingOpIds.has(id)) out[id] = ov;
    }
    return out;
  }, [stagedEditsState, pendingOpIds]);
  const stagedOpIds = useMemo(() => new Set(Object.keys(stagedEdits)), [stagedEdits]);
  const blockedOpIds = useMemo(
    () => new Set(blockedOpIdsState.filter((id) => pendingOpIds.has(id))),
    [blockedOpIdsState, pendingOpIds],
  );
  const handleStageOverride = useCallback((opId: string, override: ApplyProposalOverride | null) => {
    setStagedEditsState((prev) => {
      if (!override) {
        if (!(opId in prev)) return prev;
        const next = { ...prev };
        delete next[opId];
        return next;
      }
      return { ...prev, [opId]: override };
    });
  }, []);
  const handleBlockedOpChange = useCallback((opId: string, blocked: boolean) => {
    setBlockedOpIdsState((prev) => {
      const has = prev.includes(opId);
      if (blocked === has) return prev;
      return blocked ? [...prev, opId] : prev.filter((id) => id !== opId);
    });
  }, []);

  const proposalView = useMemo(
    () =>
      canEdit
        ? buildProposalView(
            pendingProposals,
            liveDays,
            itemDateById,
            canManage,
            (d) => ({
              title: `${dayTag(trip, d)} · ${fmtDay(d)}`,
              shortLabel: isOutside(trip, d) ? fmtShort(d) : `Day ${dayNumber(trip, d)}`,
            }),
            stagedEdits,
          )
        : buildProposalView([], liveDays),
    [canEdit, canManage, pendingProposals, liveDays, itemDateById, trip, stagedEdits],
  );

  const days = useMemo(
    () => (proposalView.extraDates.length ? [...new Set([...liveDays, ...proposalView.extraDates])].sort() : liveDays),
    [liveDays, proposalView.extraDates],
  );

  const undated = useMemo(() => items.filter((i) => !i.timelineDate && !i.flightDetails), [items]);
  const undatedFlights = useMemo(() => items.filter((i) => !i.timelineDate && i.flightDetails), [items]);
  const [picked, setDay] = useState<string>(initialDay ?? "all");
  const [view, setView] = useState<TripView>(initialView);
  useEffect(() => clearEventReturn(), []);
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

  const allStops = useMemo(() => tripStops(trip, byDate, liveDays), [trip, byDate, liveDays]);
  const stops = useMemo(
    () =>
      all
        ? allStops
        : withDayStayAnchor(
            allStops.filter((s) => s.day === day),
            day,
            items,
            lodgingByNight,
            allStops,
          ),
    [all, allStops, day, items, lodgingByNight],
  );
  const numbers = useMemo(() => new Map(allStops.map((s) => [s.id, s.n])), [allStops]);
  const toBook = useMemo(() => items.filter(needsBooking), [items]);
  const overdueCount = useMemo(() => toBook.filter((i) => i.bookingDueState === "overdue").length, [toBook]);

  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [recentlyDeleted, setRecentlyDeleted] = useState<PlanItemDTO[]>([]);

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
    updateUrlParams((p) => (d === "all" ? p.delete("day") : p.set("day", d)));
    if (focus) focusById(`tab-${d}`);
  }

  function selectView(next: TripView) {
    setView(next);
    updateUrlParams((p) => (next === "itinerary" ? p.delete("view") : p.set("view", next)));
  }

  const root = useRef<HTMLDivElement>(null);
  const [mapFocus] = useState(createMapFocus);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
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

  function nextFocusAfter(id: string): string {
    const row = rowOf(id);
    const menus = Array.from(row?.parentElement?.querySelectorAll<HTMLElement>("[data-menu]") ?? []);
    const idx = menus.findIndex((el) => el.dataset.menu === id);
    const nextMenu = menus[idx + 1] ?? menus[idx - 1];
    if (nextMenu) return `[data-menu="${nextMenu.dataset.menu}"]`;
    const add = row?.closest("section")?.querySelector<HTMLElement>("[data-quick-add-input]");
    return add ? `[data-quick-add-input="${add.dataset.quickAddInput}"]` : "#trip-title";
  }

  const pendingRestoreFocusRef = useRef<string | null>(null);
  useEffect(() => {
    const id = pendingRestoreFocusRef.current;
    if (!id || !items.some((item) => item.id === id)) return;
    pendingRestoreFocusRef.current = null;
    const frame = requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(id)}"]`)?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [items]);

  async function restoreEvent(item: PlanItemDTO) {
    setOptimistic((prev) =>
      upsertOptimistic(
        prev,
        { ...item, version: item.version + 1 },
        { minVersion: item.version + 1, created: true, inFlight: true },
      ),
    );
    setRecentlyDeleted((l) => l.filter((x) => x.id !== item.id));

    const back = await api<PlanItemDTO>("POST", `/api/trips/${trip.id}/items/${item.id}/restore`);
    if (!back.ok) {
      setOptimistic((prev) => dropOptimisticUpsert(prev, item.id));
      if (back.status !== 410) setRecentlyDeleted((l) => [item, ...l.filter((x) => x.id !== item.id)].slice(0, 10));
      return toast({ message: back.status === 410 ? `"${item.title}" can no longer be restored.` : back.message });
    }
    commitTripChange(back.data, true);
    pendingRestoreFocusRef.current = item.id;
    const cancel = () => {
      if (pendingRestoreFocusRef.current === item.id) pendingRestoreFocusRef.current = null;
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", cancel, true);
    };
    window.addEventListener("pointerdown", cancel, { capture: true, once: true });
    window.addEventListener("keydown", cancel, { capture: true, once: true });
    setTimeout(cancel, 5000);
    toast({ message: "Event restored." });
  }

  async function deleteEvent(item: PlanItemDTO) {
    setMenuFor(null);
    const after = nextFocusAfter(item.id);
    setOptimistic((prev) => setOptimisticDelete(prev, item.id, { version: item.version, inFlight: true }));
    setRecentlyDeleted((l) => [item, ...l.filter((x) => x.id !== item.id)].slice(0, 10));

    const r = await api<void>("DELETE", `/api/trips/${trip.id}/items/${item.id}`, { expectedVersion: item.version });
    if (!r.ok) {
      setOptimistic((prev) => setOptimisticDelete(prev, item.id, null));
      setRecentlyDeleted((l) => l.filter((x) => x.id !== item.id));
      return toast({ message: r.message });
    }
    setOptimistic((prev) => setOptimisticDelete(prev, item.id, { version: item.version, inFlight: false }));
    commitTripChange();
    toast({ message: "Event deleted.", actionLabel: "Undo", afterFocus: after, onAction: () => restoreEvent(item) });
  }

  const drafts = useMemo(() => items.filter(isAiDraft), [items]);
  const [reviewing, setReviewing] = useState(false);
  async function review(list: PlanItemDTO[], reviewed: boolean): Promise<PlanItemDTO[] | null> {
    const optimisticAt = reviewed ? "1970-01-01T00:00:00.000Z" : null;
    setOptimistic((prev) => {
      let next = prev;
      for (const item of list) {
        const ver = (item.reviewedAt !== null) !== reviewed ? item.version + 1 : item.version;
        next = upsertOptimistic(
          next,
          { ...item, reviewedAt: optimisticAt, version: ver },
          { minVersion: ver, inFlight: true, rollbackTo: prev.upserts[item.id] },
        );
      }
      return next;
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
      let next = prev;
      for (const saved of r.data) next = upsertOptimistic(next, saved, { clearDelete: false });
      return next;
    });
    r.data.forEach((saved) => panels.acceptSaved(saved));
    commitTripChange();
    return r.data;
  }

  const handleClearOverdueOptimistic = useCallback((snapshot: PlanItemDTO[]) => {
    setOptimistic((prev) => startOptimisticClearOverdue(prev, snapshot));
  }, []);

  const handleClearOverdueSucceeded = useCallback(
    (snapshot: PlanItemDTO[], cleared: ReadonlyArray<{ itemId: string; version: number }>) => {
      setOptimistic((prev) => reconcileClearOverdue(prev, snapshot, cleared));
      if (cleared.length > 0) {
        markOwnWrite();
        scheduleRefresh();
      }
    },
    [scheduleRefresh],
  );

  const handleClearOverdueFailed = useCallback((snapshot: PlanItemDTO[]) => {
    setOptimistic((prev) => rollbackOptimisticClearOverdue(prev, snapshot));
  }, []);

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
    if (!r.ok) return toast({ message: r.message });
    applySavedItem(r.data, true);
    if (fromPanel) panels.go(r.data, true);
    commitTripChange();
    if (fromPanel) toast({ message: "Event duplicated. You're looking at the copy.", quiet: true });
    else {
      toast({ message: "Event duplicated." });
      document.querySelector<HTMLElement>(`[data-menu="${item.id}"]`)?.focus();
    }
  }

  const lastPriced = useMemo(
    () => [...items].filter((i) => i.plannedPrice).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0],
    [items],
  );
  const defaultCurrency =
    trip.budget?.currency ?? lastPriced?.plannedPrice?.currency ?? data.recentCurrencies[0] ?? "USD";

  const shown = useMemo(
    () =>
      view === "bookings"
        ? [...toBook].sort((a, b) => (a.bookingDueDate ?? "9999").localeCompare(b.bookingDueDate ?? "9999"))
        : [
            ...(all ? liveDays : [day]).flatMap((d) => {
              const list = byDate.get(d) ?? [];
              return [...list.filter((i) => i.sortInstant), ...list.filter((i) => !i.sortInstant)];
            }),
            ...(all ? [...undatedFlights, ...undated] : []),
          ],
    [view, toBook, all, liveDays, day, byDate, undatedFlights, undated],
  );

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

  useEffect(() => {
    const onPopState = () => {
      if (skipNextNavPopRef.current) {
        skipNextNavPopRef.current = false;
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const nextDay = params.get("day") ?? "all";
      const rawView = params.get("view");
      const nextView: TripView =
        rawView === "bookings" || rawView === "ideas" || rawView === "prep" ? rawView : "itinerary";
      setDay(nextDay);
      setView(nextView);
      setChatOpen(canEdit && params.get("chat") === "1");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [canEdit]);

  function focusAfterProposalAction(affectedItemId?: string, fallbackSelector?: string) {
    focusSoon(() => {
      const scope = root.current;
      if (!scope) return null;
      return (
        scope.querySelector<HTMLElement>(
          "[data-proposed-apply]:not([disabled]), [data-proposed-dismiss]:not([disabled]), [data-trip-proposal-banner] button:not([disabled])",
        ) ??
        scope.querySelector<HTMLElement>("[data-proposal-bar]") ??
        (affectedItemId
          ? scope.querySelector<HTMLElement>(
              `[data-timeline] [data-hl="${CSS.escape(affectedItemId)}"] [data-details], [data-timeline] [data-hl="${CSS.escape(affectedItemId)}"] button`,
            )
          : null) ??
        (fallbackSelector ? scope.querySelector<HTMLElement>(fallbackSelector) : null) ??
        scope.querySelector<HTMLElement>("#trip-title")
      );
    });
  }

  function settleProposalResult(
    proposal: TripProposalDTO,
    scopedOpIds?: string[],
    conflicts: ApplyProposalConflict[] = [],
  ) {
    setPendingProposals((prev) => mergeProposalList(prev, proposal));
    setProposalSummaries((prev) => ({
      ...prev,
      [proposal.id]: toProposalSummary(proposal, prev[proposal.id]),
    }));
    if (proposal.status !== "pending") markProposalSettled(proposal.id);
    else if (scopedOpIds) {
      for (const id of scopedOpIds) {
        if (!conflicts.some((c) => c.opId === id)) markProposalSettled(proposal.id, id, false);
      }
    }
  }

  const updateConflicts = (conflicts: ApplyProposalConflict[], clearSet: Set<string> | null) =>
    setProposalConflicts((prev) =>
      clearSet ? [...prev.filter((c) => !clearSet.has(c.opId)), ...conflicts] : conflicts,
    );

  const postProposal = (proposalId: string, action: "apply" | "dismiss", body: Record<string, unknown>) =>
    api<ApplyProposalResponse | DismissProposalResponse>(
      "POST",
      `/api/trips/${trip.id}/proposals/${proposalId}/${action}`,
      body,
    );

  function applyProposalSideEffects(responses: readonly ApplyProposalResponse[]) {
    const existingIds = new Set(itemsRef.current.map((i) => i.id));
    const addedOrUpdated: PlanItemDTO[] = [];
    const deleted: Array<{ id: string; version: number }> = [];
    const promotedIds = new Set<string>();
    for (const d of responses) {
      if (d.appliedItems?.length) addedOrUpdated.push(...d.appliedItems);
      for (const op of d.proposal.ops) {
        if (op.status !== "applied") continue;
        if (op.kind === "delete_item" && d.appliedItemIds.includes(op.itemId)) {
          deleted.push({ id: op.itemId, version: op.baseVersion });
        } else if (op.kind === "promote_idea") {
          promotedIds.add(op.ideaId);
        }
      }
    }
    if (addedOrUpdated.length > 0 || deleted.length > 0) {
      setOptimistic((prev) => applyProposalItemsToOptimistic(prev, addedOrUpdated, deleted, existingIds));
      addedOrUpdated.forEach((saved) => panels.acceptSaved(saved));
    }
    if (promotedIds.size > 0) {
      setIdeas((prev) => prev.filter((i) => !promotedIds.has(i.id)));
    }
  }

  async function handleProposalOp(
    action: "apply" | "dismiss",
    proposalId: string,
    opId?: string,
    override?: ApplyProposalOverride,
  ): Promise<string | null> {
    const targetOp = opId ? pendingProposals.find((p) => p.id === proposalId)?.ops.find((o) => o.opId === opId) : null;
    const isDelete = action === "apply" && targetOp?.kind === "delete_item";
    const targetItemId =
      targetOp && (targetOp.kind === "update_item" || targetOp.kind === "delete_item") ? targetOp.itemId : undefined;
    const afterDeleteSelector = isDelete ? nextFocusAfter(targetOp.itemId) : undefined;

    if (action === "dismiss") {
      const prevSettled = settledProposals;
      const prevConflicts = proposalConflicts;
      const targetProp = pendingProposals.find((p) => p.id === proposalId);
      markProposalSettled(proposalId, opId);
      if (!opId && targetProp) updateConflicts([], new Set(targetProp.ops.map((o) => o.opId)));
      markOwnWrite();
      const res = await postProposal(proposalId, "dismiss", opId ? { opId } : {});
      if (!res.ok) {
        setSettledProposals(prevSettled);
        setProposalConflicts(prevConflicts);
        toast({ message: res.message });
        return res.message;
      }
      setPendingProposals((prev) => mergeProposalList(prev, res.data.proposal));
      setProposalSummaries((prev) => ({
        ...prev,
        [res.data.proposal.id]: toProposalSummary(res.data.proposal, prev[res.data.proposal.id]),
      }));
      if (opId) handleStageOverride(opId, null);
      markOwnWrite();
      toast({ message: opId ? "Proposal dismissed." : "Proposal discarded.", quiet: true });
      focusAfterProposalAction(targetItemId);
      return null;
    }

    const effectiveOverride = override ?? (opId ? stagedEdits[opId] : undefined);
    const propForBatch = !opId ? pendingProposals.find((p) => p.id === proposalId) : null;
    const allPendingOverrides: Record<string, ApplyProposalOverride> = {};
    if (!opId && propForBatch) {
      for (const o of propForBatch.ops) {
        if (o.status === "pending" && stagedEdits[o.opId]) allPendingOverrides[o.opId] = stagedEdits[o.opId]!;
      }
    }
    setProposalBusy(true);
    const res = await postProposal(
      proposalId,
      "apply",
      opId
        ? { opId, ...(effectiveOverride ? { override: effectiveOverride } : {}) }
        : Object.keys(allPendingOverrides).length > 0
          ? { overrides: allPendingOverrides }
          : {},
    );
    setProposalBusy(false);
    if (!res.ok) {
      if (!override) toast({ message: res.message });
      return res.message;
    }
    const d = res.data as ApplyProposalResponse;
    const { proposal, conflicts, appliedItemIds } = d;
    settleProposalResult(proposal, opId ? [opId] : undefined, conflicts);
    if (conflicts.length > 0) {
      updateConflicts(conflicts, new Set(conflicts.map((c) => c.opId)));
      if (override) return conflicts[0]!.message;
    } else if (opId) updateConflicts([], new Set([opId]));
    applyProposalSideEffects([d]);
    if (appliedItemIds.length > 0 || conflicts.length === 0) {
      commitTripChange();
      toast({
        message:
          conflicts.length > 0
            ? `Applied available changes (${conflicts.length} conflicted with manual edits).`
            : opId
              ? "Proposed change applied."
              : "Proposed changes applied.",
        quiet: true,
      });
    }
    focusAfterProposalAction(isDelete ? undefined : (targetItemId ?? appliedItemIds[0]), afterDeleteSelector);
    return null;
  }
  const applyProposal = (pid: string, oid?: string, ov?: ApplyProposalOverride) =>
    handleProposalOp("apply", pid, oid, ov);
  const dismissProposal = (pid: string, oid?: string) => handleProposalOp("dismiss", pid, oid);

  const pendingProposalRequests = (skipOwnerOnly = false, excludeBlocked = false) =>
    pendingProposals
      .filter((p) => p.status === "pending" && p.ops.some((o) => o.status === "pending"))
      .map((prop) => {
        const eligibleOps = prop.ops.filter(
          (o) =>
            o.status === "pending" &&
            (!skipOwnerOnly || canManage || o.kind !== "set_trip_details") &&
            (!excludeBlocked || !blockedOpIds.has(o.opId)),
        );
        if (eligibleOps.length === 0) return null;
        const allPendingCount = prop.ops.filter((o) => o.status === "pending").length;
        return eligibleOps.length === allPendingCount
          ? { proposalId: prop.id }
          : { proposalId: prop.id, opIds: eligibleOps.map((o) => o.opId) };
      })
      .filter((r): r is { proposalId: string; opIds?: string[] } => r !== null);

  async function runBatchProposal(
    action: "apply" | "dismiss",
    requests: Array<{ proposalId: string; opIds?: string[] }>,
    scopedOpIds: Set<string> | null,
    options: { refresh?: boolean; partialConflictMsg?: (n: number) => string; successMsg: string },
  ) {
    if (requests.length === 0) return;
    if (action === "dismiss") {
      const addedPropIds: string[] = [];
      const addedOpKeys: string[] = [];
      const prevConflicts = proposalConflicts;
      for (const { proposalId, opIds } of requests) {
        if (opIds) {
          for (const oid of opIds) addedOpKeys.push(opSettlementKey(proposalId, oid));
        } else {
          addedPropIds.push(proposalId);
        }
      }
      setSettledProposals((prev) => ({
        proposalIds: [...new Set([...prev.proposalIds, ...addedPropIds])],
        opKeys: [...new Set([...prev.opKeys, ...addedOpKeys])],
      }));
      updateConflicts([], scopedOpIds);
      markOwnWrite();

      const results = await Promise.all(
        requests.map(async (req) => ({
          req,
          res: await postProposal(req.proposalId, "dismiss", req.opIds ? { opIds: req.opIds } : {}),
        })),
      );
      const rollbackPropIds = new Set<string>();
      const rollbackOpKeys = new Set<string>();
      let [succeededAny, errorMessage] = [false, null as string | null];
      for (const { req, res } of results) {
        if (!res.ok) {
          errorMessage = res.message;
          if (req.opIds) req.opIds.forEach((oid) => rollbackOpKeys.add(opSettlementKey(req.proposalId, oid)));
          else rollbackPropIds.add(req.proposalId);
          continue;
        }
        succeededAny = true;
        settleProposalResult(res.data.proposal, req.opIds);
      }
      if (rollbackPropIds.size > 0 || rollbackOpKeys.size > 0) {
        setSettledProposals((prev) => ({
          proposalIds: prev.proposalIds.filter((id) => !rollbackPropIds.has(id)),
          opKeys: prev.opKeys.filter((key) => !rollbackOpKeys.has(key)),
        }));
        if (!succeededAny) setProposalConflicts(prevConflicts);
      }
      if (succeededAny || !scopedOpIds) commitTripChange(undefined, false, Boolean(succeededAny && options.refresh));
      toast({ message: errorMessage ?? options.successMsg, quiet: !errorMessage });
      focusAfterProposalAction();
      return;
    }

    setProposalBusy(true);
    const results = await Promise.all(
      requests.map(async (req) => {
        const prop = pendingProposals.find((p) => p.id === req.proposalId);
        const targetIds =
          req.opIds ??
          prop?.ops
            .filter((o) => o.status === "pending" && (canManage || o.kind !== "set_trip_details"))
            .map((o) => o.opId) ??
          [];
        const overrides: Record<string, ApplyProposalOverride> = {};
        for (const oid of targetIds) {
          if (stagedEdits[oid]) overrides[oid] = stagedEdits[oid]!;
        }
        return {
          req,
          res: await postProposal(req.proposalId, "apply", {
            ...(req.opIds ? { opIds: req.opIds } : {}),
            ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
          }),
        };
      }),
    );
    setProposalBusy(false);

    const conflicts: ApplyProposalConflict[] = [];
    const appliedResponses: ApplyProposalResponse[] = [];
    let [succeededAny, errorMessage] = [false, null as string | null];
    for (const { req, res } of results) {
      if (!res.ok) {
        errorMessage = res.message;
        continue;
      }
      const d = res.data as ApplyProposalResponse;
      appliedResponses.push(d);
      settleProposalResult(d.proposal, req.opIds, d.conflicts);
      if (d.conflicts.length > 0) conflicts.push(...d.conflicts);
      if (d.appliedItemIds.length > 0 || d.conflicts.length === 0) succeededAny = true;
    }
    if (appliedResponses.length > 0) applyProposalSideEffects(appliedResponses);
    updateConflicts(conflicts, scopedOpIds);
    if (succeededAny) commitTripChange();
    if (errorMessage) toast({ message: errorMessage });
    else if (conflicts.length > 0) {
      toast({
        message: succeededAny
          ? options.partialConflictMsg!(conflicts.length)
          : "Proposed changes conflicted with manual edits.",
      });
    } else if (succeededAny) toast({ message: options.successMsg, quiet: true });
    focusAfterProposalAction();
  }

  async function undoDirectChange(receipt: DirectChangeReceipt): Promise<boolean> {
    const payload = receipt.undoPayload;
    if (!payload) return false;
    if (payload.kind === "delete_created") {
      const live = itemsRef.current.find((c) => c.id === receipt.itemId);
      if (live && live.version !== receipt.itemVersion) {
        toast({ message: `"${receipt.title}" was changed manually since the AI added it, so Undo was skipped.` });
        return false;
      }
      const res = await api<void>("DELETE", `/api/trips/${trip.id}/items/${receipt.itemId}`, {
        expectedVersion: receipt.itemVersion,
      });
      if (!res.ok) {
        toast({ message: res.status === 409 ? "That event was changed since the AI added it." : res.message });
        return false;
      }
      setOptimistic((prev) =>
        setOptimisticDelete(prev, receipt.itemId, { version: receipt.itemVersion, inFlight: false }),
      );
      markOwnWrite();
      scheduleRefresh();
      toast({ message: `Undid "${receipt.title}".`, quiet: true });
      return true;
    }

    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload.before)) {
      if (VALID_ITEM_FIELDS.has(key)) changes[key] = value;
    }
    const changeKeys = Object.keys(changes);
    if (changeKeys.length === 0) return false;

    let live = itemsRef.current.find((c) => c.id === receipt.itemId) ?? null;
    if (!live) {
      const detail = await api<TripDetailDTO>("GET", `/api/trips/${trip.id}`);
      if (detail.ok) live = detail.data.items.find((c) => c.id === receipt.itemId) ?? null;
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
    const base = Object.fromEntries(changeKeys.map((k) => [k, currentInput[k]]));
    const res = await api<PlanItemDTO>("PATCH", `/api/trips/${trip.id}/items/${receipt.itemId}/fields`, {
      changes,
      base,
    });
    if (!res.ok) {
      toast({ message: res.message });
      return false;
    }
    commitTripChange(res.data);
    toast({ message: `Undid change to "${receipt.title}".`, quiet: true });
    return true;
  }

  function handleDirectChange(receipt: DirectChangeReceipt) {
    commitTripChange();
    if (effectiveChatOpenRef.current) return;
    toast({
      message: receipt.summary,
      actionLabel: receipt.undoPayload ? "Undo" : undefined,
      onAction: receipt.undoPayload ? () => void undoDirectChange(receipt) : undefined,
    });
  }

  const fullDayLabel = (date: string) =>
    isOutside(trip, date) ? fmtDay(date) : `Day ${dayNumber(trip, date)} · ${fmtDay(date)}`;
  const dayContextOf = (date: string): AiChatContext => ({ kind: "day", date, label: fullDayLabel(date) });

  function launchAi(context: AiChatContext | null, promptText?: string) {
    if (!canEdit || !chatConfigured) return;
    setChatState(true);
    if (promptText) {
      autoPromptSeq.current += 1;
      setChatContext(null);
      setAutoPrompt({ id: autoPromptSeq.current, text: promptText, ...(context ? { context } : {}) });
    } else {
      setChatContext(context);
      setChatFocusRequest((n) => n + 1);
    }
  }

  const askAiAboutEvent = (item: PlanItemDTO) =>
    launchAi({
      kind: "event",
      itemId: item.id,
      title: item.title,
      date: item.timelineDate,
      dayLabel: item.timelineDate
        ? isOutside(trip, item.timelineDate)
          ? fmtDay(item.timelineDate)
          : `Day ${dayNumber(trip, item.timelineDate)}`
        : null,
    });

  const askAiAboutProposal = (context: AiChatContext) => launchAi(context);

  function fillDayWithAi(date: string) {
    const title = isOutside(trip, date) ? fmtDay(date) : `Day ${dayNumber(trip, date)} (${date})`;
    launchAi(dayContextOf(date), `Help me plan ${title} around my destination, budget, and what I already have.`);
  }

  const askAiToFixWarning = (w: TripSanityWarning) =>
    launchAi(
      dayContextOf(w.date),
      `Can you help smooth out this schedule note on ${fullDayLabel(w.date)} (${w.date})? ${w.title} — ${w.detail}`,
    );

  function switchForDate(targetView: TripView, targetDate: string | null, allowUnlisted = true): boolean {
    let switched = false;
    if (view !== targetView) {
      selectView(targetView);
      switched = true;
    }
    if (
      targetView === "itinerary" &&
      day !== "all" &&
      day !== targetDate &&
      (allowUnlisted || (targetDate && days.includes(targetDate)))
    ) {
      selectDay(targetDate ?? "all", false);
      switched = true;
    }
    return switched;
  }

  function waitForEl(selector: string, onFound: (el: HTMLElement) => void, ready = () => true, attempts = 0) {
    const el = ready() ? (root.current?.querySelector<HTMLElement>(selector) ?? null) : null;
    if (el) return onFound(el);
    if (attempts < 12) requestAnimationFrame(() => waitForEl(selector, onFound, ready, attempts + 1));
  }

  function jumpToSanityWarning(warning: TripSanityWarning) {
    const switchedTab = switchForDate("itinerary", warning.date, false);
    const targetItem = warning.itemIds.length > 0 ? (itemById.get(warning.itemIds[0]!) ?? null) : null;
    const selector = targetItem
      ? `[data-timeline] [data-hl="${CSS.escape(targetItem.id)}"]`
      : `[data-day-section="${CSS.escape(warning.date)}"]`;
    scheduleAfterSwitch(switchedTab, () =>
      waitForEl(selector, (el) => {
        el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
        if (targetItem) panels.openEvent(targetItem, { trigger: `[data-sanity-jump="${warning.id}"]` });
      }),
    );
  }

  function handleIdeaPromoted(item: PlanItemDTO) {
    commitTripChange(item, true);
    toast({
      message: `Added "${item.title}" to ${item.timelineDate ? fmtDay(item.timelineDate) : "the plan"}.`,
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
    const body = {
      id: newDeviceId(),
      localDate: date,
      localTime: time || null,
      bookingStatus: "not_required" as const,
    };
    const change = { kind: "promote" as const, ideaId: idea.id, body, idea };
    const r = await outbox.add(
      { tripId: trip.id, tripTitle: trip.title, label: `Add "${idea.title}" to the plan`, change },
      { wait: true },
    );
    if (r.state === "rejected") return r.fields[0]?.message ?? r.message;
    handleIdeaPromoted(
      r.state === "saved" ? (r.data as { item: PlanItemDTO }).item : promotedItem(change, trip.timeZone),
    );
    return null;
  }

  async function quickAdd(input: ItemInput): Promise<string | null> {
    const item = { ...input, id: newDeviceId() };
    const r = await outbox.add(
      {
        tripId: trip.id,
        tripTitle: trip.title,
        label: `Add "${item.title}"`,
        change: { kind: "addEvent", item },
      },
      { wait: true },
    );
    if (r.state === "rejected") return r.fields[0]?.message ?? r.message;
    const added = r.state === "saved" ? (r.data as PlanItemDTO) : itemFromInput(item, trip.timeZone, "");
    toast({
      message: `Added "${added.title}"${added.coordinates?.source === "map_link" ? " and pinned on the map" : ""}.`,
      actionLabel: "Open",
      onAction: () => panels.openEvent(added),
      quiet: true,
    });
    return null;
  }

  // What the server has saved goes into this page's state at once, ahead of the refresh.
  const applySaved = useEffectEvent((entry: Entry, saved: unknown) => {
    const { change } = entry;
    if (entry.tripId !== trip.id || !saved) return;
    if (change.kind === "replan")
      (saved as PlanItemDTO[]).forEach((item) => {
        applySavedItem(item);
        panels.acceptSaved(item);
      });
    else if (change.kind === "addEvent") applySavedItem(saved as PlanItemDTO, true);
    else if (change.kind === "promote") {
      applySavedItem((saved as { item: PlanItemDTO }).item, true);
      setIdeas((prev) => prev.filter((i) => i.id !== change.ideaId));
    } else if (change.kind === "addIdea")
      setIdeas((prev) => reconcileAddedItem(prev, change.idea.id, saved as TripIdeaDTO));
    else if (change.kind === "addExpense") {
      const expense = saved as TripExpenseDTO;
      setExpenses((prev) => [expense, ...prev.filter((e) => e.id !== expense.id)]);
    } else setChecklist((prev) => reconcileAddedItem(prev, change.itemId, saved as ChecklistItemDTO));
    scheduleRefresh();
  });
  useEffect(() => onOutbox((event) => event.type === "saved" && applySaved(event.entry, event.data)), []);

  // A saved copy carries the day and view of when it was saved; the address and today's date say which to show.
  const showSaved = useEffectEvent(() => {
    const params = new URLSearchParams(window.location.search);
    const rawView = params.get("view");
    const nextView: TripView =
      rawView === "bookings" || rawView === "ideas" || rawView === "prep" ? rawView : "itinerary";
    const today = dateInZone(trip.timeZone, Date.now());
    const nextDay = params.get("day") ?? (!rawView && today >= trip.startDate && today <= trip.endDate ? today : "all");
    setDay(nextDay);
    setView(nextView);
  });
  useEffect(() => {
    if (!isSavedCopy()) return;
    const frame = requestAnimationFrame(() => showSaved());
    return () => cancelAnimationFrame(frame);
  }, []);

  function navigateToProposalTarget(
    target: { selector: string; date: string | null; view?: TripView; kind?: string },
    focusAction: boolean,
  ) {
    const switchedTab = switchForDate(
      target.view ?? "itinerary",
      target.kind === "set_trip_details" ? day : target.date,
      true,
    );
    scheduleAfterSwitch(switchedTab, () =>
      waitForEl(
        target.selector,
        (el) => {
          const bar = root.current?.querySelector<HTMLElement>("[data-proposal-bar]");
          if (pulsedElRef.current && pulsedElRef.current !== el)
            pulsedElRef.current.removeAttribute("data-proposal-focus");
          if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
          const barAbove =
            bar &&
            getComputedStyle(bar).position === "sticky" &&
            Boolean(bar.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
          if (barAbove) {
            const elRect = el.getBoundingClientRect();
            const idealTop = Math.max(
              bar.getBoundingClientRect().height + 24,
              (window.innerHeight - elRect.height) / 2,
            );
            window.scrollTo({ top: Math.max(0, window.scrollY + elRect.top - idealTop), behavior: scrollBehavior() });
          } else {
            el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
          }
          el.setAttribute("data-proposal-focus", "true");
          pulsedElRef.current = el;
          pulseTimerRef.current = setTimeout(() => {
            el.removeAttribute("data-proposal-focus");
            if (pulsedElRef.current === el) pulsedElRef.current = null;
          }, 1500);
          if (focusAction) {
            (
              el.querySelector<HTMLElement>("[data-proposed-apply]:not([disabled]), button:not([disabled])") ?? el
            ).focus({ preventScroll: true });
          }
        },
        () => !focusAction || !root.current?.querySelector("[data-proposal-bar] [data-proposal-overview]"),
      ),
    );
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

  useEffect(
    () => () => {
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    },
    [],
  );

  function handleJumpToPlan(closeChat = false, proposalId?: string) {
    if (proposalId) {
      const targetIdx = proposalView.orderedTargets.findIndex((t) => t.proposalId === proposalId);
      if (targetIdx >= 0) {
        if (closeChat) setChatState(false);
        setProposalStepIndex(targetIdx);
        navigateToProposalTarget(proposalView.orderedTargets[targetIdx]!, false);
        return;
      }
    }
    if (!closeChat && proposalView.orderedTargets.length > 0) return stepToProposal(0);
    const nextView = view === "bookings" ? (proposalView.orderedTargets[0]?.view ?? "itinerary") : null;
    if (closeChat) setChatOpen(false);
    if (nextView) {
      setView(nextView);
    }
    if (closeChat || nextView) {
      updateUrlParams((p) => {
        if (closeChat) p.delete("chat");
        if (nextView)
          if (nextView === "itinerary") p.delete("view");
          else p.set("view", nextView);
      });
    }
    requestAnimationFrame(() =>
      waitForEl(
        "[data-proposal-bar]",
        (target) => {
          target.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
          target.focus();
        },
        () => !document.getElementById("app-root")?.inert,
      ),
    );
  }

  function handleSelectReceipt(itemId: string) {
    const found = itemById.get(itemId);
    if (!found) return;
    const switchedTab = switchForDate("itinerary", found.timelineDate, true);
    scheduleAfterSwitch(switchedTab, () => {
      panels.openEvent(found);
      waitForEl(`[data-timeline] [data-hl="${CSS.escape(itemId)}"]`, (el) => {
        el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      });
    });
  }

  const ownerOnlyPendingCount = canManage
    ? 0
    : pendingProposals
        .filter((p) => p.status === "pending")
        .flatMap((p) => p.ops)
        .filter((op) => op.status === "pending" && op.kind === "set_trip_details").length;

  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const openPalette = (query = "") => {
    setPaletteQuery(query);
    setPaletteOpen(true);
  };
  const [mapOpen, setMapOpen] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [chatOpener, setChatOpener] = useState("[data-more]");
  const [kbdEventId, setKbdEventId] = useState<string | null>(null);

  const eventPanelMounted = Boolean((panels.panel?.kind === "event" && panels.item) || panels.panel?.kind === "add");
  const eventPanelOpen = eventPanelMounted && Boolean(panels.panel?.open);
  const eventPresentation: "dock" | "panel" = isDesktop ? "dock" : "panel";
  const eventDocked = eventPanelOpen && eventPresentation === "dock";
  const activeEventId = panels.panel?.kind === "event" && panels.panel.open ? panels.panel.id : null;
  const eventModalOpen = eventPanelOpen && !(panels.panel?.kind === "event" && eventDocked);

  useTripKeys({
    view,
    paletteOpen,
    setPaletteOpen,
    setPaletteQuery,
    eventModalOpen,
    eventDocked,
    shown,
    activeEventId,
    kbdEventId,
    setKbdEventId,
    mapFocus,
    root,
    panels,
  });

  const commitTripChange = (saved?: PlanItemDTO, created = false, refresh = true) => {
    if (saved) {
      applySavedItem(saved, created);
      panels.acceptSaved(saved);
    }
    markOwnWrite();
    if (refresh) scheduleRefresh();
  };

  const commitTripChanges = (savedList: readonly PlanItemDTO[], refresh = true) => {
    if (savedList.length > 0) {
      setOptimistic((prev) => {
        let next = prev;
        for (const saved of savedList) next = upsertOptimistic(next, saved);
        return next;
      });
      savedList.forEach((saved) => panels.acceptSaved(saved));
    }
    markOwnWrite();
    if (refresh) scheduleRefresh();
  };

  const syncSavedEvent = (saved: PlanItemDTO) => commitTripChange(saved);

  const openLodging = (trigger: string) => (itemId: string) => {
    const found = itemById.get(itemId);
    if (found) panels.openEvent(found, { trigger });
  };

  const places = useMemo(
    () => (weatherOn ? wantedPlaces(data.trip, data.items, liveToday) : null),
    [weatherOn, data.trip, data.items, liveToday],
  );
  const forecast = useForecast(trip.id, places);
  const rained = useMemo(() => {
    const rained = new Map<string, RainKind>();
    if (forecast && nowMs !== null)
      for (const item of items) {
        const window = rainOn(forecast, trip, items, item, liveToday, nowMs);
        if (window) rained.set(item.id, window.kind);
      }
    return rained;
  }, [forecast, trip, items, liveToday, nowMs]);
  const drier = useMemo(() => {
    const drier = new Map<string, DrierDay>();
    if (!canEdit || !forecast || nowMs === null) return drier;
    const ahead = days.filter((d) => d >= liveToday);
    for (const date of ahead) {
      const others = ahead.filter((d) => d !== date);
      const hours = data.openingHours;
      const better = swapForWeather(forecast, trip, items, date, others, trip.timeZone, liveToday, nowMs, hours);
      if (better) drier.set(date, better);
    }
    return drier;
  }, [canEdit, forecast, trip, items, days, liveToday, nowMs, data.openingHours]);

  const liveDay = useLiveDay({
    trip,
    items,
    today: liveToday,
    nowMs,
    lodgingByNight,
    routed: routedDriveMinutes,
    forecast,
    openingHours: data.openingHours,
    changes,
    canEdit,
    onShowCard: () => {
      selectView("itinerary");
      if (day !== "all") selectDay(liveToday, false);
      waitForEl("[data-sky-card]", (el) => el.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" }));
    },
  });
  useRowFlip(mainRef, items);
  const cardShown = liveDay.context !== null && skyCardState(liveDay.context, day) !== null;
  // The card has just said what today's heading would.
  const headingWeather = (d: string) =>
    forecast && !(d === liveToday && cardShown) ? dayHeading(forecast, trip, items, d, liveToday) : null;

  const openChat = (opener: string) => {
    setChatOpener(opener);
    setChatState(true);
  };
  const closeChat = () => {
    setChatState(false);
    focusSoon(() => document.querySelector<HTMLElement>(chatOpener));
  };

  const emptyTrip = items.length === 0 && !(canEdit && proposalView.pendingCount > 0);
  const attention = useAttention({
    tripId: trip.id,
    // A trip with nothing in it has nothing to check.
    warnings: items.length ? sanityWarnings : [],
    canEdit,
    aiConfigured: chatConfigured,
    onJumpToWarning: jumpToSanityWarning,
    onAskAiToFix: canEdit && chatConfigured ? askAiToFixWarning : undefined,
    draftCount: drafts.length,
    reviewing,
    onReviewAll: () => void reviewEvents(drafts),
  });
  const saveFirstIdea = () => {
    selectView("ideas");
    waitForEl("[data-idea-add-form] input", (el) => el.focus());
  };

  // An empty trip leaves its costs out until there is an expense, or someone asks to add one.
  const [addingExpense, setAddingExpense] = useState(false);
  const addFirstExpense = () => {
    setAddingExpense(true);
    waitForEl("[data-add-expense-toggle]", (el) => el.click());
  };

  const openCosts = () => {
    if (view !== "itinerary") selectView("itinerary");
    waitForEl("#costs-title", (el) => el.scrollIntoView({ behavior: scrollBehavior(), block: "start" }));
  };

  const swappableWith = (date: string) => days.filter((d) => d !== date && d >= liveToday);

  const sunOn = (date: string) => {
    if (date < liveToday) return undefined;
    const place = sunPlace(items, date, trip.atlasLocation);
    return place ? daySun(date, trip.timeZone, place) : undefined;
  };

  const timeline = (
    list: PlanItemDTO[],
    numbered: boolean,
    proposedAdditions: ProposedAddition[] = [],
    extra?: { freeWindows?: DayFreeWindow[]; freeWindowDate?: string; sun?: ReturnType<typeof daySun> },
  ) => (
    <Timeline
      items={list}
      numbers={numbered ? numbers : null}
      today={liveToday}
      nowMs={nowMs}
      currentId={liveDay.live?.current?.item.id}
      sun={extra?.sun}
      rain={rained}
      listed={listed}
      onOutcome={canEdit ? (i, outcome) => void changes.setOutcome(i, outcome) : undefined}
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
      onShiftTime={canEdit ? (i, delta) => void changes.shift(i, delta) : undefined}
      onMoveToDay={canEdit ? (i, d) => void changes.moveToDay(i, d) : undefined}
      onAskAi={canEdit && chatConfigured ? askAiAboutEvent : undefined}
      freeWindows={extra?.freeWindows}
      freeWindowDate={extra?.freeWindowDate}
      ideas={canEdit ? ideas : undefined}
      onPromoteIdeaAt={canEdit ? promoteIdeaAt : undefined}
      activeEventId={activeEventId ?? kbdEventId}
      proposedAdditions={proposedAdditions}
      editsByItemId={canEdit ? proposalView.editsByItemId : undefined}
      deletesByItemId={canEdit ? proposalView.deletesByItemId : undefined}
      proposalBusy={proposalBusy}
      isSharedTrip={isSharedTrip}
      recentCurrencies={data.recentCurrencies}
      defaultCurrency={defaultCurrency}
      stagedEdits={canEdit ? stagedEdits : undefined}
      onStageProposalOverride={canEdit ? handleStageOverride : undefined}
      onAskAiProposal={canEdit && chatConfigured ? askAiAboutProposal : undefined}
      onApplyProposalOp={canEdit ? (pid, oid, ov) => applyProposal(pid, oid, ov) : undefined}
      onDismissProposalOp={canEdit ? (pid, oid) => void dismissProposal(pid, oid) : undefined}
    />
  );

  const nonBookingProposals =
    view !== "bookings" ? (
      <>
        {canEdit && (proposalView.pendingCount > 0 || proposalConflicts.length > 0) ? (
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
            stagedOpIds={stagedOpIds}
            blockedOpIds={blockedOpIds}
            stepIndex={proposalStepIndex}
            stepTotal={proposalView.orderedTargets.length}
            onStepPrev={() => stepToProposal(proposalStepIndex - 1)}
            onStepNext={() => stepToProposal(proposalStepIndex + 1)}
            onJumpToTarget={jumpToProposalTarget}
            onApplyItem={(item) => void applyProposal(item.proposalId, item.opId)}
            onDismissItem={(item) => void dismissProposal(item.proposalId, item.opId)}
            onApplyGroup={(group: ProposalOverviewGroup) => {
              const itemsToApply = group.applicableItems.filter((i) => !blockedOpIds.has(i.opId));
              void runBatchProposal("apply", groupByProposal(itemsToApply), new Set(itemsToApply.map((i) => i.opId)), {
                partialConflictMsg: (n) => `Applied available ${group.shortLabel} changes; ${n} had conflicts.`,
                successMsg: `Applied ${group.shortLabel} changes.`,
              });
            }}
            onDismissGroup={(group: ProposalOverviewGroup) =>
              void runBatchProposal("dismiss", groupByProposal(group.items), new Set(group.items.map((i) => i.opId)), {
                refresh: true,
                successMsg: `Dismissed ${group.shortLabel} proposals.`,
              })
            }
            onApplyAll={() =>
              void runBatchProposal("apply", pendingProposalRequests(true, true), null, {
                partialConflictMsg: (n) => `Applied available changes; ${n} had conflicts.`,
                successMsg: "All proposed changes applied.",
              })
            }
            onDiscardAll={() =>
              void runBatchProposal("dismiss", pendingProposalRequests(false), null, {
                successMsg: "All proposed changes discarded.",
              })
            }
            onDismissConflicts={() => setProposalConflicts([])}
          />
        ) : null}
        {canEdit ? (
          <PrepIdeaProposals
            trip={trip}
            checklistOps={view === "ideas" ? [] : proposalView.checklistOps}
            ideaOps={view === "prep" ? [] : proposalView.ideaOps}
            promoteIdeaOps={view === "prep" ? [] : proposalView.promoteIdeaOps}
            busy={proposalBusy}
            stagedEdits={stagedEdits}
            onStageOverride={handleStageOverride}
            onBlockedChange={handleBlockedOpChange}
            onApply={(pid, oid, ov) => void applyProposal(pid, oid, ov)}
            onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
            onAskAi={canEdit && chatConfigured ? askAiAboutProposal : undefined}
          />
        ) : null}
      </>
    ) : null;

  return (
    <UnsentContext value={unsent}>
      <div className={styles.wrap} ref={root}>
        <div className={styles.planPane}>
          <article className={styles.trip} data-view={view}>
            <TripHeader
              trip={liveTrip}
              canEdit={canEdit}
              canManage={canManage}
              canCreateTrips={canCreateTrips}
              activeDay={day}
              cost={liveData.plannedTotals.length ? <TripHighlights data={liveData} onOpen={openCosts} /> : null}
              attention={attention.button}
              onAdd={() => panels.openAdd(all ? "" : day, "[data-add-top]")}
              onEdit={(trigger) => panels.openTrip("details", trigger)}
              onShare={(trigger) => panels.openShare(trigger)}
              onCopyRecommendations={() => void handleCopyRecommendations()}
              onDuplicatePlaces={canCreateTrips ? () => setDuplicateOpen(true) : undefined}
              onShowDeleted={canEdit ? () => setDeletedOpen(true) : undefined}
              deletedCount={recentlyDeleted.length}
              onOpenChat={canEdit ? () => (effectiveChatOpen ? closeChat() : openChat("[data-more]")) : undefined}
              pendingProposalCount={canEdit ? proposalView.pendingCount : 0}
              aiRunning={canEdit && Boolean(activeAiRun)}
              aiRunDetail={canEdit ? (activeAiRun?.currentDetail ?? null) : null}
              onOpenPalette={() => openPalette()}
              onTripSaved={canManage ? (summary) => applyTripSummary(summary) : undefined}
            />
            <TripViewNav
              selected={view}
              toBook={toBook.length}
              overdue={overdueCount}
              ideasCount={ideas.length}
              packedCount={checklist.filter((c) => c.packed).length}
              totalChecklist={checklist.length}
              onSelect={selectView}
              cost={<TripHighlights data={liveData} onOpen={openCosts} />}
            />
            {attention.panel}
            {canManage && proposalView.tripDetailOp ? (
              <TripProposalBanner
                trip={trip}
                proposalId={proposalView.tripDetailOp.proposalId}
                op={proposalView.tripDetailOp.op}
                busy={proposalBusy}
                recentCurrencies={data.recentCurrencies}
                stagedOverride={stagedEdits[proposalView.tripDetailOp.op.opId]}
                onStageOverride={handleStageOverride}
                onApply={(pid, oid, ov) => applyProposal(pid, oid, ov)}
                onDismiss={(pid, oid) => void dismissProposal(pid, oid)}
                onAskAi={canEdit && chatConfigured ? askAiAboutProposal : undefined}
              />
            ) : null}
            {nonBookingProposals}
            {view === "itinerary" ? (
              <DayStrip
                trip={liveTrip}
                days={days}
                byDate={byDate}
                nowMs={nowMs}
                currentId={liveDay.live?.current?.item.id}
                selected={day}
                onSelect={selectDay}
                proposedByDate={canEdit ? proposalView.pendingCountByDate : undefined}
                totalProposedCount={canEdit ? proposalView.pendingCount : 0}
                onOpenMap={() => setMapOpen(true)}
              />
            ) : null}

            <div className={styles.grid}>
              <div
                className={styles.mainColumn}
                {...(view === "itinerary"
                  ? { id: "trip-panel", role: "tabpanel", "aria-labelledby": `tab-${day}` }
                  : null)}
              >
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
                    onItemUpdated={(saved) => commitTripChange(saved)}
                    onItemsUpdated={(savedList) => commitTripChanges(savedList)}
                    onClearOverdueOptimistic={handleClearOverdueOptimistic}
                    onClearOverdueSucceeded={handleClearOverdueSucceeded}
                    onClearOverdueFailed={handleClearOverdueFailed}
                    onReviewDrafts={review}
                    onAdd={() => panels.openAdd("", "[data-bookings-add]")}
                  />
                ) : view === "ideas" ? (
                  <IdeasView
                    trip={liveTrip}
                    ideas={ideas}
                    canEdit={canEdit}
                    aiConfigured={chatConfigured}
                    defaultCurrency={defaultCurrency}
                    recentCurrencies={data.recentCurrencies}
                    onBrainstormWithAi={
                      canEdit && chatConfigured
                        ? () =>
                            launchAi(
                              null,
                              `Suggest 4–6 ideas for ${trip.destination} — good restaurants, sights, or flexible backups that fit my trip — and add them to my Ideas list.`,
                            )
                        : undefined
                    }
                    onPromoted={handleIdeaPromoted}
                    onIdeasChange={setIdeas}
                    onScheduleRefresh={scheduleRefresh}
                  />
                ) : view === "prep" ? (
                  <PrepView
                    trip={trip}
                    items={checklist}
                    canEdit={canEdit}
                    aiConfigured={chatConfigured}
                    onSuggestWithAi={
                      canEdit && chatConfigured
                        ? () =>
                            launchAi(
                              null,
                              `Put together a practical packing and prep checklist for ${trip.destination} (${trip.startDate} to ${trip.endDate}) based on what I have planned, skipping things I already listed.`,
                            )
                        : undefined
                    }
                    onChecklistChange={setChecklist}
                    onScheduleRefresh={scheduleRefresh}
                  />
                ) : (
                  <>
                    <div className={styles.main} ref={mainRef}>
                      {emptyTrip ? (
                        <EmptyTrip
                          onPlanWithAi={
                            canEdit && chatConfigured
                              ? () =>
                                  launchAi(
                                    null,
                                    `Plan my trip to ${trip.destination}, ${trip.startDate} to ${trip.endDate}, day by day.`,
                                  )
                              : undefined
                          }
                          onAddEvent={canEdit ? () => panels.openAdd(all ? "" : day, "[data-add-first]") : undefined}
                          onSaveIdea={canEdit ? saveFirstIdea : undefined}
                          onAddExpense={canEdit && !addingExpense ? addFirstExpense : undefined}
                        />
                      ) : null}
                      {liveTrip.status === "past" ? (
                        all ? (
                          <TripStoryCard trip={liveTrip} items={items} ideas={ideas} canEdit={canEdit} />
                        ) : null
                      ) : emptyTrip ? null : (
                        <SkyCard
                          expected={all || (day === liveToday && liveTrip.status === "ongoing")}
                          day={day}
                          live={liveDay}
                          listed={listed}
                          nextListed={nextListed}
                          ideas={ideas}
                          canEdit={canEdit}
                          changes={changes}
                          underway={liveTrip.status === "ongoing"}
                          tonight={Boolean(lodgingByNight.get(liveToday)?.length)}
                          weather={
                            places === null
                              ? undefined
                              : forecast && nowMs !== null
                                ? cardWeather(forecast, trip, items, liveToday, nowMs)
                                : null
                          }
                          onOpen={(i, trigger) => panels.openEvent(i, { trigger })}
                          onPromoteIdea={promoteIdeaAt}
                          onAskForOptions={
                            chatConfigured && online ? (question) => launchAi(null, question) : undefined
                          }
                        />
                      )}
                      {(emptyTrip ? [] : all ? days : [day]).map((d) => {
                        const list = byDate.get(d) ?? [];
                        const timed = list.filter((i) => i.sortInstant);
                        const unscheduled = list.filter((i) => !i.sortInstant);
                        const { timed: proposedTimed, unscheduled: proposedUnscheduled } = splitProposedAdditions(
                          canEdit ? (proposalView.additionsByDate.get(d) ?? []) : [],
                          canEdit ? stagedEdits : undefined,
                        );
                        const hasTimed = timed.length > 0 || proposedTimed.length > 0;
                        const hasUnscheduled = unscheduled.length > 0 || proposedUnscheduled.length > 0;
                        const outside = isOutside(trip, d);
                        const canSwap = canEdit && d >= liveToday && swappableWith(d).length > 0;
                        const better = drier.get(d);
                        return (
                          <DaySection
                            key={d}
                            title={fmtWeekday(d)}
                            sub={d === liveToday ? `${fmtShort(d)} · Today` : fmtShort(d)}
                            label={{ name: fmtDay(d), add: fmtWeekday(d) }}
                            note={hasTimed || hasUnscheduled ? undefined : "Nothing planned."}
                            outside={outside}
                            empty={!hasTimed && !hasUnscheduled}
                            dayNote={dayNotes[d] ?? null}
                            tripId={trip.id}
                            date={d}
                            canEditDayNote={canEdit}
                            onDayNoteSaved={(noteDate, saved) => {
                              setDayNotes((prev) => ({ ...prev, [noteDate]: saved }));
                              markOwnWrite();
                              scheduleRefresh();
                            }}
                            continuingLodging={continuingLodgingForDate(lodgingByNight, d)}
                            onOpenLodging={(itemId) => openLodging(`[data-stay-item="${itemId}"]`)(itemId)}
                            proposedCount={canEdit ? (proposalView.pendingCountByDate.get(d) ?? 0) : 0}
                            onQuickAdd={canEdit ? quickAdd : undefined}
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
                                ? () => launchAi(dayContextOf(d))
                                : undefined
                            }
                            onSwap={canSwap ? () => setSwap({ from: d }) : undefined}
                            weather={headingWeather(d)}
                            drier={
                              better && {
                                day: fmtWeekday(better.date),
                                event: better.item.title,
                                onSwap: () => setSwap({ from: d, with: better.date }),
                              }
                            }
                            highlightDay={d}
                          >
                            {hasTimed || hasUnscheduled ? (
                              <>
                                {hasTimed
                                  ? timeline(timed, true, proposedTimed, {
                                      freeWindows: computeDayFreeWindows(timed),
                                      freeWindowDate: d,
                                      sun: sunOn(d),
                                    })
                                  : null}
                                {hasUnscheduled ? (
                                  <>
                                    <SubHeading>Unscheduled</SubHeading>
                                    {timeline(unscheduled, true, proposedUnscheduled)}
                                  </>
                                ) : null}
                              </>
                            ) : null}
                          </DaySection>
                        );
                      })}
                      {[
                        {
                          title: "Undated flights",
                          note: "Flights still to be scheduled. Edit one to add a planned date or its times.",
                          list: undatedFlights,
                          additions: proposalView.undatedFlightAdditions,
                        },
                        {
                          title: "Undated",
                          note: "These events have no date. Edit one to place it on a day.",
                          list: undated,
                          additions: proposalView.undatedOtherAdditions,
                        },
                      ].map((s) =>
                        all && (s.list.length > 0 || (canEdit && s.additions.length > 0)) ? (
                          <DaySection
                            key={s.title}
                            title={s.title}
                            note={s.note}
                            proposedCount={canEdit ? s.additions.length : 0}
                          >
                            {timeline(s.list, false, canEdit ? s.additions : [])}
                          </DaySection>
                        ) : null,
                      )}
                      {(all ? days : [day]).some(
                        (d) => headingWeather(d) || byDate.get(d)?.some((i) => rained.has(i.id)),
                      ) ? (
                        <p className={styles.credit} data-print-hide>
                          <OpenMeteo>Weather data by Open-Meteo.com</OpenMeteo>
                        </p>
                      ) : null}
                    </div>
                    {emptyTrip && !liveData.expenses?.length && !addingExpense ? null : (
                      <CostsSection
                        data={liveData}
                        canManage={canManage}
                        canEdit={canEdit}
                        defaultCurrency={defaultCurrency}
                        onSetBudget={() => panels.openTrip("budget", "[data-set-budget]")}
                        onExchangeRatesChanged={(nextRates) => {
                          setExchangeRates(nextRates);
                          commitTripChange();
                        }}
                        onExpensesChanged={(nextExpenses) => {
                          setExpenses(nextExpenses);
                          markOwnWrite();
                        }}
                      />
                    )}
                  </>
                )}
              </div>
              <SidePlace>
                <MapPanel
                  covered={eventDocked || effectiveChatOpen}
                  open={mapOpen}
                  onClose={() => setMapOpen(false)}
                  day={day}
                  stops={stops}
                  items={all ? items : undefined}
                  focus={mapFocus}
                  onPin={(id) => {
                    const event = items.find((c) => c.id === id);
                    setMapOpen(false);
                    if (event) panels.openEvent(event);
                  }}
                  mapsKey={mapsKey}
                  vectorTileUrl={vectorTileUrl}
                  vectorGlyphsUrl={vectorGlyphsUrl}
                  onRoutedDriveMinutes={handleRoutedDriveMinutes}
                />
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
                    hasChecklist={checklist.length > 0}
                    hasIdeas={ideas.length > 0}
                    pendingProposalCount={proposalView.pendingCount}
                    proposalSummaries={proposalSummaries}
                    uiContext={{ activeView: view, activeDay: day }}
                    loading={effectiveChatOpen && !chatLoaded}
                    activeRun={activeAiRun}
                    onActiveRunChange={setActiveAiRun}
                    onRunCancelled={() => {
                      cancelledByThisTabRef.current = true;
                    }}
                    onRefreshTrip={() => router.refresh()}
                    covered={eventDocked}
                    chatContext={chatContext}
                    onClearContext={() => setChatContext(null)}
                    autoPrompt={autoPrompt}
                    focusRequest={chatFocusRequest}
                    onDirectChange={handleDirectChange}
                    onProposal={(proposal) => {
                      setPendingProposals((prev) => mergeProposalList(prev, proposal));
                      setProposalConflicts([]);
                      setProposalSummaries((prev) => ({
                        ...prev,
                        [proposal.id]: toProposalSummary(proposal, prev[proposal.id]),
                      }));
                    }}
                    onProposalUpdated={(proposal) => {
                      setPendingProposals((prev) => mergeProposalList(prev, proposal));
                      setProposalSummaries((prev) => ({
                        ...prev,
                        [proposal.id]: toProposalSummary(proposal, prev[proposal.id]),
                      }));
                    }}
                    onSelectReceipt={handleSelectReceipt}
                    onUndoDirectChange={undoDirectChange}
                    onCleared={() => {
                      for (const p of pendingProposals) markProposalSettled(p.id);
                      setChatMessages([]);
                      setPendingProposals([]);
                      setProposalConflicts([]);
                      setStagedEditsState({});
                      setBlockedOpIdsState([]);
                      setProposalSummaries({});
                    }}
                    onClose={closeChat}
                    triggerSelector={chatOpener}
                    onJumpToPlan={handleJumpToPlan}
                  />
                ) : null}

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
                    openingHours={data.openingHours}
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
                    triggerSelector={panels.panel.trigger ?? undefined}
                    prev={panels.previous}
                    next={panels.next}
                    guardRef={panels.guard}
                    onGo={(event) => panels.go(event)}
                    onClose={() => void panels.close()}
                    onExited={panels.exited}
                    onSaved={syncSavedEvent}
                    onCreated={(saved) => {
                      panels.created(saved);
                      toast({
                        message: `Event added${saved.coordinates?.source === "map_link" ? " and pinned on the map" : saved.mapUrl && !saved.coordinates ? ". The map link has no coordinates the app can read, so it is not on the map" : ""}.`,
                        quiet: true,
                      });
                    }}
                    onNotesSaved={syncSavedEvent}
                    onDuplicate={(i) => void duplicateEvent(i, true)}
                    onDelete={(i) => void panels.close().then(() => deleteEvent(i))}
                    onOutcome={canEdit ? (i, outcome) => void changes.setOutcome(i, outcome) : undefined}
                    onMoveToDay={canEdit ? (i, date) => void changes.moveToDay(i, date) : undefined}
                    onAskAi={canEdit && chatConfigured ? askAiAboutEvent : undefined}
                    onReview={canEdit ? async (i, reviewed) => (await review([i], reviewed))?.[0] ?? null : undefined}
                  />
                ) : null}
              </SidePlace>
            </div>
          </article>
        </div>

        {canEdit && !effectiveChatOpen && !panels.panel?.open && !mapOpen ? (
          <AskBar
            status={liveTrip.status}
            aiConfigured={chatConfigured}
            onSend={(message) => {
              if (!message) return openChat("[data-ask-input]");
              setChatOpener("[data-ask-input]");
              launchAi(null, message);
            }}
            onSearch={openPalette}
            onCommand={liveDay.command}
            answer={liveDay.answer ? <CommandAnswer live={liveDay} /> : null}
            onDismissAnswer={() => liveDay.setAnswer(null)}
            onAdd={() => panels.openAdd(all ? "" : day, "[data-ask-add]")}
          />
        ) : null}
        {deletedOpen && recentlyDeleted.length ? (
          <RecentlyDeleted items={recentlyDeleted} onRestore={restoreEvent} onClose={() => setDeletedOpen(false)} />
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
            onTripSaved={applyTripSummary}
            onExited={panels.exited}
          />
        ) : null}
        {swap && nowMs !== null ? (
          <SwapDays
            from={swap.from}
            initial={swap.with}
            choices={swappableWith(swap.from)}
            items={items}
            dayNotes={dayNotes}
            tripZone={trip.timeZone}
            nowMs={nowMs}
            listed={data.openingHours}
            changes={changes}
            onClose={() => setSwap(null)}
          />
        ) : null}
        <CommandPalette
          open={paletteOpen}
          initialQuery={paletteQuery}
          trip={trip}
          days={days}
          dayNotes={dayNotes}
          items={items}
          ideas={ideas}
          canEdit={canEdit}
          canCreateTrips={canCreateTrips}
          aiConfigured={chatConfigured}
          onClose={() => setPaletteOpen(false)}
          onSelectView={selectView}
          onSelectDay={(d) => selectDay(d, false)}
          onOpenEvent={(i) => panels.openEvent(i)}
          onAddEvent={() => panels.openAdd(all ? "" : day, "[data-add-top]")}
          onToggleChat={() => setChatState(!effectiveChatOpen || eventPanelOpen)}
          onCopyRecommendations={() => void handleCopyRecommendations()}
          onDuplicatePlaces={canCreateTrips ? () => setDuplicateOpen(true) : undefined}
        />
        {canCreateTrips && duplicateOpen ? (
          <DuplicatePlacesDialog
            trip={trip}
            items={items}
            ideas={ideas}
            triggerSelector="[data-more]"
            onClose={() => setDuplicateOpen(false)}
          />
        ) : null}
      </div>
    </UnsentContext>
  );
}

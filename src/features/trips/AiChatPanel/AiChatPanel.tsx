"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  aiMoneySchema,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_DRAFT_CHAT_MESSAGES,
  MAX_DRAFT_ITEMS,
  type ActiveAiRunDTO,
  type AiProposedItem,
  type AiStreamEvent,
  type BookingAttachment,
  type DirectChangeReceipt,
  type DraftTripState,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
  type ProposalOp,
  type TripChatMessageDTO,
  type TripChatStateDTO,
  type TripProposalDTO,
} from "@/shared/ai-chat";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { CheckIcon, MailIcon, NoteIcon, ResetIcon, SparkleIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import type { GmailConnectionState } from "@/shared/dto";
import { api } from "@/lib/api";
import { streamAiChat, streamAiRun } from "@/lib/ai-stream";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import { MessageBody } from "./MessageBody/MessageBody";
import styles from "./AiChatPanel.module.css";

export type AiChatContext =
  | { kind: "event"; itemId: string; title: string; date: string | null; dayLabel?: string | null }
  | { kind: "day"; date: string; label: string };

export type AiAutoPrompt = {
  id: number;
  text: string;
  context?: AiChatContext | null;
};

export type AiChatPanelProps =
  | {
      mode: "trip";
      tripId: string;
      tripTitle: string;
      hasItems: boolean;
      aiConfigured: boolean;
      gmailStatus?: GmailConnectionState;
      onGmailExpired?: () => void;
      initialMessages?: TripChatMessageDTO[];
      onMessagesChange?: (messages: TripChatMessageDTO[]) => void;
      pendingProposals?: TripProposalDTO[];
      liveItemVersions?: ReadonlyMap<string, number>;
      pendingProposalCount: number;
      loading?: boolean;
      activeRun?: ActiveAiRunDTO | null;
      onActiveRunChange?: (run: ActiveAiRunDTO | null) => void;
      onRunCancelled?: () => void;
      onRefreshTrip?: () => void;
      showJumpStrip?: boolean;
      chatContext?: AiChatContext | null;
      onClearContext?: () => void;
      autoPrompt?: AiAutoPrompt | null;
      focusRequest?: number;
      onClose?: () => void;
      onDirectChange: (receipt: DirectChangeReceipt) => void;
      onProposal: (proposal: TripProposalDTO) => void;
      onUndoDirectChange: (receipt: DirectChangeReceipt) => Promise<boolean | void>;
      onCleared: () => void;
      onJumpToPlan?: () => void;
    }
  | {
      mode: "draft";
      aiConfigured: boolean;
      gmailStatus?: GmailConnectionState;
      onGmailExpired?: () => void;
      draftTrip: Partial<DraftTripState>;
      draftItems: Array<{ opId: string; item: AiProposedItem }>;
      draftSnapshot?: PersistedNewTripDraft;
      messages: Array<{ role: "user" | "assistant"; content: string }>;
      onMessagesChange: (messages: Array<{ role: "user" | "assistant"; content: string }>) => void;
      onDraftProposal: (summary: string, ops: ProposalOp[]) => void;
      activeRun?: ActiveAiRunDTO | null;
      onActiveRunChange?: (run: ActiveAiRunDTO | null) => void;
      onSyncDraftFromServer?: (state: NewTripDraftStateDTO) => void;
      onJumpToPlan?: () => void;
    };

type ProposalBadge = { summary: string; count: number };
type UndoState = "idle" | "undoing" | "undone" | "error";
type StreamErrorState = { message: string; retryPrompt?: string; retryAttachment?: BookingAttachment | null };
type ToolStep = { id: number; step: string; detail: string; count?: number; done: boolean };

function appendToolStep(prev: ToolStep[], event: { step: string; detail: string; count?: number }): ToolStep[] {
  const completed = prev.map((s) => (s.done ? s : { ...s, done: true }));
  const last = completed[completed.length - 1];
  if (last && last.step === event.step && last.detail === event.detail) {
    return [...completed.slice(0, -1), { ...last, count: event.count ?? last.count, done: false }];
  }
  return [
    ...completed,
    { id: completed.length + 1, step: event.step, detail: event.detail, count: event.count, done: false },
  ];
}

const EMPTY_PLAN_STARTERS = [
  "5 days in Kyoto this spring",
  "Long weekend beach trip",
  "Help me pick a destination",
] as const;

/** A trip that exists (destination and dates set) but has no events yet. */
const EMPTY_TRIP_STARTERS = [
  "Sketch a day-by-day outline",
  "Find a place to stay",
  "Suggest things to do on Day 1",
] as const;

const EXISTING_PLAN_STARTERS = [
  "Check my schedule for gaps",
  "Suggest dinner spots for Day 1",
  "Estimate a realistic budget",
] as const;

const EVENT_QUICK_ACTIONS = ["Suggest alternatives nearby", "Shift time", "Add a stop before this"] as const;
const DAY_QUICK_ACTIONS = ["Fill open gaps", "Rebalance pace"] as const;
const TRIP_SCAN_GMAIL_PROMPT =
  "Search my Gmail for flight, hotel, car rental, and reservation confirmations matching this trip's destination and dates, and propose updates or missing bookings.";
const DRAFT_SCAN_GMAIL_PROMPT = "Search my Gmail for upcoming travel booking confirmations and draft a trip from them.";
const DEFAULT_BOOKING_ATTACHMENT_PROMPT =
  "Extract the booking details from this confirmation and propose itinerary updates.";
const MAX_BOOKING_PDF_BYTES = 2 * 1024 * 1024;
const MAX_BOOKING_TEXT_CHARS = 24_000;

function formatAttachmentMarker(att: BookingAttachment): string {
  return att.kind === "pdf" ? `[Attached PDF: ${att.label}]` : "[Attached booking confirmation text]";
}

function formatContextChipLabel(ctx: AiChatContext): string {
  if (ctx.kind === "event") {
    return ctx.dayLabel ? `${ctx.title} · ${ctx.dayLabel}` : ctx.title;
  }
  return ctx.label;
}

function buildContextPrefix(ctx: AiChatContext): string {
  if (ctx.kind === "event") {
    const where = ctx.dayLabel ? ` on ${ctx.dayLabel}` : ctx.date ? ` on ${ctx.date}` : "";
    return `[About event "${ctx.title}" (id: ${ctx.itemId})${where}]\n`;
  }
  return `[About ${ctx.label} (${ctx.date})]\n`;
}

function parseUserMessageContext(content: string): { contextLabel: string | null; body: string } {
  const eventMatch = content.match(/^\[About event "(.+?)" \(id: [^)]+\)(?: on ([^\]]+))?\]\n([\s\S]*)$/);
  if (eventMatch) {
    const title = eventMatch[1]!.trim();
    const where = eventMatch[2]?.trim();
    return {
      contextLabel: where ? `${title} · ${where}` : title,
      body: eventMatch[3]!,
    };
  }
  const dayMatch = content.match(/^\[About ([^\]]+?)(?: \(\d{4}-\d{2}-\d{2}\))?\]\n([\s\S]*)$/);
  if (dayMatch) {
    return {
      contextLabel: dayMatch[1]!.trim(),
      body: dayMatch[2]!,
    };
  }
  return { contextLabel: null, body: content };
}

let localIdSeq = 0;
function nextLocalId(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}-${localIdSeq}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function receiptKey(r: DirectChangeReceipt): string {
  return `${r.itemId}:${r.itemVersion}:${r.kind}`;
}

function clampChatContent(text: string): string {
  if (text.length <= MAX_CHAT_MESSAGE_CHARS) return text;
  return `${text.slice(0, MAX_CHAT_MESSAGE_CHARS - 1)}…`;
}

/** Keeps draftTrip compliant with `draftTripStatePartialSchema` even while the user is mid-typing a budget. */
function sanitizeDraftTrip(raw: Partial<DraftTripState>): Partial<DraftTripState> {
  const out: Partial<DraftTripState> = {};
  if (raw.title && raw.title.trim()) out.title = raw.title.trim().slice(0, 120);
  if (raw.destination && raw.destination.trim()) out.destination = raw.destination.trim().slice(0, 160);
  if (raw.startDate && raw.startDate.trim()) out.startDate = raw.startDate.trim().slice(0, 10);
  if (raw.endDate && raw.endDate.trim()) out.endDate = raw.endDate.trim().slice(0, 10);
  if (raw.timeZone && raw.timeZone.trim()) out.timeZone = raw.timeZone.trim().slice(0, 100);
  if (raw.budget === null) {
    out.budget = null;
  } else if (raw.budget) {
    const parsed = aiMoneySchema.safeParse(raw.budget);
    if (parsed.success) out.budget = parsed.data;
  }
  return out;
}

/**
 * In-app AI Planner chat panel (`CHAT-1`–`CHAT-7`), used in both `/trips/new` (`mode="draft"`)
 * and the expandable `/trips/[tripId]` split dock (`mode="trip"`).
 */
export function AiChatPanel(props: AiChatPanelProps) {
  const headingId = useId();
  const inputId = useId();
  const privacyId = useId();
  const pasteInputId = useId();
  const attachMenuId = useId();

  const isTripMode = props.mode === "trip";
  const tripId = isTripMode ? props.tripId : null;
  const initialTripMessages = isTripMode ? props.initialMessages : undefined;

  const [tripMessages, setTripMessages] = useState<TripChatMessageDTO[]>(() =>
    isTripMode ? (props.initialMessages ?? []) : [],
  );
  const [prevInitialMessages, setPrevInitialMessages] = useState(initialTripMessages);
  const [loadedTripId, setLoadedTripId] = useState<string | null>(null);
  const [fetchedConfigured, setFetchedConfigured] = useState<{ tripId: string; value: boolean } | null>(null);
  const [fetchedGmailStatus, setFetchedGmailStatus] = useState<{ tripId: string; value: GmailConnectionState } | null>(
    null,
  );
  const [expiredMidTurn, setExpiredMidTurn] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [toolSteps, setToolSteps] = useState<ToolStep[]>([]);
  const [liveReceipts, setLiveReceipts] = useState<DirectChangeReceipt[]>([]);
  const [liveProposal, setLiveProposal] = useState<ProposalBadge | null>(null);
  const [proposalMetaById, setProposalMetaById] = useState<Record<string, ProposalBadge>>({});
  const [draftProposalByIndex, setDraftProposalByIndex] = useState<Record<number, ProposalBadge>>({});
  const [undoStates, setUndoStates] = useState<Record<string, UndoState>>({});
  const [errorState, setErrorState] = useState<StreamErrorState | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [selfActiveRun, setSelfActiveRun] = useState<{ tripId: string; value: ActiveAiRunDTO | null } | null>(null);
  const [bookingAttachment, setBookingAttachment] = useState<BookingAttachment | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pastePanelOpen, setPastePanelOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");
  const [parsingPdf, setParsingPdf] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);
  const keepClearBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const attachWrapRef = useRef<HTMLDivElement | null>(null);
  const attachBtnRef = useRef<HTMLButtonElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const pasteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottomRef = useRef(true);
  const streamingRef = useRef(false);
  const unmountedRef = useRef(false);
  const currentRunIdRef = useRef<string | null>(null);
  const attachedRunIdRef = useRef<string | null>(null);
  const isCancelledRef = useRef(false);
  const lastAutoPromptIdRef = useRef<number | null>(null);
  const tripMessagesRef = useRef(tripMessages);
  useEffect(() => {
    tripMessagesRef.current = tripMessages;
  }, [tripMessages]);

  const commitTripMessages = useCallback(
    (updater: (prev: TripChatMessageDTO[]) => TripChatMessageDTO[]) => {
      const next = updater(tripMessagesRef.current);
      tripMessagesRef.current = next;
      setTripMessages(next);
      if (props.mode === "trip") props.onMessagesChange?.(next);
    },
    [props],
  );

  // Sync parent-supplied initialMessages when idle, or when server history arrives during reconnect.
  if (isTripMode && initialTripMessages !== prevInitialMessages) {
    setPrevInitialMessages(initialTripMessages);
    if (initialTripMessages !== undefined && (!streaming || initialTripMessages.length >= tripMessages.length)) {
      setTripMessages(initialTripMessages);
    }
  }

  const resolvedConfigured =
    isTripMode && fetchedConfigured?.tripId === tripId ? fetchedConfigured.value : props.aiConfigured;
  const resolvedGmailStatus: GmailConnectionState = expiredMidTurn
    ? "expired"
    : isTripMode && fetchedGmailStatus?.tripId === tripId
      ? fetchedGmailStatus.value
      : (props.gmailStatus ?? "disconnected");
  const reconnectReturnTo = isTripMode ? `/trips/${props.tripId}?chat=1` : "/trips/new";
  const scanGmailPrompt = isTripMode ? TRIP_SCAN_GMAIL_PROMPT : DRAFT_SCAN_GMAIL_PROMPT;
  const loadingHistory =
    isTripMode && (props.loading === true || (initialTripMessages === undefined && loadedTripId !== tripId));

  const parentPendingProposals = isTripMode ? props.pendingProposals : undefined;
  const resolvedActiveRun: ActiveAiRunDTO | null = isTripMode
    ? props.activeRun !== undefined
      ? props.activeRun
      : selfActiveRun?.tripId === tripId
        ? selfActiveRun.value
        : null
    : (props.activeRun ?? null);
  const privateRun = resolvedActiveRun?.status === "running" && !resolvedActiveRun.canStream ? resolvedActiveRun : null;
  const proposalBadges = useMemo(() => {
    if (!parentPendingProposals || parentPendingProposals.length === 0) return proposalMetaById;
    const merged: Record<string, ProposalBadge> = { ...proposalMetaById };
    for (const p of parentPendingProposals) {
      merged[p.id] = {
        summary: p.summary,
        count: p.ops.filter((o) => o.status === "pending").length || p.ops.length,
      };
    }
    return merged;
  }, [parentPendingProposals, proposalMetaById]);

  // Self-load persisted chat state when `mode="trip"` and `initialMessages` is omitted.
  useEffect(() => {
    if (!isTripMode || !tripId || initialTripMessages !== undefined) return;
    let cancelled = false;
    void api<TripChatStateDTO>("GET", `/api/trips/${tripId}/chat`).then((res) => {
      if (cancelled) return;
      setLoadedTripId(tripId);
      if (res.ok) {
        setTripMessages(res.data.messages);
        setFetchedConfigured({ tripId, value: res.data.aiConfigured });
        setFetchedGmailStatus({ tripId, value: res.data.gmailStatus });
        setSelfActiveRun({ tripId, value: res.data.activeRun });
        if (props.mode === "trip") props.onActiveRunChange?.(res.data.activeRun);
        setErrorState(null);
        setConflictNotice(null);
        const byId: Record<string, ProposalBadge> = {};
        for (const p of res.data.pendingProposals) {
          byId[p.id] = { summary: p.summary, count: p.ops.filter((o) => o.status === "pending").length };
        }
        setProposalMetaById((prev) => ({ ...byId, ...prev }));
      } else {
        setErrorState({ message: res.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isTripMode, tripId, initialTripMessages, props]);

  // Detach active SSE stream on unmount or trip switch (never cancels server background run).
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      abortRef.current?.abort();
      abortRef.current = null;
      setConflictNotice(null);
    };
  }, [tripId]);

  useEffect(() => {
    if (confirmClear) keepClearBtnRef.current?.focus();
  }, [confirmClear]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    requestAnimationFrame(() => attachWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
    const onPointerDown = (e: PointerEvent) => {
      if (attachWrapRef.current && !attachWrapRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAttachMenuOpen(false);
        attachBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [attachMenuOpen]);

  async function handlePdfFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAttachmentError(null);
    if (file.size <= 0) {
      setAttachmentError("That PDF file is empty.");
      return;
    }
    if (file.size > MAX_BOOKING_PDF_BYTES) {
      setAttachmentError("PDF files must be 2 MB or smaller.");
      return;
    }
    setParsingPdf(true);
    const fd = new FormData();
    fd.append("file", file);
    if (props.mode === "trip") {
      fd.append("tripId", props.tripId);
    }
    const res = await api<{ filename: string; text: string }>("POST", "/api/ai/parse-booking-pdf", fd);
    if (unmountedRef.current) return;
    setParsingPdf(false);
    if (!res.ok) {
      setAttachmentError(res.message);
      return;
    }
    setBookingAttachment({ kind: "pdf", label: res.data.filename, text: res.data.text });
    setPastePanelOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function handleAttachPastedText() {
    const trimmed = pasteDraft.trim();
    if (!trimmed) return;
    setBookingAttachment({
      kind: "text",
      label: "Pasted confirmation",
      text: trimmed.slice(0, MAX_BOOKING_TEXT_CHARS),
    });
    setPasteDraft("");
    setPastePanelOpen(false);
    setAttachmentError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, []);

  const messageCount = isTripMode ? tripMessages.length : props.messages.length;

  // Auto-scroll when new content arrives and the user hasn't scrolled up to read earlier messages.
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messageCount, streamingText, toolSteps, liveReceipts.length, liveProposal, streaming]);

  function onThreadScroll() {
    const el = threadRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 64;
  }

  const tripHasItems = isTripMode && props.hasItems;
  const starters = !isTripMode ? EMPTY_PLAN_STARTERS : tripHasItems ? EXISTING_PLAN_STARTERS : EMPTY_TRIP_STARTERS;

  function focusComposerOrClose() {
    requestAnimationFrame(() => {
      if (textareaRef.current && !textareaRef.current.disabled) {
        textareaRef.current.focus();
      } else {
        closeBtnRef.current?.focus();
      }
    });
  }

  async function stopStreaming() {
    if (cancelling) return;
    setCancelling(true);
    isCancelledRef.current = true;
    if (isTripMode) props.onRunCancelled?.();
    try {
      let targetRunId = currentRunIdRef.current ?? resolvedActiveRun?.id ?? null;
      if (!targetRunId) {
        if (isTripMode) {
          const stateRes = await api<TripChatStateDTO>("GET", `/api/trips/${props.tripId}/chat`);
          if (stateRes.ok) targetRunId = stateRes.data.activeRun?.id ?? null;
        } else {
          const stateRes = await api<NewTripDraftStateDTO>("GET", "/api/ai/draft");
          if (stateRes.ok) targetRunId = stateRes.data.activeRun?.id ?? null;
        }
      }
      abortRef.current?.abort();
      abortRef.current = null;
      if (targetRunId) {
        const cancelUrl = isTripMode
          ? `/api/trips/${props.tripId}/chat/runs/${encodeURIComponent(targetRunId)}/cancel`
          : `/api/ai/chat/draft/runs/${encodeURIComponent(targetRunId)}/cancel`;
        const cancelRes = await api<{ cancelled: boolean; runId: string }>("POST", cancelUrl);
        if (!cancelRes.ok && !unmountedRef.current) {
          setErrorState({ message: cancelRes.message });
        }
      }
      if (!unmountedRef.current) {
        currentRunIdRef.current = null;
        attachedRunIdRef.current = null;
        streamingRef.current = false;
        setStreaming(false);
        setStreamingText("");
        setToolSteps([]);
        setLiveReceipts([]);
        setLiveProposal(null);
        if (props.mode === "trip") {
          setSelfActiveRun({ tripId: props.tripId, value: null });
          props.onActiveRunChange?.(null);
          props.onRefreshTrip?.();
        } else {
          props.onActiveRunChange?.(null);
        }
      }
    } finally {
      if (!unmountedRef.current) {
        setCancelling(false);
        isCancelledRef.current = false;
        focusComposerOrClose();
      }
    }
  }

  async function handleUndo(receipt: DirectChangeReceipt) {
    if (!isTripMode) return;
    const key = receiptKey(receipt);
    setUndoStates((prev) => ({ ...prev, [key]: "undoing" }));
    try {
      const ok = await props.onUndoDirectChange(receipt);
      setUndoStates((prev) => ({ ...prev, [key]: ok === false ? "error" : "undone" }));
    } catch {
      setUndoStates((prev) => ({ ...prev, [key]: "error" }));
    }
  }

  async function handleConfirmClear() {
    if (!isTripMode || clearing) return;
    setClearing(true);
    setErrorState(null);
    setConflictNotice(null);
    const res = await api<void>("DELETE", `/api/trips/${props.tripId}/chat`);
    setClearing(false);
    setConfirmClear(false);
    if (!res.ok) {
      setErrorState({ message: res.message });
      return;
    }
    currentRunIdRef.current = null;
    attachedRunIdRef.current = null;
    setSelfActiveRun({ tripId: props.tripId, value: null });
    props.onActiveRunChange?.(null);
    commitTripMessages(() => []);
    setProposalMetaById({});
    setUndoStates({});
    props.onCleared();
    focusComposerOrClose();
  }

  type TripStreamTurn = {
    text: string;
    receipts: DirectChangeReceipt[];
    proposal: { id: string; badge: ProposalBadge } | null;
    proposalIds: Set<string>;
    gotDone: boolean;
    gotCancelled: boolean;
    gotError: boolean;
    gotForbidden: boolean;
    retryPrompt?: string;
  };

  function createTripTurn(retryPrompt?: string): TripStreamTurn {
    return {
      text: "",
      receipts: [],
      proposal: null,
      proposalIds: new Set(),
      gotDone: false,
      gotCancelled: false,
      gotError: false,
      gotForbidden: false,
      retryPrompt,
    };
  }

  function applyTripStreamEvent(event: AiStreamEvent, turn: TripStreamTurn) {
    if (props.mode !== "trip" || unmountedRef.current) return;
    if (event.type === "run_started") {
      currentRunIdRef.current = event.runId;
      attachedRunIdRef.current = event.runId;
      const runInfo: ActiveAiRunDTO =
        resolvedActiveRun && resolvedActiveRun.id === event.runId
          ? resolvedActiveRun
          : {
              id: event.runId,
              status: "running",
              currentStep: null,
              currentDetail: null,
              startedAt: nowIso(),
              canStream: true,
              canCancel: true,
            };
      setSelfActiveRun({ tripId: props.tripId, value: runInfo });
      props.onActiveRunChange?.(runInfo);
    } else if (event.type === "token") {
      turn.text += event.text;
      setStreamingText(turn.text);
      setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
    } else if (event.type === "tool_status") {
      setToolSteps((prev) => appendToolStep(prev, event));
    } else if (event.type === "direct_change") {
      if (!turn.receipts.some((r) => receiptKey(r) === receiptKey(event.receipt))) {
        turn.receipts = [...turn.receipts, event.receipt];
        setLiveReceipts(turn.receipts);
        props.onDirectChange(event.receipt);
      }
    } else if (event.type === "proposal") {
      if (!turn.proposalIds.has(event.proposal.id)) {
        turn.proposalIds.add(event.proposal.id);
        const badge: ProposalBadge = {
          summary: event.proposal.summary,
          count: event.proposal.ops.filter((o) => o.status === "pending").length || event.proposal.ops.length,
        };
        turn.proposal = { id: event.proposal.id, badge };
        setLiveProposal(badge);
        setProposalMetaById((prev) => ({ ...prev, [event.proposal.id]: badge }));
        props.onProposal(event.proposal);
      }
    } else if (event.type === "done") {
      turn.gotDone = true;
      currentRunIdRef.current = null;
      attachedRunIdRef.current = null;
      setSelfActiveRun({ tripId: props.tripId, value: null });
      props.onActiveRunChange?.(null);
      const fallbackMeta =
        turn.receipts.length > 0 || turn.proposal
          ? {
              ...(turn.receipts.length > 0 ? { directChanges: turn.receipts } : {}),
              ...(turn.proposal ? { proposalId: turn.proposal.id } : {}),
            }
          : null;
      const finalMsg: TripChatMessageDTO =
        "id" in event.message
          ? {
              ...event.message,
              metadata: event.message.metadata ?? fallbackMeta,
            }
          : {
              id: nextLocalId("local-assistant"),
              role: "assistant",
              content: event.message.content || turn.text,
              metadata: fallbackMeta,
              createdAt: nowIso(),
            };
      commitTripMessages((prev) => (prev.some((m) => m.id === finalMsg.id) ? prev : [...prev, finalMsg]));
      setStreamingText("");
      setToolSteps([]);
      setLiveReceipts([]);
      setLiveProposal(null);
    } else if (event.type === "gmail_expired") {
      setExpiredMidTurn(event.message);
      props.onGmailExpired?.();
    } else if (event.type === "cancelled") {
      turn.gotCancelled = true;
      currentRunIdRef.current = null;
      attachedRunIdRef.current = null;
      setSelfActiveRun({ tripId: props.tripId, value: null });
      props.onActiveRunChange?.(null);
      setStreamingText("");
      setToolSteps([]);
      setLiveReceipts([]);
      setLiveProposal(null);
    } else if (event.type === "error") {
      turn.gotError = true;
      currentRunIdRef.current = null;
      attachedRunIdRef.current = null;
      if (event.code === "forbidden") {
        turn.gotForbidden = true;
        setStreamingText("");
        setToolSteps([]);
        setLiveReceipts([]);
        setLiveProposal(null);
        setErrorState(null);
        return;
      }
      setSelfActiveRun({ tripId: props.tripId, value: null });
      props.onActiveRunChange?.(null);
      setErrorState({ message: event.message, ...(turn.retryPrompt ? { retryPrompt: turn.retryPrompt } : {}) });
    }
  }

  async function reloadTripChatState(refreshTrip = false): Promise<TripChatStateDTO | null> {
    if (props.mode !== "trip" || unmountedRef.current) return null;
    const stateRes = await api<TripChatStateDTO>("GET", `/api/trips/${props.tripId}/chat`);
    if (unmountedRef.current || !stateRes.ok) return null;
    commitTripMessages(() => stateRes.data.messages);
    setFetchedConfigured({ tripId: props.tripId, value: stateRes.data.aiConfigured });
    setFetchedGmailStatus({ tripId: props.tripId, value: stateRes.data.gmailStatus });
    const byId: Record<string, ProposalBadge> = {};
    for (const p of stateRes.data.pendingProposals) {
      byId[p.id] = { summary: p.summary, count: p.ops.filter((o) => o.status === "pending").length };
      props.onProposal(p);
    }
    setProposalMetaById((prev) => ({ ...byId, ...prev }));
    setSelfActiveRun({ tripId: props.tripId, value: stateRes.data.activeRun });
    props.onActiveRunChange?.(stateRes.data.activeRun);
    if (refreshTrip) props.onRefreshTrip?.();
    return stateRes.data;
  }

  async function attachToActiveRun(run: ActiveAiRunDTO) {
    if (props.mode !== "trip" || !run.canStream || streamingRef.current || attachedRunIdRef.current === run.id) return;
    if (unmountedRef.current) return;

    attachedRunIdRef.current = run.id;
    currentRunIdRef.current = run.id;
    setErrorState(null);
    setConfirmClear(false);
    setStreaming(true);
    streamingRef.current = true;
    setStreamingText("");
    setToolSteps([]);
    setLiveReceipts([]);
    setLiveProposal(null);
    stickToBottomRef.current = true;

    const controller = new AbortController();
    abortRef.current = controller;
    const turn = createTripTurn();

    const res = await streamAiRun(`/api/trips/${props.tripId}/chat/stream?runId=${encodeURIComponent(run.id)}`, {
      signal: controller.signal,
      onEvent: (event) => applyTripStreamEvent(event, turn),
    });

    if (unmountedRef.current) return;
    if (abortRef.current === controller) abortRef.current = null;
    streamingRef.current = false;
    attachedRunIdRef.current = null;
    currentRunIdRef.current = null;
    setStreaming(false);
    setToolSteps([]);
    setStreamingText("");
    setLiveReceipts([]);
    setLiveProposal(null);

    if (
      (res.ok && res.ended) ||
      turn.gotForbidden ||
      (!res.ok && !res.aborted && (res.status === 403 || res.code === "forbidden"))
    ) {
      await reloadTripChatState(Boolean(res.ok && res.ended));
      return;
    }
    if (!res.ok && !res.aborted) {
      setSelfActiveRun({ tripId: props.tripId, value: null });
      props.onActiveRunChange?.(null);
      setErrorState({ message: res.message });
      return;
    }
    if (turn.gotDone) {
      props.onRefreshTrip?.();
    }
  }

  const attachToActiveRunRef = useRef(attachToActiveRun);
  useEffect(() => {
    attachToActiveRunRef.current = attachToActiveRun;
  });

  // Auto-reconnect to any streamable active run when opening/mounting in trip or draft mode.
  const activeRunId = resolvedActiveRun?.id ?? null;
  const activeRunStatus = resolvedActiveRun?.status ?? null;
  const activeRunCanStream = resolvedActiveRun?.canStream ?? false;
  useEffect(() => {
    if (!isTripMode || !tripId || loadingHistory) return;
    if (activeRunStatus !== "running" || !activeRunId || !activeRunCanStream) return;
    if (streamingRef.current || attachedRunIdRef.current === activeRunId || isCancelledRef.current) return;
    void attachToActiveRunRef.current(resolvedActiveRun!);
  }, [isTripMode, tripId, loadingHistory, activeRunId, activeRunStatus, activeRunCanStream, resolvedActiveRun]);

  async function reloadDraftStateFromServer(): Promise<NewTripDraftStateDTO | null> {
    if (props.mode !== "draft" || unmountedRef.current) return null;
    const stateRes = await api<NewTripDraftStateDTO>("GET", "/api/ai/draft");
    if (unmountedRef.current || !stateRes.ok) return null;
    props.onSyncDraftFromServer?.(stateRes.data);
    return stateRes.data;
  }

  async function attachToDraftActiveRun(run: ActiveAiRunDTO) {
    if (props.mode !== "draft" || streamingRef.current || attachedRunIdRef.current === run.id) return;
    if (unmountedRef.current) return;

    attachedRunIdRef.current = run.id;
    currentRunIdRef.current = run.id;
    setErrorState(null);
    setConfirmClear(false);
    setStreaming(true);
    streamingRef.current = true;
    setStreamingText("");
    setToolSteps([]);
    setLiveReceipts([]);
    setLiveProposal(null);
    stickToBottomRef.current = true;

    const draftTurn = {
      text: "",
      proposal: null as ProposalBadge | null,
      gotDone: false,
      gotCancelled: false,
      gotError: false,
    };

    const controller = new AbortController();
    abortRef.current = controller;

    const res = await streamAiRun(`/api/ai/chat/draft/stream?runId=${encodeURIComponent(run.id)}`, {
      signal: controller.signal,
      onEvent: (event) => {
        if (props.mode !== "draft" || unmountedRef.current) return;
        if (event.type === "run_started") {
          currentRunIdRef.current = event.runId;
          attachedRunIdRef.current = event.runId;
        } else if (event.type === "token") {
          draftTurn.text += event.text;
          setStreamingText(draftTurn.text);
          setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
        } else if (event.type === "tool_status") {
          setToolSteps((prev) => appendToolStep(prev, event));
        } else if (event.type === "draft_proposal") {
          const badge: ProposalBadge = { summary: event.summary, count: event.ops.length };
          draftTurn.proposal = badge;
          setLiveProposal(badge);
          props.onDraftProposal(event.summary, event.ops);
        } else if (event.type === "done") {
          draftTurn.gotDone = true;
          currentRunIdRef.current = null;
          attachedRunIdRef.current = null;
        } else if (event.type === "gmail_expired") {
          setExpiredMidTurn(event.message);
          props.onGmailExpired?.();
        } else if (event.type === "cancelled") {
          draftTurn.gotCancelled = true;
          currentRunIdRef.current = null;
          attachedRunIdRef.current = null;
          props.onActiveRunChange?.(null);
        } else if (event.type === "error") {
          draftTurn.gotError = true;
          currentRunIdRef.current = null;
          attachedRunIdRef.current = null;
          props.onActiveRunChange?.(null);
          setErrorState({ message: event.message });
        }
      },
    });

    if (unmountedRef.current) return;
    if (abortRef.current === controller) abortRef.current = null;

    if (draftTurn.gotDone || (res.ok && res.ended)) {
      const synced = await reloadDraftStateFromServer();
      if (unmountedRef.current) return;
      if (!synced) props.onActiveRunChange?.(null);
    }

    streamingRef.current = false;
    attachedRunIdRef.current = null;
    currentRunIdRef.current = null;
    setStreaming(false);
    setToolSteps([]);
    setStreamingText("");
    setLiveProposal(null);

    if (draftTurn.gotDone || (res.ok && res.ended)) {
      return;
    }
    if (!res.ok && !res.aborted) {
      props.onActiveRunChange?.(null);
      setErrorState({ message: res.message });
    }
  }

  const attachToDraftRunRef = useRef(attachToDraftActiveRun);
  useEffect(() => {
    attachToDraftRunRef.current = attachToDraftActiveRun;
  });

  useEffect(() => {
    if (isTripMode) return;
    if (activeRunStatus !== "running" || !activeRunId) return;
    if (streamingRef.current || attachedRunIdRef.current === activeRunId || isCancelledRef.current) return;
    void attachToDraftRunRef.current(resolvedActiveRun!);
  }, [isTripMode, activeRunId, activeRunStatus, resolvedActiveRun]);

  async function sendPrompt(
    rawText: string,
    explicitContext?: AiChatContext | null,
    explicitAttachment?: BookingAttachment | null,
  ) {
    const activeAttachment = explicitAttachment !== undefined ? explicitAttachment : bookingAttachment;
    const rawTrimmed = rawText.trim();
    const text = rawTrimmed || (activeAttachment ? DEFAULT_BOOKING_ATTACHMENT_PROMPT : "");
    if (!text || !resolvedConfigured || streamingRef.current || privateRun) return;
    const activeCtx =
      explicitContext !== undefined ? explicitContext : props.mode === "trip" ? (props.chatContext ?? null) : null;
    const withContext = activeCtx ? `${buildContextPrefix(activeCtx)}${text}` : text;
    const bounded = withContext.slice(0, MAX_CHAT_MESSAGE_CHARS);
    const displayContent = activeAttachment
      ? clampChatContent(`${bounded}\n${formatAttachmentMarker(activeAttachment)}`)
      : bounded;
    if (props.mode === "trip" && activeCtx) {
      props.onClearContext?.();
    }

    if (explicitAttachment === undefined) {
      setBookingAttachment(null);
    }
    setAttachMenuOpen(false);
    setPastePanelOpen(false);
    setAttachmentError(null);
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setErrorState(null);
    setConflictNotice(null);
    setConfirmClear(false);
    setStreaming(true);
    streamingRef.current = true;
    setStreamingText("");
    setToolSteps([]);
    setLiveReceipts([]);
    setLiveProposal(null);
    stickToBottomRef.current = true;

    const controller = new AbortController();
    abortRef.current = controller;

    if (props.mode === "trip") {
      const optimisticId = nextLocalId("optimistic-user");
      const optimisticUser: TripChatMessageDTO = {
        id: optimisticId,
        role: "user",
        content: displayContent,
        metadata: null,
        createdAt: nowIso(),
      };
      commitTripMessages((prev) => [...prev, optimisticUser]);

      const turn = createTripTurn(bounded);

      const res = await streamAiChat(
        `/api/trips/${props.tripId}/chat`,
        {
          message: bounded,
          ...(activeAttachment ? { bookingAttachment: activeAttachment } : {}),
        },
        {
          signal: controller.signal,
          onEvent: (event) => applyTripStreamEvent(event, turn),
        },
      );

      // Unmount / dock close only detaches the browser SSE listener; never clobber parent run state.
      if (unmountedRef.current) return;

      if (abortRef.current === controller) abortRef.current = null;
      streamingRef.current = false;
      currentRunIdRef.current = null;
      attachedRunIdRef.current = null;
      setStreaming(false);
      setToolSteps([]);

      // 409 ai_run_in_progress: restore trimmed prompt with calm notice, reload state, and attach cleanly.
      if (!res.ok && !res.aborted && res.status === 409 && res.code === "ai_run_in_progress") {
        commitTripMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        setStreamingText("");
        setLiveReceipts([]);
        setLiveProposal(null);
        setInput((prev) => (prev.trim() ? prev : rawTrimmed));
        if (activeAttachment) setBookingAttachment(activeAttachment);
        requestAnimationFrame(() => resizeTextarea());
        setConflictNotice("The AI Planner is already working on this trip — your message was kept in the box below.");
        const state = await reloadTripChatState(false);
        if (state?.activeRun && state.activeRun.canStream) {
          void attachToActiveRunRef.current(state.activeRun);
        }
        return;
      }

      const hasPartial = Boolean(turn.text.trim() || turn.receipts.length > 0 || turn.proposal);
      if (!res.ok && !res.aborted) {
        if (!hasPartial) {
          commitTripMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        }
        setSelfActiveRun({ tripId: props.tripId, value: null });
        props.onActiveRunChange?.(null);
        setErrorState({
          message: res.message,
          retryPrompt: bounded,
          ...(activeAttachment ? { retryAttachment: activeAttachment } : {}),
        });
      } else if (turn.gotCancelled || isCancelledRef.current) {
        // Explicit Stop already handled cancel & state cleanup cleanly.
      } else if (!turn.gotDone && (res.ok || !res.aborted) && hasPartial) {
        const fallbackMeta =
          turn.receipts.length > 0 || turn.proposal
            ? {
                ...(turn.receipts.length > 0 ? { directChanges: turn.receipts } : {}),
                ...(turn.proposal ? { proposalId: turn.proposal.id } : {}),
              }
            : null;
        commitTripMessages((prev) => [
          ...prev,
          {
            id: nextLocalId("local-assistant"),
            role: "assistant",
            content: turn.text.trim() || (turn.proposal ? turn.proposal.badge.summary : ""),
            metadata: fallbackMeta,
            createdAt: nowIso(),
          },
        ]);
      } else if (turn.gotError && !hasPartial) {
        commitTripMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        if (activeAttachment) {
          setErrorState({
            message: "Something went wrong talking to the AI planner. Try again.",
            retryPrompt: bounded,
            retryAttachment: activeAttachment,
          });
        }
      }

      setStreamingText("");
      setLiveReceipts([]);
      setLiveProposal(null);
      if (turn.gotDone) props.onRefreshTrip?.();
      if (!res.ok && res.aborted) focusComposerOrClose();
      return;
    }

    // mode === "draft"
    const previousMessages = props.messages;
    const nextMessages: Array<{ role: "user" | "assistant"; content: string }> = [
      ...previousMessages,
      { role: "user", content: displayContent },
    ];
    props.onMessagesChange(nextMessages);

    const draftTurn = {
      text: "",
      proposal: null as ProposalBadge | null,
      gotDone: false,
      gotCancelled: false,
      gotError: false,
    };

    const res = await streamAiChat(
      "/api/ai/chat/draft",
      {
        messages: [...previousMessages, { role: "user" as const, content: bounded }]
          .slice(-MAX_DRAFT_CHAT_MESSAGES)
          .map((m) => ({ role: m.role, content: clampChatContent(m.content) })),
        draftTrip: sanitizeDraftTrip(props.draftTrip),
        draftItems: props.draftItems.slice(0, MAX_DRAFT_ITEMS).map(({ opId, item }) => ({ opId, item })),
        ...(props.draftSnapshot ? { draftSnapshot: props.draftSnapshot } : {}),
        ...(activeAttachment ? { bookingAttachment: activeAttachment } : {}),
      },
      {
        signal: controller.signal,
        onEvent: (event) => {
          if (props.mode !== "draft" || unmountedRef.current) return;
          if (event.type === "run_started") {
            currentRunIdRef.current = event.runId;
            attachedRunIdRef.current = event.runId;
            props.onActiveRunChange?.({
              id: event.runId,
              status: "running",
              currentStep: null,
              currentDetail: null,
              startedAt: nowIso(),
              canStream: true,
              canCancel: true,
            });
          } else if (event.type === "token") {
            draftTurn.text += event.text;
            setStreamingText(draftTurn.text);
            setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
          } else if (event.type === "tool_status") {
            setToolSteps((prev) => appendToolStep(prev, event));
          } else if (event.type === "draft_proposal") {
            const badge: ProposalBadge = { summary: event.summary, count: event.ops.length };
            draftTurn.proposal = badge;
            setLiveProposal(badge);
            props.onDraftProposal(event.summary, event.ops);
          } else if (event.type === "done") {
            draftTurn.gotDone = true;
            currentRunIdRef.current = null;
            attachedRunIdRef.current = null;
            props.onActiveRunChange?.(null);
            const content = clampChatContent(
              event.message.content || draftTurn.text || (draftTurn.proposal ? draftTurn.proposal.summary : ""),
            );
            const assistantIndex = nextMessages.length;
            if (draftTurn.proposal) {
              const savedBadge = draftTurn.proposal;
              setDraftProposalByIndex((prev) => ({ ...prev, [assistantIndex]: savedBadge }));
            }
            props.onMessagesChange([...nextMessages, { role: "assistant", content }]);
            setStreamingText("");
            setToolSteps([]);
            setLiveProposal(null);
          } else if (event.type === "gmail_expired") {
            setExpiredMidTurn(event.message);
            props.onGmailExpired?.();
          } else if (event.type === "cancelled") {
            draftTurn.gotCancelled = true;
            currentRunIdRef.current = null;
            attachedRunIdRef.current = null;
            props.onActiveRunChange?.(null);
            setStreamingText("");
            setToolSteps([]);
            setLiveProposal(null);
          } else if (event.type === "error") {
            draftTurn.gotError = true;
            currentRunIdRef.current = null;
            attachedRunIdRef.current = null;
            props.onActiveRunChange?.(null);
            setErrorState({
              message: event.message,
              retryPrompt: bounded,
              ...(activeAttachment ? { retryAttachment: activeAttachment } : {}),
            });
          }
        },
      },
    );

    // Unmount / navigation only detaches the browser SSE listener; never clobber server run state.
    if (unmountedRef.current) return;

    if (abortRef.current === controller) abortRef.current = null;
    streamingRef.current = false;
    currentRunIdRef.current = null;
    attachedRunIdRef.current = null;
    setStreaming(false);
    setToolSteps([]);

    if (!res.ok && !res.aborted && res.status === 409 && res.code === "ai_run_in_progress") {
      props.onMessagesChange(previousMessages);
      setStreamingText("");
      setLiveProposal(null);
      setInput((prev) => (prev.trim() ? prev : rawTrimmed));
      if (activeAttachment) setBookingAttachment(activeAttachment);
      requestAnimationFrame(() => resizeTextarea());
      setConflictNotice("The AI Planner is already working on your draft — your message was kept in the box below.");
      const state = await reloadDraftStateFromServer();
      if (state?.activeRun && state.activeRun.canStream) {
        void attachToDraftRunRef.current(state.activeRun);
      }
      return;
    }

    const hasPartial = Boolean(draftTurn.text.trim() || draftTurn.proposal);
    if (!res.ok && !res.aborted) {
      if (!hasPartial) props.onMessagesChange(previousMessages);
      props.onActiveRunChange?.(null);
      setErrorState({
        message: res.message,
        retryPrompt: bounded,
        ...(activeAttachment ? { retryAttachment: activeAttachment } : {}),
      });
    } else if (draftTurn.gotCancelled || isCancelledRef.current) {
      // Explicit Stop already handled cancel & state cleanup cleanly.
    } else if (!draftTurn.gotDone && (res.ok || !res.aborted) && hasPartial) {
      const assistantIndex = nextMessages.length;
      if (draftTurn.proposal) {
        const savedBadge = draftTurn.proposal;
        setDraftProposalByIndex((prev) => ({ ...prev, [assistantIndex]: savedBadge }));
      }
      props.onMessagesChange([
        ...nextMessages,
        { role: "assistant", content: clampChatContent(draftTurn.text.trim() || draftTurn.proposal!.summary) },
      ]);
    } else if (draftTurn.gotError && !hasPartial) {
      props.onMessagesChange(previousMessages);
    }

    setStreamingText("");
    setLiveProposal(null);
    if (!res.ok && res.aborted) focusComposerOrClose();
  }

  const sendPromptRef = useRef(sendPrompt);
  useEffect(() => {
    sendPromptRef.current = sendPrompt;
  });

  const tripFocusRequest = isTripMode ? props.focusRequest : undefined;
  useEffect(() => {
    if (!tripFocusRequest) return;
    const frame = requestAnimationFrame(() => {
      if (textareaRef.current && !textareaRef.current.disabled) {
        textareaRef.current.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [tripFocusRequest]);

  const tripAutoPrompt = isTripMode ? props.autoPrompt : undefined;
  useEffect(() => {
    if (!tripAutoPrompt || !resolvedConfigured) return;
    if (lastAutoPromptIdRef.current === tripAutoPrompt.id) return;
    lastAutoPromptIdRef.current = tripAutoPrompt.id;
    void sendPromptRef.current(tripAutoPrompt.text, tripAutoPrompt.context ?? null);
  }, [tripAutoPrompt, resolvedConfigured]);

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void sendPrompt(input);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!streaming && resolvedConfigured && !parsingPdf && (input.trim() || bookingAttachment)) {
        void sendPrompt(input);
      }
    }
  }

  const pendingCount = isTripMode ? props.pendingProposalCount : 0;
  const composerDisabled = !resolvedConfigured || Boolean(privateRun);
  const showEmptyState = resolvedConfigured && !loadingHistory && messageCount === 0 && !streaming && !privateRun;

  return (
    <section className={styles.panel} aria-labelledby={headingId} data-ai-chat-panel>
      <header className={styles.bar}>
        <div className={styles.barTitle}>
          <span className={styles.barIcon} aria-hidden="true">
            <SparkleIcon />
          </span>
          <h2 id={headingId} className={styles.heading}>
            AI Planner
          </h2>
        </div>
        <div className={styles.barActions}>
          {isTripMode && tripMessages.length > 0 && !streaming && !privateRun ? (
            <Button
              ref={clearBtnRef}
              variant="quiet"
              onClick={() => setConfirmClear((v) => !v)}
              disabled={clearing}
              aria-expanded={confirmClear}
            >
              Clear chat
            </Button>
          ) : null}
          {isTripMode && props.onClose ? (
            <button
              ref={closeBtnRef}
              type="button"
              className={styles.close}
              data-chat-close
              aria-label="Close AI Planner"
              onClick={props.onClose}
            >
              ×
            </button>
          ) : null}
        </div>
      </header>

      {isTripMode && confirmClear ? (
        <div
          className={styles.confirmBar}
          role="region"
          aria-label="Confirm clearing chat"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setConfirmClear(false);
              requestAnimationFrame(() => clearBtnRef.current?.focus());
            }
          }}
        >
          <p className={styles.confirmText}>Clear this chat and discard any pending proposals?</p>
          <div className="cluster">
            <Button
              ref={keepClearBtnRef}
              variant="quiet"
              onClick={() => {
                setConfirmClear(false);
                requestAnimationFrame(() => clearBtnRef.current?.focus());
              }}
              disabled={clearing}
            >
              Keep
            </Button>
            <Button variant="danger" onClick={() => void handleConfirmClear()} disabled={clearing}>
              {clearing ? "Clearing…" : "Clear chat"}
            </Button>
          </div>
        </div>
      ) : null}

      {isTripMode && props.showJumpStrip !== false && pendingCount > 0 && props.onJumpToPlan ? (
        <div className={styles.jumpStrip}>
          <Button variant="outline" block onClick={props.onJumpToPlan} data-chat-jump-plan>
            View plan ({pendingCount} proposed)
          </Button>
        </div>
      ) : null}

      <div ref={threadRef} className={styles.thread} onScroll={onThreadScroll}>
        {!resolvedConfigured ? (
          <div className={styles.unconfigured}>
            <Banner tone="info" role="status">
              <p className={styles.unconfiguredTitle}>AI Planner isn’t enabled on this server</p>
              <p className={styles.unconfiguredBody}>
                You can still plan and edit trips manually using the form and itinerary tools.
              </p>
            </Banner>
          </div>
        ) : null}

        {loadingHistory ? (
          <p className={cx("muted", styles.statusNote)} role="status">
            Loading conversation…
          </p>
        ) : null}

        {showEmptyState ? (
          <div className={styles.empty}>
            <p className={styles.emptyTitle}>
              {!isTripMode
                ? "Where are you thinking of going?"
                : tripHasItems
                  ? `Adjust ${props.tripTitle}`
                  : `Start planning ${props.tripTitle}`}
            </p>
            <p className={styles.emptyNote}>
              {!isTripMode
                ? "Tell me your destination, dates or how many days, rough budget, and pace — or fill in the plan on the left manually."
                : tripHasItems
                  ? "Small tweaks apply right away with Undo. Bigger changes stage on the plan for your review."
                  : "Ask for an outline, stays or things to do. Bigger changes stage on the plan for your review."}
            </p>
            <div className={styles.starters} role="group" aria-label="Suggested prompts">
              {resolvedGmailStatus === "connected" ? (
                <button
                  type="button"
                  className={cx(styles.chip, styles.gmailChip)}
                  onClick={() => void sendPrompt(scanGmailPrompt)}
                >
                  <MailIcon />
                  <span>Scan Gmail for bookings</span>
                </button>
              ) : null}
              {starters.map((prompt) => (
                <button key={prompt} type="button" className={styles.chip} onClick={() => void sendPrompt(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {isTripMode
          ? tripMessages.map((msg) => {
              const directChanges = msg.metadata?.directChanges ?? [];
              const proposalId = msg.metadata?.proposalId;
              const proposalBadge = proposalId ? proposalBadges[proposalId] : undefined;
              // Once the page's live list no longer holds it, the proposal was applied or dismissed on the plan.
              const proposalReviewed =
                !!proposalId &&
                parentPendingProposals !== undefined &&
                props.loading !== true &&
                !parentPendingProposals.some((p) => p.id === proposalId && p.ops.some((o) => o.status === "pending"));
              return (
                <article
                  key={msg.id}
                  className={styles.turn}
                  data-role={msg.role}
                  aria-label={msg.role === "user" ? "Your message" : "AI Planner reply"}
                >
                  {msg.content ? (
                    <div className={styles.bubble} data-role={msg.role}>
                      {(() => {
                        const parsed = msg.role === "user" ? parseUserMessageContext(msg.content) : null;
                        return (
                          <>
                            {parsed?.contextLabel ? (
                              <span className={styles.bubbleContextPill} data-bubble-context>
                                <span aria-hidden="true">↳</span>
                                <span className={styles.bubbleContextText}>{parsed.contextLabel}</span>
                              </span>
                            ) : null}
                            <MessageBody content={parsed ? parsed.body : msg.content} />
                          </>
                        );
                      })()}
                    </div>
                  ) : null}

                  {directChanges.map((receipt) => {
                    const key = receiptKey(receipt);
                    const state = undoStates[key] ?? "idle";
                    const liveVersion = props.liveItemVersions?.get(receipt.itemId);
                    const isStale = liveVersion !== undefined && liveVersion !== receipt.itemVersion;
                    const canUndo = Boolean(receipt.undoPayload) && !isStale;
                    return (
                      <div key={key} className={styles.receiptCard} data-receipt>
                        <div className={styles.receiptHead}>
                          <span className={styles.receiptBadge}>
                            <CheckIcon /> Applied
                          </span>
                          <strong className={styles.receiptTitle}>{receipt.title}</strong>
                        </div>
                        <p className={styles.receiptSummary}>{receipt.summary}</p>
                        {state === "undone" || isStale || canUndo ? (
                          <div className={styles.receiptActions}>
                            {state === "undone" ? (
                              <span className={cx("mono", styles.undoneLabel)}>Undone</span>
                            ) : isStale ? (
                              <span className={cx("mono", styles.undoneLabel)}>Edited since</span>
                            ) : (
                              <Button
                                variant="quiet"
                                disabled={state === "undoing"}
                                onClick={() => void handleUndo(receipt)}
                              >
                                <ResetIcon />
                                {state === "undoing" ? "Undoing…" : state === "error" ? "Retry undo" : "Undo"}
                              </Button>
                            )}
                            {state === "error" && !isStale ? (
                              <span className={styles.inlineError}>Couldn’t undo that change.</span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}

                  {proposalId ? (
                    <div
                      className={cx(
                        styles.proposalCard,
                        props.showJumpStrip === false &&
                          props.onJumpToPlan &&
                          !proposalReviewed &&
                          styles.proposalCardInteractive,
                      )}
                      data-proposal-card
                      data-reviewed={proposalReviewed ? "true" : undefined}
                      onClick={
                        props.showJumpStrip === false && props.onJumpToPlan && !proposalReviewed
                          ? (e) => {
                              if ((e.target as HTMLElement).closest("button")) return;
                              props.onJumpToPlan!();
                            }
                          : undefined
                      }
                    >
                      <div className={styles.proposalHead}>
                        <Tag tone={proposalReviewed ? "plain" : "need"}>
                          {proposalReviewed ? "Reviewed" : "Proposed"}
                        </Tag>
                        {proposalBadge && !proposalReviewed ? (
                          <span className={cx("mono", styles.proposalCount)}>
                            {plural(proposalBadge.count, "change")}
                          </span>
                        ) : null}
                      </div>
                      <p className={styles.proposalSummary}>
                        {proposalReviewed
                          ? "You applied or dismissed these changes on the plan."
                          : (proposalBadge?.summary ?? "Proposed changes staged on the plan for your review.")}
                      </p>
                      {props.onJumpToPlan && !proposalReviewed ? (
                        <div>
                          {props.showJumpStrip === false ? (
                            <Button variant="link" className={styles.proposalJumpLink} onClick={props.onJumpToPlan}>
                              Jump to changes →
                            </Button>
                          ) : (
                            <Button variant="outline" onClick={props.onJumpToPlan}>
                              Review on plan
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })
          : props.messages.map((msg, idx) => {
              const badge = msg.role === "assistant" ? draftProposalByIndex[idx] : undefined;
              return (
                <article
                  key={`${idx}-${msg.role}`}
                  className={styles.turn}
                  data-role={msg.role}
                  aria-label={msg.role === "user" ? "Your message" : "AI Planner reply"}
                >
                  {msg.content ? (
                    <div className={styles.bubble} data-role={msg.role}>
                      {(() => {
                        const parsed = msg.role === "user" ? parseUserMessageContext(msg.content) : null;
                        return (
                          <>
                            {parsed?.contextLabel ? (
                              <span className={styles.bubbleContextPill} data-bubble-context>
                                <span aria-hidden="true">↳</span>
                                <span className={styles.bubbleContextText}>{parsed.contextLabel}</span>
                              </span>
                            ) : null}
                            <MessageBody content={parsed ? parsed.body : msg.content} />
                          </>
                        );
                      })()}
                    </div>
                  ) : null}
                  {badge ? (
                    <div className={styles.proposalCard} data-proposal-card>
                      <div className={styles.proposalHead}>
                        <Tag tone="need">Proposed</Tag>
                        <span className={cx("mono", styles.proposalCount)}>{plural(badge.count, "change")}</span>
                      </div>
                      <p className={styles.proposalSummary}>{badge.summary}</p>
                      {props.onJumpToPlan ? (
                        <div>
                          <Button variant="outline" onClick={props.onJumpToPlan}>
                            Review on plan
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}

        {streaming ? (
          <article className={styles.turn} data-role="assistant" aria-live="polite" aria-label="AI Planner replying">
            {toolSteps.length > 0 ? (
              <div className={styles.toolStepStrip} role="status" aria-live="polite" data-tool-steps>
                {toolSteps.map((step) => (
                  <span key={step.id} className={styles.toolPill} data-done={step.done ? "true" : undefined}>
                    {step.done ? (
                      <span className={styles.toolDoneIcon} aria-hidden="true">
                        <CheckIcon />
                      </span>
                    ) : (
                      <span className={styles.pulseDot} aria-hidden="true" />
                    )}
                    <span>{step.detail}</span>
                    {step.count !== undefined ? (
                      <span className={cx("mono", styles.toolCount)}>{step.count}</span>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : null}

            {streamingText ? (
              <div className={styles.bubble} data-role="assistant">
                <MessageBody content={streamingText} streaming />
              </div>
            ) : toolSteps.length === 0 ? (
              <div className={styles.toolPill} role="status">
                <span className={styles.pulseDot} aria-hidden="true" />
                <span>Thinking…</span>
              </div>
            ) : null}

            {liveReceipts.map((receipt) => {
              const key = receiptKey(receipt);
              return (
                <div key={key} className={styles.receiptCard} data-receipt>
                  <div className={styles.receiptHead}>
                    <span className={styles.receiptBadge}>
                      <CheckIcon /> Applied
                    </span>
                    <strong className={styles.receiptTitle}>{receipt.title}</strong>
                  </div>
                  <p className={styles.receiptSummary}>{receipt.summary}</p>
                </div>
              );
            })}

            {liveProposal ? (
              <div className={styles.proposalCard} data-proposal-card>
                <div className={styles.proposalHead}>
                  <Tag tone="need">Proposed</Tag>
                  <span className={cx("mono", styles.proposalCount)}>{plural(liveProposal.count, "change")}</span>
                </div>
                <p className={styles.proposalSummary}>{liveProposal.summary}</p>
                {props.onJumpToPlan ? (
                  <div>
                    {isTripMode && props.showJumpStrip === false ? (
                      <Button variant="link" className={styles.proposalJumpLink} onClick={props.onJumpToPlan}>
                        Jump to changes →
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={props.onJumpToPlan}>
                        Review on plan
                      </Button>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </article>
        ) : null}
      </div>

      <div className={styles.composerWrap}>
        {privateRun ? (
          <Banner tone="info" role="status" className={styles.privateRunBanner} data-ai-private-run>
            <p className={styles.privateRunText}>AI Planner is running a private check for another member…</p>
            {privateRun.canCancel ? (
              <Button
                variant="outline"
                className={styles.privateRunStop}
                disabled={cancelling}
                aria-label="Stop AI Planner run"
                data-chat-stop
                onClick={() => void stopStreaming()}
              >
                {cancelling ? "Stopping…" : "Stop run"}
              </Button>
            ) : null}
          </Banner>
        ) : null}

        {conflictNotice ? (
          <Banner tone="info" role="status" className={styles.errorBanner} data-ai-conflict-notice>
            <p className={styles.errorText}>{conflictNotice}</p>
            <div className="cluster">
              <Button variant="quiet" onClick={() => setConflictNotice(null)}>
                Dismiss
              </Button>
            </div>
          </Banner>
        ) : null}

        {errorState ? (
          <Banner tone="danger" role="alert" className={styles.errorBanner}>
            <p className={styles.errorText}>{errorState.message}</p>
            <div className="cluster">
              {errorState.retryPrompt ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    const prompt = errorState.retryPrompt!;
                    const att = errorState.retryAttachment ?? null;
                    void sendPrompt(prompt, undefined, att);
                  }}
                >
                  Retry
                </Button>
              ) : null}
              <Button variant="quiet" onClick={() => setErrorState(null)}>
                Dismiss
              </Button>
            </div>
          </Banner>
        ) : null}

        {isTripMode && props.chatContext && resolvedConfigured ? (
          <div className={styles.contextStrip} data-chat-context>
            <div className={styles.contextChipRow}>
              <span className={styles.contextChip}>
                <span aria-hidden="true">↳</span>
                <span className={styles.contextChipText}>{formatContextChipLabel(props.chatContext)}</span>
                {props.onClearContext ? (
                  <button
                    type="button"
                    className={styles.contextRemove}
                    data-chat-context-clear
                    aria-label={`Remove ${formatContextChipLabel(props.chatContext)} context`}
                    onClick={() => {
                      props.onClearContext?.();
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            </div>
            <div className={styles.quickActions} role="group" aria-label="Contextual quick actions">
              {(props.chatContext.kind === "event" ? EVENT_QUICK_ACTIONS : DAY_QUICK_ACTIONS).map((action) => (
                <button
                  key={action}
                  type="button"
                  className={styles.quickPill}
                  disabled={streaming || Boolean(privateRun)}
                  onClick={() => void sendPrompt(action)}
                >
                  {action}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {resolvedConfigured && resolvedGmailStatus === "expired" ? (
          <Banner tone="warn" role="status" className={styles.gmailExpiredBanner} data-gmail-expired-banner>
            <p className={styles.gmailExpiredText}>
              {expiredMidTurn ?? "Gmail connection expired — reconnect to scan bookings."}
            </p>
            <ButtonLink
              native
              variant="outline"
              className={styles.reconnectBtn}
              href={`/api/integrations/gmail/connect?returnTo=${encodeURIComponent(reconnectReturnTo)}`}
              data-gmail-reconnect
            >
              <MailIcon />
              Reconnect Gmail
            </ButtonLink>
          </Banner>
        ) : null}

        {resolvedConfigured ? (
          <div className={styles.gmailActionRow}>
            {resolvedGmailStatus === "connected" ? (
              <button
                type="button"
                className={cx(styles.chip, styles.scanGmailBtn)}
                disabled={streaming || Boolean(privateRun)}
                onClick={() => void sendPrompt(scanGmailPrompt)}
                data-scan-gmail
              >
                <MailIcon />
                <span>Scan Gmail</span>
              </button>
            ) : null}

            <div ref={attachWrapRef} className={styles.attachWrap}>
              <button
                ref={attachBtnRef}
                type="button"
                className={cx(styles.chip, styles.scanGmailBtn)}
                disabled={streaming || Boolean(privateRun) || parsingPdf}
                aria-expanded={attachMenuOpen}
                aria-controls={attachMenuOpen ? attachMenuId : undefined}
                onClick={() => setAttachMenuOpen((v) => !v)}
                data-attach-booking
              >
                <NoteIcon />
                <span>{parsingPdf ? "Reading PDF…" : "Attach booking"}</span>
              </button>
              <input
                ref={pdfInputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="visually-hidden"
                data-booking-pdf-input
                onChange={(e) => void handlePdfFileChange(e)}
              />
              {attachMenuOpen ? (
                <div
                  id={attachMenuId}
                  className={styles.attachMenu}
                  role="menu"
                  aria-label="Attach booking confirmation"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.attachMenuItem}
                    data-attach-booking-pdf
                    onClick={() => {
                      setAttachMenuOpen(false);
                      setPastePanelOpen(false);
                      setAttachmentError(null);
                      pdfInputRef.current?.click();
                    }}
                  >
                    Upload PDF (≤ 2 MB)
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.attachMenuItem}
                    data-attach-booking-text
                    onClick={() => {
                      setAttachMenuOpen(false);
                      setAttachmentError(null);
                      setPastePanelOpen(true);
                      requestAnimationFrame(() => pasteTextareaRef.current?.focus());
                    }}
                  >
                    Paste confirmation text
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {attachmentError ? (
          <Banner tone="danger" role="alert" className={styles.errorBanner} data-booking-attachment-error>
            <p className={styles.errorText}>{attachmentError}</p>
            <div className="cluster">
              <Button variant="quiet" onClick={() => setAttachmentError(null)}>
                Dismiss
              </Button>
            </div>
          </Banner>
        ) : null}

        {pastePanelOpen ? (
          <div
            className={styles.pastePanel}
            data-paste-booking-panel
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setPastePanelOpen(false);
                attachBtnRef.current?.focus();
              }
            }}
          >
            <label htmlFor={pasteInputId} className={styles.pasteLabel}>
              Paste booking confirmation text
            </label>
            <textarea
              ref={pasteTextareaRef}
              id={pasteInputId}
              className={styles.pasteTextarea}
              rows={4}
              maxLength={MAX_BOOKING_TEXT_CHARS}
              value={pasteDraft}
              onChange={(e) => setPasteDraft(e.target.value)}
              placeholder="Paste flight, hotel, or reservation confirmation text…"
              data-paste-booking-textarea
            />
            <div className={styles.pasteActions}>
              <Button
                type="button"
                variant="quiet"
                onClick={() => {
                  setPastePanelOpen(false);
                  attachBtnRef.current?.focus();
                }}
                data-paste-booking-cancel
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="fill"
                disabled={!pasteDraft.trim()}
                onClick={handleAttachPastedText}
                data-paste-booking-attach
              >
                Attach text
              </Button>
            </div>
          </div>
        ) : null}

        {bookingAttachment ? (
          <div className={styles.attachmentChipRow}>
            <span className={styles.attachmentChip} data-booking-attachment-chip>
              <NoteIcon />
              <span className={styles.attachmentChipText}>
                {bookingAttachment.kind === "pdf" ? `PDF: ${bookingAttachment.label}` : bookingAttachment.label}
              </span>
              <button
                type="button"
                className={styles.attachmentRemove}
                aria-label={`Remove ${bookingAttachment.kind === "pdf" ? bookingAttachment.label : "pasted confirmation"}`}
                data-booking-attachment-clear
                onClick={() => {
                  setBookingAttachment(null);
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              >
                ×
              </button>
            </span>
          </div>
        ) : null}

        {streaming ? (
          <p className={styles.backgroundNote} data-ai-background-note>
            {isTripMode
              ? "Runs in the background — safe to close this panel."
              : "Runs in the background — safe to leave this page."}
          </p>
        ) : null}

        <form className={styles.composer} onSubmit={handleFormSubmit}>
          <label htmlFor={inputId} className="visually-hidden">
            Message AI Planner
          </label>
          <textarea
            ref={textareaRef}
            id={inputId}
            className={styles.input}
            rows={1}
            maxLength={MAX_CHAT_MESSAGE_CHARS}
            value={input}
            disabled={composerDisabled}
            aria-describedby={privacyId}
            placeholder={
              !resolvedConfigured
                ? "AI Planner unavailable"
                : privateRun
                  ? "AI Planner is busy…"
                  : isTripMode
                    ? "Ask to add, move, or refine…"
                    : "Describe your trip idea…"
            }
            onChange={(e) => {
              setInput(e.target.value);
              resizeTextarea();
            }}
            onKeyDown={handleKeyDown}
          />
          {streaming ? (
            <Button
              key="stop"
              type="button"
              variant="outline"
              className={styles.sendBtn}
              disabled={cancelling}
              aria-label="Stop generating"
              data-chat-stop
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void stopStreaming();
              }}
            >
              {cancelling ? "Stopping…" : "Stop"}
            </Button>
          ) : (
            <Button
              key="send"
              type="submit"
              variant="fill"
              className={styles.sendBtn}
              disabled={composerDisabled || parsingPdf || (!input.trim() && !bookingAttachment)}
            >
              Send
            </Button>
          )}
        </form>

        <p id={privacyId} className={styles.privacy}>
          Don’t share passport numbers or payment cards.
        </p>
      </div>
    </section>
  );
}

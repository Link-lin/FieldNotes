"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  aiMoneySchema,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_DRAFT_CHAT_MESSAGES,
  MAX_DRAFT_ITEMS,
  proposalPreviewTitles,
  type ActiveAiRunDTO,
  type AiProposedItem,
  type AiStreamEvent,
  type AiUiContext,
  type BookingAttachment,
  type DirectChangeReceipt,
  type DraftProposalOp,
  type DraftTripState,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
  type ProposalSummaryDTO,
  type TripChatMessageDTO,
  type TripChatStateDTO,
  type TripProposalDTO,
} from "@/shared/ai-chat";
import { HiddenFileInput } from "@/components/ui/HiddenFileInput/HiddenFileInput";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { CheckIcon, MailIcon, NoteIcon, ResetIcon, SparkleIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import type { GmailConnectionState } from "@/shared/dto";
import { api } from "@/lib/api";
import { streamAiChat, streamAiRun, type AiStreamResult } from "@/lib/ai-stream";
import { cx } from "@/lib/cx";
import { focusSoon, scrollBehavior } from "@/lib/dom";
import { plural } from "@/lib/format";
import { MessageBody } from "./MessageBody/MessageBody";
import { ctxLabel, ctxPrefix, parseUserContext, type AiChatContext } from "./user-context";
import styles from "./AiChatPanel.module.css";

export { parseUserContext, type AiChatContext };

export type AiAutoPrompt = { id: number; text: string; context?: AiChatContext | null };

type ChatCommonProps = {
  aiConfigured: boolean;
  gmailStatus?: GmailConnectionState;
  onGmailExpired?: () => void;
  activeRun?: ActiveAiRunDTO | null;
  onActiveRunChange?: (run: ActiveAiRunDTO | null) => void;
  onJumpToPlan?: (proposalId?: string) => void;
};

export type AiChatPanelProps = ChatCommonProps &
  (
    | {
        mode: "trip";
        tripId: string;
        tripTitle: string;
        hasItems: boolean;
        hasChecklist?: boolean;
        hasIdeas?: boolean;
        initialMessages?: TripChatMessageDTO[];
        onMessagesChange?: (messages: TripChatMessageDTO[]) => void;
        pendingProposals?: TripProposalDTO[];
        proposalSummaries?: Record<string, ProposalSummaryDTO>;
        uiContext?: AiUiContext;
        liveItemVersions?: ReadonlyMap<string, number>;
        pendingProposalCount: number;
        loading?: boolean;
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
        onProposalUpdated?: (proposal: TripProposalDTO) => void;
        onSelectReceipt?: (itemId: string) => void;
        onUndoDirectChange: (receipt: DirectChangeReceipt) => Promise<boolean | void>;
        onCleared: () => void;
      }
    | {
        mode: "draft";
        draftTrip: Partial<DraftTripState>;
        draftItems: Array<{ opId: string; item: AiProposedItem }>;
        draftSnapshot?: PersistedNewTripDraft;
        messages: Array<{ role: "user" | "assistant"; content: string }>;
        draftPrefill?: { id: number; text: string } | null;
        onMessagesChange: (messages: Array<{ role: "user" | "assistant"; content: string }>) => void;
        onDraftProposal: (summary: string, ops: DraftProposalOp[]) => void;
        onSyncDraftFromServer?: (state: NewTripDraftStateDTO) => void;
      }
  );

type ProposalBadge = {
  proposalId?: string;
  summary: string;
  count: number;
  previewTitles?: string[];
  status?: "pending" | "applied" | "discarded" | "dismissed";
};
type UndoState = "idle" | "undoing" | "undone" | "error";
type StreamErrorState = { message: string; retryPrompt?: string; retryAttachment?: BookingAttachment | null };
type ToolStep = { id: number; step: string; detail: string; count?: number; done: boolean };
type DraftMsg = { role: "user" | "assistant"; content: string };

type StreamTurn = {
  text: string;
  receipts: DirectChangeReceipt[];
  proposal: { id?: string; badge: ProposalBadge } | null;
  proposalIds: Set<string>;
  gotDone: boolean;
  gotCancelled: boolean;
  gotError: boolean;
  gotForbidden: boolean;
  isAttach: boolean;
  retryPrompt?: string;
  activeAttachment?: BookingAttachment | null;
  rawTrimmed?: string;
  optimisticId?: string;
  prevDraftMsgs?: DraftMsg[];
  nextDraftMsgs?: DraftMsg[];
};

const EMPTY_PLAN_STARTERS = ["5 days in Kyoto this spring", "Long weekend beach trip", "Help me pick a destination"];
const EMPTY_TRIP_STARTERS = ["Sketch a day-by-day outline", "Find a place to stay", "Suggest things to do on Day 1"];
const EXISTING_PLAN_STARTERS = ["Check my pace & open gaps", "Suggest dinner spots nearby", "Estimate my trip budget"];
const EVENT_QUICK_ACTIONS = ["Suggest alternatives nearby", "Shift time", "Add a stop before this"];
const DAY_QUICK_ACTIONS = ["Fill open gaps", "Rebalance pace"];
const PROPOSAL_QUICK_ACTIONS = ["Make it shorter or cheaper", "Try a later time", "Swap for another idea"];
const TRIP_SCAN_PROMPT = "Check my Gmail for travel bookings that match this trip and stage updates.";
const DRAFT_SCAN_PROMPT = "Look through my Gmail for upcoming travel bookings and draft a trip from them.";
const DEFAULT_ATT_PROMPT = "Pull the key details from this booking confirmation and stage updates for my trip.";
const [MAX_BOOKING_PDF_BYTES, MAX_BOOKING_TEXT_CHARS] = [2 * 1024 * 1024, 24_000];

let localIdSeq = 0;
const nextLocalId = (prefix: string) => `${prefix}-${++localIdSeq}`;
const nowIso = () => new Date().toISOString();
const receiptKey = (r: DirectChangeReceipt) => `${r.itemId}:${r.itemVersion}:${r.kind}`;
const clampMsg = (t: string) => (t.length <= MAX_CHAT_MESSAGE_CHARS ? t : `${t.slice(0, MAX_CHAT_MESSAGE_CHARS - 1)}…`);
const proposalCount = (p: TripProposalDTO) => p.ops.filter((o) => o.status === "pending").length || p.ops.length;
function appendToolStep(prev: ToolStep[], ev: { step: string; detail: string; count?: number }): ToolStep[] {
  const cleanDone = prev.map((s) => (s.done ? s : { ...s, done: true }));
  if (ev.step === "reading_email") {
    const existingIdx = cleanDone.findIndex((s) => s.step === "reading_email");
    if (existingIdx >= 0) {
      const existing = cleanDone[existingIdx]!;
      const updated: ToolStep = {
        ...existing,
        detail: "Reading booking emails…",
        count: (existing.count ?? 1) + 1,
        done: false,
      };
      return [...cleanDone.slice(0, existingIdx), updated, ...cleanDone.slice(existingIdx + 1)];
    }
  }
  const last = cleanDone[cleanDone.length - 1];
  if (last && last.step === ev.step && last.detail === ev.detail)
    return [...cleanDone.slice(0, -1), { ...last, count: ev.count ?? last.count, done: false }];
  return [...cleanDone, { id: cleanDone.length + 1, step: ev.step, detail: ev.detail, count: ev.count, done: false }];
}

function sanitizeDraftTrip(raw: Partial<DraftTripState>): Partial<DraftTripState> {
  const out: Partial<DraftTripState> = {};
  for (const [k, max] of [
    ["title", 120],
    ["destination", 160],
    ["startDate", 10],
    ["endDate", 10],
    ["timeZone", 100],
  ] as const) {
    const val = raw[k]?.trim();
    if (val) out[k] = val.slice(0, max);
  }
  if (raw.budget === null) out.budget = null;
  else if (raw.budget) {
    const parsed = aiMoneySchema.safeParse(raw.budget);
    if (parsed.success) out.budget = parsed.data;
  }
  return out;
}

function NoticeBanner({
  tone,
  role,
  text,
  onDismiss,
  onRetry,
  kind,
}: {
  tone: "info" | "danger";
  role: "status" | "alert";
  text: string;
  onDismiss: () => void;
  onRetry?: () => void;
  kind?: "conflict" | "attach";
}) {
  return (
    <Banner
      tone={tone}
      role={role}
      className="stack-sm"
      data-ai-conflict-notice={kind === "conflict" ? "" : undefined}
      data-booking-attachment-error={kind === "attach" ? "" : undefined}
    >
      <p className={styles.errorText}>{text}</p>
      <div className="cluster">
        {onRetry ? (
          <Button variant="outline" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
        <Button variant="quiet" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </Banner>
  );
}

function BubbleContent({ role, content }: { role: "user" | "assistant"; content: string }) {
  const parsed = role === "user" ? parseUserContext(content) : null;
  return (
    <div className={styles.bubble} data-role={role}>
      {parsed && (parsed.contextLabel || parsed.attachmentLabel) ? (
        <div className={styles.bubbleMetaRow}>
          {parsed.contextLabel ? (
            <span className={styles.bubbleContextPill} data-bubble-context>
              <span aria-hidden="true">↳</span>
              <span className={styles.bubbleContextText}>{parsed.contextLabel}</span>
            </span>
          ) : null}
          {parsed.attachmentLabel ? (
            <span className={styles.bubbleAttachmentPill} data-bubble-attachment>
              <NoteIcon />
              <span className={styles.bubbleContextText}>{parsed.attachmentLabel}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <MessageBody content={parsed ? parsed.body : content} />
    </div>
  );
}

function ReceiptCard({
  receipt,
  undoState,
  liveVersion,
  onUndo,
  onSelect,
}: {
  receipt: DirectChangeReceipt;
  undoState?: UndoState;
  liveVersion?: number;
  onUndo?: () => void;
  onSelect?: () => void;
}) {
  const isStale = liveVersion !== undefined && liveVersion !== receipt.itemVersion;
  const showUndo = Boolean(onUndo && (undoState === "undone" || isStale || receipt.undoPayload));
  return (
    <div className={styles.receiptCard} data-receipt>
      <div className={styles.receiptHead}>
        <span className={styles.receiptBadge}>
          <CheckIcon /> Applied
        </span>
        {onSelect ? (
          <button type="button" className={styles.receiptJumpBtn} onClick={onSelect}>
            {receipt.title}
          </button>
        ) : (
          <strong className={styles.receiptTitle}>{receipt.title}</strong>
        )}
      </div>
      <p className={styles.receiptSummary}>{receipt.summary}</p>
      {showUndo || onSelect ? (
        <div className={styles.receiptActions}>
          {onSelect ? (
            <Button variant="link" onClick={onSelect}>
              View event
            </Button>
          ) : null}
          {showUndo ? (
            undoState === "undone" ? (
              <span className={cx("mono", styles.undoneLabel)}>Undone</span>
            ) : isStale ? (
              <span className={cx("mono", styles.undoneLabel)}>Edited since</span>
            ) : (
              <Button variant="quiet" disabled={undoState === "undoing"} onClick={onUndo}>
                <ResetIcon />
                {undoState === "undoing" ? "Undoing…" : undoState === "error" ? "Retry undo" : "Undo"}
              </Button>
            )
          ) : null}
          {undoState === "error" && !isStale ? (
            <span className={styles.inlineError}>Couldn’t undo that change.</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ProposalCardView({
  proposalId,
  badge,
  reviewed,
  interactiveJump,
  onJumpToPlan,
}: {
  proposalId?: string;
  badge?: ProposalBadge;
  reviewed?: boolean;
  interactiveJump: boolean;
  onJumpToPlan?: (proposalId?: string) => void;
}) {
  const resolvedStatus = badge?.status ?? (reviewed ? "dismissed" : "pending");
  const isSettled =
    reviewed || resolvedStatus === "applied" || resolvedStatus === "dismissed" || resolvedStatus === "discarded";
  const clickable = interactiveJump && Boolean(onJumpToPlan) && !isSettled;
  const tagTone = resolvedStatus === "applied" ? "booked" : isSettled ? "plain" : "need";
  const tagLabel =
    resolvedStatus === "applied"
      ? "Applied"
      : resolvedStatus === "dismissed" || resolvedStatus === "discarded"
        ? "Dismissed"
        : isSettled
          ? "Reviewed"
          : "Pending";
  const previews = badge?.previewTitles?.slice(0, 3) ?? [];
  const extraCount = badge ? Math.max(0, badge.count - previews.length) : 0;
  return (
    <div
      className={cx(styles.proposalCard, clickable && styles.proposalCardInteractive)}
      data-proposal-card
      data-reviewed={isSettled ? "true" : undefined}
      data-proposal-status={resolvedStatus}
      onClick={
        clickable
          ? (e) => {
              if (!(e.target as HTMLElement).closest("button")) onJumpToPlan?.(proposalId);
            }
          : undefined
      }
    >
      <div className={styles.proposalHead}>
        <Tag tone={tagTone}>{tagLabel}</Tag>
        {badge && !isSettled ? (
          <span className={cx("mono", styles.proposalCount)}>{plural(badge.count, "change")}</span>
        ) : null}
      </div>
      <p className={styles.proposalSummary}>
        {isSettled
          ? (badge?.summary ?? "These changes were settled on the plan.")
          : (badge?.summary ?? "Proposed changes staged on the plan for your review.")}
      </p>
      {previews.length > 0 ? (
        <ul className={styles.proposalPreviewList}>
          {previews.map((t, i) => (
            <li key={`${i}-${t}`} className={styles.proposalPreviewItem}>
              {t}
            </li>
          ))}
          {extraCount > 0 ? <li className={cx("mono", styles.proposalPreviewMore)}>+{extraCount} more</li> : null}
        </ul>
      ) : null}
      {onJumpToPlan && !isSettled ? (
        <div>
          {interactiveJump ? (
            <Button variant="link" className={styles.proposalJumpLink} onClick={() => onJumpToPlan(proposalId)}>
              Jump to changes →
            </Button>
          ) : (
            <Button variant="outline" onClick={() => onJumpToPlan(proposalId)}>
              Review on plan
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** In-app AI Planner chat panel (`CHAT-1`–`CHAT-7`), used in both `/trips/new` (`draft`) and `/trips/[tripId]` (`trip`). */
export function AiChatPanel(props: AiChatPanelProps) {
  const [headingId, inputId, privacyId, pasteInputId, attachMenuId] = [useId(), useId(), useId(), useId(), useId()];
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
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [selfActiveRun, setSelfActiveRun] = useState<{ tripId: string; value: ActiveAiRunDTO | null } | null>(null);
  const [attach, setAttach] = useState<{
    item: BookingAttachment | null;
    menu: boolean;
    paste: boolean;
    draft: string;
    parsing: boolean;
    error: string | null;
  }>({ item: null, menu: false, paste: false, draft: "", parsing: false, error: null });
  const patchAttach = useCallback((patch: Partial<typeof attach>) => setAttach((prev) => ({ ...prev, ...patch })), []);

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
  const streamRafRef = useRef<number | null>(null);
  const pendingStreamTextRef = useRef("");
  const streamingRef = useRef(false);
  const unmountedRef = useRef(false);
  const currentRunIdRef = useRef<string | null>(null);
  const attachedRunIdRef = useRef<string | null>(null);
  const isCancelledRef = useRef(false);
  const lastAutoPromptIdRef = useRef<number | null>(null);
  const lastDraftPrefillIdRef = useRef<number | null>(null);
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

  if (isTripMode && initialTripMessages !== prevInitialMessages) {
    setPrevInitialMessages(initialTripMessages);
    if (initialTripMessages !== undefined && (!streaming || initialTripMessages.length >= tripMessages.length))
      setTripMessages(initialTripMessages);
  }

  const resolvedConfigured =
    isTripMode && fetchedConfigured?.tripId === tripId ? fetchedConfigured.value : props.aiConfigured;
  const resolvedGmailStatus: GmailConnectionState = expiredMidTurn
    ? "expired"
    : isTripMode && fetchedGmailStatus?.tripId === tripId
      ? fetchedGmailStatus.value
      : (props.gmailStatus ?? "disconnected");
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

  const parentSummaries = isTripMode ? props.proposalSummaries : undefined;
  const proposalBadges = useMemo(() => {
    const merged: Record<string, ProposalBadge> = { ...proposalMetaById };
    if (parentSummaries) {
      for (const [id, s] of Object.entries(parentSummaries)) {
        merged[id] = {
          summary: s.summary,
          count: s.totalCount,
          previewTitles: s.previewTitles.length ? s.previewTitles : merged[id]?.previewTitles,
          status: s.status,
        };
      }
    }
    if (parentPendingProposals?.length) {
      for (const p of parentPendingProposals) {
        merged[p.id] = {
          summary: p.summary,
          count: proposalCount(p),
          previewTitles: proposalPreviewTitles(p.ops).previewTitles,
          status: p.status,
        };
      }
    }
    return merged;
  }, [parentSummaries, parentPendingProposals, proposalMetaById]);

  const setActiveRun = useCallback(
    (run: ActiveAiRunDTO | null) => {
      if (props.mode === "trip") setSelfActiveRun({ tripId: props.tripId, value: run });
      props.onActiveRunChange?.(run);
    },
    [props],
  );

  const applyTripChatState = useCallback(
    (data: TripChatStateDTO, notifyProposals: boolean) => {
      if (props.mode !== "trip") return;
      commitTripMessages(() => data.messages);
      setFetchedConfigured({ tripId: props.tripId, value: data.aiConfigured });
      setFetchedGmailStatus({ tripId: props.tripId, value: data.gmailStatus });
      const byId: Record<string, ProposalBadge> = {};
      if (data.proposalSummaries) {
        for (const [id, s] of Object.entries(data.proposalSummaries)) {
          byId[id] = {
            summary: s.summary,
            count: s.totalCount,
            previewTitles: s.previewTitles,
            status: s.status,
          };
        }
      }
      for (const p of data.pendingProposals) {
        byId[p.id] = {
          summary: p.summary,
          count: p.ops.filter((o) => o.status === "pending").length,
          previewTitles: proposalPreviewTitles(p.ops).previewTitles,
          status: p.status,
        };
        if (notifyProposals) props.onProposal(p);
      }
      setProposalMetaById((prev) => ({ ...byId, ...prev }));
      setActiveRun(data.activeRun);
    },
    [props, commitTripMessages, setActiveRun],
  );

  useEffect(() => {
    if (!isTripMode || !tripId || initialTripMessages !== undefined) return;
    let cancelled = false;
    void api<TripChatStateDTO>("GET", `/api/trips/${tripId}/chat`).then((res) => {
      if (cancelled) return;
      setLoadedTripId(tripId);
      if (!res.ok) return setErrorState({ message: res.message });
      applyTripChatState(res.data, false);
      setErrorState(null);
      setConflictNotice(null);
    });
    return () => {
      cancelled = true;
    };
  }, [isTripMode, tripId, initialTripMessages, applyTripChatState]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (streamRafRef.current !== null) {
        cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
      setConflictNotice(null);
    };
  }, [tripId]);

  useEffect(() => {
    if (confirmClear) keepClearBtnRef.current?.focus();
  }, [confirmClear]);

  useEffect(() => {
    if (!attach.menu) return;
    focusSoon(() => attachWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]'));
    const onDown = (e: PointerEvent) => {
      if (attachWrapRef.current && !attachWrapRef.current.contains(e.target as Node)) patchAttach({ menu: false });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        patchAttach({ menu: false });
        attachBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [attach.menu, patchAttach]);

  const resizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  };

  const messageCount = isTripMode ? tripMessages.length : props.messages.length;
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
    else if (el.scrollHeight - el.scrollTop - el.clientHeight >= 64) setShowJumpToLatest(true);
  }, [messageCount, streamingText, toolSteps, liveReceipts.length, liveProposal, streaming]);

  const focusComposer = () => focusSoon(() => textareaRef.current);
  const focusComposerOrClose = () =>
    focusSoon(() => (textareaRef.current && !textareaRef.current.disabled ? textareaRef.current : closeBtnRef.current));

  const cancelStreamRaf = () => {
    if (streamRafRef.current !== null) {
      cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
  };

  const resetStreamBuffers = () => {
    cancelStreamRaf();
    pendingStreamTextRef.current = "";
    setStreamingText("");
    setToolSteps([]);
    setLiveReceipts([]);
    setLiveProposal(null);
  };

  const endStream = () => {
    currentRunIdRef.current = attachedRunIdRef.current = null;
    streamingRef.current = false;
    setStreaming(false);
    resetStreamBuffers();
  };

  const rollbackOptimistic = (turn: StreamTurn) => {
    if (props.mode === "trip" && turn.optimisticId)
      commitTripMessages((prev) => prev.filter((m) => m.id !== turn.optimisticId));
    else if (props.mode === "draft" && turn.prevDraftMsgs) props.onMessagesChange(turn.prevDraftMsgs);
  };

  const commitAssistantReply = (turn: StreamTurn, content: string, serverMessage?: TripChatMessageDTO) => {
    if (props.mode === "trip") {
      const meta =
        turn.receipts.length > 0 || turn.proposal
          ? {
              ...(turn.receipts.length > 0 ? { directChanges: turn.receipts } : {}),
              ...(turn.proposal?.id ? { proposalId: turn.proposal.id } : {}),
            }
          : null;
      const msg: TripChatMessageDTO = serverMessage
        ? { ...serverMessage, metadata: serverMessage.metadata ?? meta }
        : { id: nextLocalId("local-assistant"), role: "assistant", content, metadata: meta, createdAt: nowIso() };
      commitTripMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    } else if (turn.nextDraftMsgs) {
      if (turn.proposal) {
        const idx = turn.nextDraftMsgs.length;
        const badge = turn.proposal.badge;
        setDraftProposalByIndex((prev) => ({ ...prev, [idx]: badge }));
      }
      props.onMessagesChange([...turn.nextDraftMsgs, { role: "assistant", content: clampMsg(content) }]);
    }
  };

  async function reloadServerState(refreshTrip = false): Promise<ActiveAiRunDTO | null> {
    if (unmountedRef.current) return null;
    if (props.mode === "trip") {
      const res = await api<TripChatStateDTO>("GET", `/api/trips/${props.tripId}/chat`);
      if (unmountedRef.current || !res.ok) return null;
      applyTripChatState(res.data, true);
      if (refreshTrip) props.onRefreshTrip?.();
      return res.data.activeRun;
    }
    const res = await api<NewTripDraftStateDTO>("GET", "/api/ai/draft");
    if (unmountedRef.current || !res.ok) return null;
    props.onSyncDraftFromServer?.(res.data);
    return res.data.activeRun;
  }

  function applyStreamEvent(event: AiStreamEvent, turn: StreamTurn) {
    if (unmountedRef.current) return;
    if (event.type === "run_started") {
      currentRunIdRef.current = attachedRunIdRef.current = event.runId;
      if (turn.isAttach && props.mode === "draft") return;
      setActiveRun(
        resolvedActiveRun?.id === event.runId
          ? resolvedActiveRun
          : {
              id: event.runId,
              status: "running",
              currentStep: null,
              currentDetail: null,
              startedAt: nowIso(),
              canStream: true,
              canCancel: true,
            },
      );
    } else if (event.type === "token") {
      turn.text += event.text;
      pendingStreamTextRef.current = turn.text;
      if (streamRafRef.current === null) {
        streamRafRef.current = requestAnimationFrame(() => {
          streamRafRef.current = null;
          if (!unmountedRef.current) setStreamingText(pendingStreamTextRef.current);
        });
      }
      setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
    } else if (event.type === "tool_status") {
      setToolSteps((prev) => appendToolStep(prev, event));
    } else if (event.type === "direct_change" && props.mode === "trip") {
      setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
      if (!turn.receipts.some((r) => receiptKey(r) === receiptKey(event.receipt))) {
        turn.receipts = [...turn.receipts, event.receipt];
        setLiveReceipts(turn.receipts);
        props.onDirectChange(event.receipt);
      }
    } else if (event.type === "proposal" && props.mode === "trip") {
      setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
      if (!turn.proposalIds.has(event.proposal.id)) {
        turn.proposalIds.add(event.proposal.id);
        const badge: ProposalBadge = {
          proposalId: event.proposal.id,
          summary: event.proposal.summary,
          count: proposalCount(event.proposal),
          previewTitles: proposalPreviewTitles(event.proposal.ops).previewTitles,
          status: event.proposal.status,
        };
        turn.proposal = { id: event.proposal.id, badge };
        setLiveProposal(badge);
        setProposalMetaById((prev) => ({ ...prev, [event.proposal.id]: badge }));
        props.onProposal(event.proposal);
      }
    } else if (event.type === "proposal_updated" && props.mode === "trip") {
      setProposalMetaById((prev) => ({
        ...prev,
        [event.proposal.id]: {
          summary: event.proposal.summary,
          count: proposalCount(event.proposal),
          previewTitles: proposalPreviewTitles(event.proposal.ops).previewTitles,
          status: event.proposal.status,
        },
      }));
      props.onProposalUpdated?.(event.proposal);
    } else if (event.type === "draft_proposal" && props.mode === "draft") {
      setToolSteps((prev) => (prev.some((s) => !s.done) ? prev.map((s) => ({ ...s, done: true })) : prev));
      const badge: ProposalBadge = {
        summary: event.summary,
        count: event.ops.length,
        previewTitles: proposalPreviewTitles(event.ops).previewTitles,
        status: "pending",
      };
      turn.proposal = { badge };
      setLiveProposal(badge);
      props.onDraftProposal(event.summary, event.ops);
    } else if (event.type === "gmail_expired") {
      setExpiredMidTurn(event.message);
      props.onGmailExpired?.();
    } else if (event.type === "done") {
      turn.gotDone = true;
      currentRunIdRef.current = attachedRunIdRef.current = null;
      if (props.mode === "trip" || (!turn.isAttach && turn.nextDraftMsgs)) {
        setActiveRun(null);
        const reply =
          props.mode === "trip"
            ? event.message.content || turn.text
            : event.message.content || turn.text || (turn.proposal?.badge.summary ?? "");
        commitAssistantReply(turn, reply, props.mode === "trip" && "id" in event.message ? event.message : undefined);
        resetStreamBuffers();
      }
    } else if (event.type === "cancelled") {
      turn.gotCancelled = true;
      currentRunIdRef.current = attachedRunIdRef.current = null;
      setActiveRun(null);
      resetStreamBuffers();
    } else if (event.type === "error") {
      turn.gotError = true;
      currentRunIdRef.current = attachedRunIdRef.current = null;
      if (props.mode === "trip" && event.code === "forbidden") {
        turn.gotForbidden = true;
        resetStreamBuffers();
        return setErrorState(null);
      }
      setActiveRun(null);
      setErrorState({
        message: event.message,
        ...(turn.retryPrompt ? { retryPrompt: turn.retryPrompt } : {}),
        ...(!isTripMode && turn.activeAttachment ? { retryAttachment: turn.activeAttachment } : {}),
      });
    }
  }

  async function finalizeStream(res: AiStreamResult, turn: StreamTurn, controller: AbortController) {
    if (unmountedRef.current) return;
    if (abortRef.current === controller) abortRef.current = null;
    endStream();

    if (turn.isAttach) {
      const doneOrEnded = turn.gotDone || (res.ok && res.ended);
      if (props.mode === "draft" && doneOrEnded) {
        if (!(await reloadServerState(false)) && !unmountedRef.current) props.onActiveRunChange?.(null);
        return;
      }
      if (unmountedRef.current) return;
      if (
        props.mode === "trip" &&
        ((res.ok && res.ended) ||
          turn.gotForbidden ||
          (!res.ok && !res.aborted && (res.status === 403 || res.code === "forbidden")))
      ) {
        await reloadServerState(Boolean(res.ok && res.ended));
        return;
      }
      if (!res.ok && !res.aborted) {
        setActiveRun(null);
        setErrorState({ message: res.message });
      } else if (props.mode === "trip" && turn.gotDone) props.onRefreshTrip?.();
      return;
    }

    if (!res.ok && !res.aborted && res.status === 409 && res.code === "ai_run_in_progress") {
      rollbackOptimistic(turn);
      setInput((prev) => (prev.trim() ? prev : (turn.rawTrimmed ?? "")));
      if (turn.activeAttachment) patchAttach({ item: turn.activeAttachment });
      requestAnimationFrame(resizeTextarea);
      setConflictNotice(
        `The AI Planner is already working on ${isTripMode ? "this trip" : "your draft"} — your message was kept in the box below.`,
      );
      const run = await reloadServerState(false);
      if (run?.canStream) void attachToRunRef.current(run);
      return;
    }

    const hasPartial = Boolean(turn.text.trim() || turn.receipts.length > 0 || turn.proposal);
    if (!res.ok && !res.aborted) {
      if (!hasPartial) rollbackOptimistic(turn);
      setActiveRun(null);
      setErrorState({
        message: res.message,
        retryPrompt: turn.retryPrompt,
        ...(turn.activeAttachment ? { retryAttachment: turn.activeAttachment } : {}),
      });
    } else if (!turn.gotCancelled && !isCancelledRef.current) {
      if (!turn.gotDone && (res.ok || !res.aborted) && hasPartial) {
        commitAssistantReply(turn, turn.text.trim() || (turn.proposal?.badge.summary ?? ""));
      } else if (turn.gotError && !hasPartial) {
        rollbackOptimistic(turn);
        if (props.mode === "trip" && turn.activeAttachment) {
          setErrorState({
            message: "Something went wrong talking to the AI planner. Try again.",
            retryPrompt: turn.retryPrompt,
            retryAttachment: turn.activeAttachment,
          });
        }
      }
    }
    if (props.mode === "trip" && turn.gotDone) props.onRefreshTrip?.();
    if (!res.ok && res.aborted) focusComposerOrClose();
  }

  function startTurn(
    isAttach: boolean,
    extra?: Partial<StreamTurn>,
  ): { turn: StreamTurn; controller: AbortController } {
    setErrorState(null);
    setConfirmClear(false);
    setStreaming(true);
    streamingRef.current = true;
    resetStreamBuffers();
    if (!isAttach) {
      stickToBottomRef.current = true;
      setShowJumpToLatest(false);
    } else {
      const el = threadRef.current;
      const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 64;
      stickToBottomRef.current = nearBottom;
      setShowJumpToLatest(!nearBottom);
    }
    const controller = new AbortController();
    abortRef.current = controller;
    return {
      controller,
      turn: {
        text: "",
        receipts: [],
        proposal: null,
        proposalIds: new Set(),
        gotDone: false,
        gotCancelled: false,
        gotError: false,
        gotForbidden: false,
        isAttach,
        ...extra,
      },
    };
  }

  const runUrl = (kind: "stream" | "cancel", runId: string) => {
    const base = isTripMode ? `/api/trips/${props.tripId}/chat` : "/api/ai/chat/draft";
    const id = encodeURIComponent(runId);
    return kind === "stream" ? `${base}/stream?runId=${id}` : `${base}/runs/${id}/cancel`;
  };

  async function attachToRun(run: ActiveAiRunDTO) {
    if (
      (isTripMode && !run.canStream) ||
      streamingRef.current ||
      attachedRunIdRef.current === run.id ||
      unmountedRef.current
    )
      return;
    attachedRunIdRef.current = currentRunIdRef.current = run.id;
    const { turn, controller } = startTurn(true);
    await finalizeStream(
      await streamAiRun(runUrl("stream", run.id), {
        signal: controller.signal,
        onEvent: (e) => applyStreamEvent(e, turn),
      }),
      turn,
      controller,
    );
  }

  const attachToRunRef = useRef(attachToRun);
  useEffect(() => {
    attachToRunRef.current = attachToRun;
  });

  const [activeRunId, activeRunStatus, activeRunCanStream] = [
    resolvedActiveRun?.id ?? null,
    resolvedActiveRun?.status ?? null,
    resolvedActiveRun?.canStream ?? false,
  ];
  useEffect(() => {
    if (
      (isTripMode && (!tripId || loadingHistory || !activeRunCanStream)) ||
      activeRunStatus !== "running" ||
      !activeRunId
    )
      return;
    if (streamingRef.current || attachedRunIdRef.current === activeRunId || isCancelledRef.current) return;
    void attachToRunRef.current(resolvedActiveRun!);
  }, [isTripMode, tripId, loadingHistory, activeRunId, activeRunStatus, activeRunCanStream, resolvedActiveRun]);

  async function sendPrompt(
    rawText: string,
    explicitContext?: AiChatContext | null,
    explicitAttachment?: BookingAttachment | null,
  ) {
    const activeAttachment = explicitAttachment !== undefined ? explicitAttachment : attach.item;
    const rawTrimmed = rawText.trim();
    const text = rawTrimmed || (activeAttachment ? DEFAULT_ATT_PROMPT : "");
    if (!text || !resolvedConfigured || streamingRef.current || privateRun) return;

    const activeCtx =
      explicitContext !== undefined ? explicitContext : props.mode === "trip" ? (props.chatContext ?? null) : null;
    const bounded = (activeCtx ? `${ctxPrefix(activeCtx)}${text}` : text).slice(0, MAX_CHAT_MESSAGE_CHARS);
    const display = activeAttachment
      ? clampMsg(
          `${bounded}\n${activeAttachment.kind === "pdf" ? `[Attached PDF: ${activeAttachment.label}]` : "[Attached booking confirmation text]"}`,
        )
      : bounded;
    if (props.mode === "trip" && activeCtx) props.onClearContext?.();
    patchAttach({
      ...(explicitAttachment === undefined ? { item: null } : {}),
      menu: false,
      paste: false,
      error: null,
    });
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setConflictNotice(null);

    const { turn, controller } = startTurn(false, { retryPrompt: bounded, activeAttachment, rawTrimmed });
    const opts = { signal: controller.signal, onEvent: (e: AiStreamEvent) => applyStreamEvent(e, turn) };
    let url: string;
    let body: unknown;
    if (props.mode === "trip") {
      const optimisticId = nextLocalId("optimistic-user");
      turn.optimisticId = optimisticId;
      commitTripMessages((prev) => [
        ...prev,
        { id: optimisticId, role: "user", content: display, metadata: null, createdAt: nowIso() },
      ]);
      url = `/api/trips/${props.tripId}/chat`;
      body = {
        message: bounded,
        ...(activeAttachment ? { bookingAttachment: activeAttachment } : {}),
        ...(props.uiContext ? { uiContext: props.uiContext } : {}),
      };
    } else {
      const prev = props.messages;
      const next: DraftMsg[] = [...prev, { role: "user", content: display }];
      turn.prevDraftMsgs = prev;
      turn.nextDraftMsgs = next;
      props.onMessagesChange(next);
      url = "/api/ai/chat/draft";
      body = {
        messages: [...prev, { role: "user" as const, content: bounded }]
          .slice(-MAX_DRAFT_CHAT_MESSAGES)
          .map((m) => ({ role: m.role, content: clampMsg(m.content) })),
        draftTrip: sanitizeDraftTrip(props.draftTrip),
        draftItems: props.draftItems.slice(0, MAX_DRAFT_ITEMS).map(({ opId, item }) => ({ opId, item })),
        ...(props.draftSnapshot ? { draftSnapshot: props.draftSnapshot } : {}),
        ...(activeAttachment ? { bookingAttachment: activeAttachment } : {}),
      };
    }
    const res = await streamAiChat(url, body, opts);
    await finalizeStream(res, turn, controller);
  }

  const sendPromptRef = useRef(sendPrompt);
  useEffect(() => {
    sendPromptRef.current = sendPrompt;
  });

  const tripFocusRequest = isTripMode ? props.focusRequest : undefined;
  useEffect(() => {
    if (!tripFocusRequest) return;
    const f = requestAnimationFrame(() => {
      if (textareaRef.current && !textareaRef.current.disabled) textareaRef.current.focus();
    });
    return () => cancelAnimationFrame(f);
  }, [tripFocusRequest]);

  const tripAutoPrompt = isTripMode ? props.autoPrompt : undefined;
  useEffect(() => {
    // Sent before the history has arrived, the message would be overwritten by it.
    if (!tripAutoPrompt || !resolvedConfigured || loadingHistory) return;
    if (lastAutoPromptIdRef.current === tripAutoPrompt.id) return;
    lastAutoPromptIdRef.current = tripAutoPrompt.id;
    void sendPromptRef.current(tripAutoPrompt.text, tripAutoPrompt.context ?? null);
  }, [tripAutoPrompt, resolvedConfigured, loadingHistory]);

  const draftPrefill = !isTripMode ? props.draftPrefill : undefined;
  useEffect(() => {
    if (!draftPrefill || lastDraftPrefillIdRef.current === draftPrefill.id) return;
    lastDraftPrefillIdRef.current = draftPrefill.id;
    setInput(draftPrefill.text);
    requestAnimationFrame(() => {
      resizeTextarea();
      const ta = textareaRef.current;
      if (ta && !ta.disabled) {
        ta.focus();
        ta.setSelectionRange(draftPrefill.text.length, draftPrefill.text.length);
      }
    });
  }, [draftPrefill]);

  async function stopStreaming() {
    if (cancelling) return;
    setCancelling(true);
    isCancelledRef.current = true;
    if (isTripMode) props.onRunCancelled?.();
    try {
      const targetRunId =
        currentRunIdRef.current ?? resolvedActiveRun?.id ?? (await reloadServerState(false))?.id ?? null;
      abortRef.current?.abort();
      abortRef.current = null;
      if (targetRunId) {
        const cancelRes = await api<{ cancelled: boolean; runId: string }>("POST", runUrl("cancel", targetRunId));
        if (!cancelRes.ok && !unmountedRef.current) setErrorState({ message: cancelRes.message });
      }
      if (!unmountedRef.current) {
        endStream();
        setActiveRun(null);
        if (props.mode === "trip") props.onRefreshTrip?.();
      }
    } finally {
      if (!unmountedRef.current) {
        setCancelling(false);
        isCancelledRef.current = false;
        focusComposerOrClose();
      }
    }
  }

  async function handlePdfFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    patchAttach({ error: null });
    if (file.size <= 0) return patchAttach({ error: "That PDF file is empty." });
    if (file.size > MAX_BOOKING_PDF_BYTES) return patchAttach({ error: "PDF files must be 2 MB or smaller." });
    patchAttach({ parsing: true });
    const fd = new FormData();
    fd.append("file", file);
    if (props.mode === "trip") fd.append("tripId", props.tripId);
    const res = await api<{ filename: string; text: string }>("POST", "/api/ai/parse-booking-pdf", fd);
    if (unmountedRef.current) return;
    if (!res.ok) return patchAttach({ parsing: false, error: res.message });
    patchAttach({ parsing: false, paste: false, item: { kind: "pdf", label: res.data.filename, text: res.data.text } });
    focusComposer();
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
    if (!res.ok) return setErrorState({ message: res.message });
    currentRunIdRef.current = attachedRunIdRef.current = null;
    setActiveRun(null);
    commitTripMessages(() => []);
    setShowJumpToLatest(false);
    setProposalMetaById({});
    setUndoStates({});
    props.onCleared();
    focusComposerOrClose();
  }

  const [pendingCount, busy, composerDisabled] = [
    isTripMode ? props.pendingProposalCount : 0,
    streaming || Boolean(privateRun),
    !resolvedConfigured || Boolean(privateRun),
  ];
  const tripHasItems = isTripMode && props.hasItems;
  const starters = !isTripMode ? EMPTY_PLAN_STARTERS : tripHasItems ? EXISTING_PLAN_STARTERS : EMPTY_TRIP_STARTERS;
  const showEmptyState = resolvedConfigured && !loadingHistory && messageCount === 0 && !busy;
  const interactiveJump = isTripMode && props.showJumpStrip === false;

  const closeClearBar = () => (setConfirmClear(false), focusSoon(() => clearBtnRef.current));
  const closePastePanel = () => (patchAttach({ paste: false }), attachBtnRef.current?.focus());

  const renderedTurns = isTripMode
    ? tripMessages.map((m) => {
        const pid = m.metadata?.proposalId;
        const badge = pid ? proposalBadges[pid] : undefined;
        const reviewed =
          !!pid &&
          parentPendingProposals !== undefined &&
          props.loading !== true &&
          !parentPendingProposals.some((p) => p.id === pid && p.ops.some((o) => o.status === "pending"));
        return {
          key: m.id,
          role: m.role,
          content: m.content,
          receipts: m.metadata?.directChanges ?? [],
          proposalId: pid,
          badge,
          hasProposal: Boolean(pid),
          reviewed,
        };
      })
    : props.messages.map((m, idx) => {
        const badge = m.role === "assistant" ? draftProposalByIndex[idx] : undefined;
        return {
          key: `${idx}-${m.role}`,
          role: m.role,
          content: m.content,
          receipts: [] as DirectChangeReceipt[],
          proposalId: undefined as string | undefined,
          badge,
          hasProposal: Boolean(badge),
          reviewed: false,
        };
      });

  const hasChecklist = isTripMode ? props.hasChecklist : undefined;
  const hasIdeas = isTripMode ? props.hasIdeas : undefined;
  const lastTurn = renderedTurns[renderedTurns.length - 1];
  const followUpChips = (() => {
    if (!isTripMode || streaming || busy || privateRun || !resolvedConfigured) return [];
    if (!lastTurn || lastTurn.role !== "assistant") return [];
    if (lastTurn.hasProposal && !lastTurn.reviewed) {
      return ["Make it shorter or cheaper", "Shift these later", "Add a backup option"];
    }
    const next: string[] = [];
    if (hasChecklist === false) next.push("Suggest a packing checklist");
    if (hasIdeas === false) next.push("Brainstorm food & sights ideas");
    if (next.length < 2) next.push("Check for free time gaps");
    if (next.length < 3) next.push("Estimate my total budget");
    return next.slice(0, 3);
  })();

  const jumpToThreadBottom = () => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: scrollBehavior() });
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
  };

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
          {isTripMode && tripMessages.length > 0 && !busy ? (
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
              closeClearBar();
            }
          }}
        >
          <p className={styles.confirmText}>Clear this chat and discard any pending proposals?</p>
          <div className="cluster">
            <Button ref={keepClearBtnRef} variant="quiet" onClick={closeClearBar} disabled={clearing}>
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
          <Button variant="outline" block onClick={() => props.onJumpToPlan?.()} data-chat-jump-plan>
            View plan ({pendingCount} proposed)
          </Button>
        </div>
      ) : null}

      <div className={styles.threadWrap}>
        <div
          ref={threadRef}
          className={styles.thread}
          onScroll={() => {
            const el = threadRef.current;
            if (!el) return;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            stickToBottomRef.current = nearBottom;
            setShowJumpToLatest(!nearBottom);
          }}
        >
          {!resolvedConfigured ? (
            <div className="stack-sm">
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
                  ? "Tell me your destination, dates or how many days, rough budget, and pace — or fill in the plan yourself."
                  : tripHasItems
                    ? "Small tweaks apply right away with Undo. Bigger changes stage on the plan for your review."
                    : "Ask for an outline, stays or things to do. Bigger changes stage on the plan for your review."}
              </p>
              <div className={styles.starters} role="group" aria-label="Suggested prompts">
                {resolvedGmailStatus === "connected" ? (
                  <button
                    type="button"
                    className={cx(styles.chip, styles.gmailChip)}
                    onClick={() => void sendPrompt(isTripMode ? TRIP_SCAN_PROMPT : DRAFT_SCAN_PROMPT)}
                  >
                    <MailIcon />
                    <span>Scan Gmail for bookings</span>
                  </button>
                ) : null}
                {starters.map((p) => (
                  <button key={p} type="button" className={styles.chip} onClick={() => void sendPrompt(p)}>
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {renderedTurns.map((t) => (
            <article
              key={t.key}
              className={styles.turn}
              data-role={t.role}
              aria-label={t.role === "user" ? "Your message" : "AI Planner reply"}
            >
              {t.content ? <BubbleContent role={t.role} content={t.content} /> : null}
              {t.receipts.map((rc) => {
                const key = receiptKey(rc);
                return (
                  <ReceiptCard
                    key={key}
                    receipt={rc}
                    undoState={undoStates[key] ?? "idle"}
                    liveVersion={isTripMode ? props.liveItemVersions?.get(rc.itemId) : undefined}
                    onSelect={
                      isTripMode && props.onSelectReceipt ? () => props.onSelectReceipt?.(rc.itemId) : undefined
                    }
                    onUndo={() => void handleUndo(rc)}
                  />
                );
              })}
              {t.hasProposal ? (
                <ProposalCardView
                  proposalId={t.proposalId}
                  badge={t.badge}
                  reviewed={t.reviewed}
                  interactiveJump={interactiveJump}
                  onJumpToPlan={props.onJumpToPlan}
                />
              ) : null}
            </article>
          ))}

          {streaming ? (
            <article className={styles.turn} data-role="assistant" aria-live="polite" aria-label="AI Planner replying">
              {toolSteps.length > 0 ? (
                <div className={styles.toolStepStrip} role="status" aria-live="polite" data-tool-steps>
                  {toolSteps.map((s) => (
                    <span key={s.id} className={styles.toolPill} data-done={s.done ? "true" : undefined}>
                      {s.done ? (
                        <span className={styles.toolDoneIcon} aria-hidden="true">
                          <CheckIcon />
                        </span>
                      ) : (
                        <span className={styles.pulseDot} aria-hidden="true" />
                      )}
                      <span>{s.detail}</span>
                      {s.count !== undefined ? <span className={cx("mono", styles.toolCount)}>{s.count}</span> : null}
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
              ) : toolSteps.every((s) => s.done) ? (
                <div className={styles.toolPill} role="status" data-drafting-reply>
                  <span className={styles.pulseDot} aria-hidden="true" />
                  <span>Drafting reply…</span>
                </div>
              ) : null}

              {liveReceipts.map((rc) => (
                <ReceiptCard
                  key={receiptKey(rc)}
                  receipt={rc}
                  onSelect={isTripMode && props.onSelectReceipt ? () => props.onSelectReceipt?.(rc.itemId) : undefined}
                />
              ))}
              {liveProposal ? (
                <ProposalCardView
                  proposalId={liveProposal.proposalId}
                  badge={liveProposal}
                  interactiveJump={interactiveJump}
                  onJumpToPlan={props.onJumpToPlan}
                />
              ) : null}
            </article>
          ) : null}

          {followUpChips.length > 0 ? (
            <div className={styles.followUpRow} role="group" aria-label="Suggested follow-ups" data-follow-up-chips>
              {followUpChips.map((chip) => (
                <button key={chip} type="button" className={styles.quickPill} onClick={() => void sendPrompt(chip)}>
                  {chip}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {showJumpToLatest ? (
          <button
            type="button"
            className={styles.jumpLatestBtn}
            onClick={jumpToThreadBottom}
            data-jump-latest
            aria-label="Jump to latest message"
          >
            Jump to latest ↓
          </button>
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
          <NoticeBanner
            tone="info"
            role="status"
            text={conflictNotice}
            kind="conflict"
            onDismiss={() => setConflictNotice(null)}
          />
        ) : null}

        {errorState ? (
          <NoticeBanner
            tone="danger"
            role="alert"
            text={errorState.message}
            onRetry={
              errorState.retryPrompt
                ? () => void sendPrompt(errorState.retryPrompt!, undefined, errorState.retryAttachment ?? null)
                : undefined
            }
            onDismiss={() => setErrorState(null)}
          />
        ) : null}

        {isTripMode && props.chatContext && resolvedConfigured ? (
          <div className={styles.contextStrip} data-chat-context>
            <div className={styles.contextChipRow}>
              <span className={styles.contextChip}>
                <span aria-hidden="true">↳</span>
                <span className={styles.contextChipText}>{ctxLabel(props.chatContext)}</span>
                {props.onClearContext ? (
                  <button
                    type="button"
                    className={styles.contextRemove}
                    data-chat-context-clear
                    aria-label={`Remove ${ctxLabel(props.chatContext)} context`}
                    onClick={() => {
                      props.onClearContext?.();
                      focusComposer();
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            </div>
            <div className={styles.quickActions} role="group" aria-label="Contextual quick actions">
              {(props.chatContext.kind === "event"
                ? EVENT_QUICK_ACTIONS
                : props.chatContext.kind === "proposal"
                  ? PROPOSAL_QUICK_ACTIONS
                  : DAY_QUICK_ACTIONS
              ).map((a) => (
                <button
                  key={a}
                  type="button"
                  className={styles.quickPill}
                  disabled={busy}
                  onClick={() => void sendPrompt(a)}
                >
                  {a}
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
              href={`/api/integrations/gmail/connect?returnTo=${encodeURIComponent(isTripMode ? `/trips/${props.tripId}?chat=1` : "/trips/new")}`}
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
                disabled={busy}
                onClick={() => void sendPrompt(isTripMode ? TRIP_SCAN_PROMPT : DRAFT_SCAN_PROMPT)}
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
                disabled={busy || attach.parsing}
                aria-expanded={attach.menu}
                aria-controls={attach.menu ? attachMenuId : undefined}
                onClick={() => patchAttach({ menu: !attach.menu })}
                data-attach-booking
              >
                <NoteIcon />
                <span>{attach.parsing ? "Reading PDF…" : "Attach booking"}</span>
              </button>
              <HiddenFileInput
                ref={pdfInputRef}
                accept="application/pdf,.pdf"
                data-booking-pdf-input
                onChange={(e) => void handlePdfFileChange(e)}
              />
              {attach.menu ? (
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
                      patchAttach({ menu: false, paste: false, error: null });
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
                      patchAttach({ menu: false, paste: true, error: null });
                      focusSoon(() => pasteTextareaRef.current);
                    }}
                  >
                    Paste confirmation text
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {attach.error ? (
          <NoticeBanner
            tone="danger"
            role="alert"
            text={attach.error}
            kind="attach"
            onDismiss={() => patchAttach({ error: null })}
          />
        ) : null}

        {attach.paste ? (
          <div
            className={styles.pastePanel}
            data-paste-booking-panel
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closePastePanel();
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
              value={attach.draft}
              onChange={(e) => patchAttach({ draft: e.target.value })}
              placeholder="Paste flight, hotel, or reservation confirmation text…"
              data-paste-booking-textarea
            />
            <div className={styles.pasteActions}>
              <Button type="button" variant="quiet" onClick={closePastePanel} data-paste-booking-cancel>
                Cancel
              </Button>
              <Button
                type="button"
                variant="fill"
                disabled={!attach.draft.trim()}
                data-paste-booking-attach
                onClick={() => {
                  const trimmed = attach.draft.trim();
                  if (!trimmed) return;
                  patchAttach({
                    item: {
                      kind: "text",
                      label: "Pasted confirmation",
                      text: trimmed.slice(0, MAX_BOOKING_TEXT_CHARS),
                    },
                    draft: "",
                    paste: false,
                    error: null,
                  });
                  focusComposer();
                }}
              >
                Attach text
              </Button>
            </div>
          </div>
        ) : null}

        {attach.item ? (
          <div className={styles.attachmentChipRow}>
            <span className={styles.attachmentChip} data-booking-attachment-chip>
              <NoteIcon />
              <span className={styles.attachmentChipText}>
                {attach.item.kind === "pdf" ? `PDF: ${attach.item.label}` : attach.item.label}
              </span>
              <button
                type="button"
                className={styles.attachmentRemove}
                aria-label={`Remove ${attach.item.kind === "pdf" ? attach.item.label : "pasted confirmation"}`}
                data-booking-attachment-clear
                onClick={() => {
                  patchAttach({ item: null });
                  focusComposer();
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

        <form
          className={styles.composer}
          onSubmit={(e) => {
            e.preventDefault();
            void sendPrompt(input);
          }}
        >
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
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!streaming && resolvedConfigured && !attach.parsing && (input.trim() || attach.item))
                  void sendPrompt(input);
              }
            }}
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
              disabled={composerDisabled || attach.parsing || (!input.trim() && !attach.item)}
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

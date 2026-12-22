"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type {
  ActiveAiRunDTO,
  AiUiContext,
  DirectChangeReceipt,
  ProposalSummaryDTO,
  TripChatMessageDTO,
  TripProposalDTO,
} from "@/shared/ai-chat";
import type { GmailConnectionState } from "@/shared/dto";
import { AiChatPanel, type AiAutoPrompt, type AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { useMediaQuery, useViewportWidth } from "@/lib/client-value";
import { prefersReducedMotion } from "@/lib/dom";
import { useDialog } from "@/lib/use-dialog";
import styles from "./TripChatDock.module.css";

const MIN_DOCK_WIDTH = 340;
const MAX_DOCK_WIDTH = 520;
const DOCK_WIDTH_KEY = "fieldnotes.aiDockWidth";
const dockWidthListeners = new Set<() => void>();
let memoryDockWidth: number | null = null;
let storageBlocked = false;

function readStoredDockWidth(): number | null {
  if (typeof window === "undefined") return null;
  if (storageBlocked) return memoryDockWidth;
  try {
    const parsed = Number(window.sessionStorage.getItem(DOCK_WIDTH_KEY));
    return Number.isFinite(parsed) && parsed >= MIN_DOCK_WIDTH && parsed <= MAX_DOCK_WIDTH ? Math.round(parsed) : null;
  } catch {
    return memoryDockWidth;
  }
}

function writeStoredDockWidth(width: number | null) {
  memoryDockWidth = width === null ? null : Math.round(width);
  if (typeof window === "undefined") return;
  try {
    if (memoryDockWidth === null) window.sessionStorage.removeItem(DOCK_WIDTH_KEY);
    else window.sessionStorage.setItem(DOCK_WIDTH_KEY, String(memoryDockWidth));
    storageBlocked = false;
  } catch {
    storageBlocked = true;
  }
  dockWidthListeners.forEach((cb) => cb());
}

const subscribeStoredDockWidth = (cb: () => void) => {
  dockWidthListeners.add(cb);
  return () => dockWidthListeners.delete(cb);
};

export type TripChatDockProps = {
  open: boolean;
  tripId: string;
  tripTitle: string;
  messages: TripChatMessageDTO[];
  onMessagesChange: (messages: TripChatMessageDTO[]) => void;
  pendingProposals: TripProposalDTO[];
  liveItemVersions?: ReadonlyMap<string, number>;
  aiConfigured: boolean;
  gmailStatus?: GmailConnectionState;
  onGmailExpired?: () => void;
  hasItems: boolean;
  hasChecklist?: boolean;
  hasIdeas?: boolean;
  pendingProposalCount: number;
  proposalSummaries?: Record<string, ProposalSummaryDTO>;
  uiContext?: AiUiContext;
  loading?: boolean;
  activeRun?: ActiveAiRunDTO | null;
  onActiveRunChange?: (run: ActiveAiRunDTO | null) => void;
  onRunCancelled?: () => void;
  onRefreshTrip?: () => void;
  hasEventDock?: boolean;
  chatContext?: AiChatContext | null;
  onClearContext?: () => void;
  autoPrompt?: AiAutoPrompt | null;
  focusRequest?: number;
  onDockWidthChange?: (width: number | null) => void;
  onDockWidthPreview?: (width: number | null) => void;
  onDirectChange: (receipt: DirectChangeReceipt) => void;
  onProposal: (proposal: TripProposalDTO) => void;
  onProposalUpdated?: (proposal: TripProposalDTO) => void;
  onSelectReceipt?: (itemId: string) => void;
  onUndoDirectChange: (receipt: DirectChangeReceipt) => Promise<boolean>;
  onCleared: () => void;
  onClose: () => void;
  /** The control that opened the planner, for focus to return to. */
  triggerSelector: string;
  onJumpToPlan: (closeChat?: boolean, proposalId?: string) => void;
};

/** CHAT-2: Expandable AI Planner shell on `/trips/[tripId]` (docked pane on desktop, modal sheet on <= 1060px). */
export function TripChatDock(props: TripChatDockProps) {
  const {
    open,
    messages,
    hasEventDock = false,
    onDockWidthChange,
    onDockWidthPreview,
    onClose,
    onJumpToPlan,
    triggerSelector,
    ...chatProps
  } = props;
  const isSheet = useMediaQuery("(max-width: 1060px)");
  const storedWidth = useSyncExternalStore(subscribeStoredDockWidth, readStoredDockWidth, () => null);
  const viewportWidth = useViewportWidth();
  const sheetRef = useRef<HTMLElement>(null);
  const skipRestoreFocusRef = useRef(false);
  const [rendered, setRendered] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setRendered(true);
    else if (prefersReducedMotion()) setRendered(false);
  }
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);

  const defaultWidth = hasEventDock ? 360 : 400;
  const reserved = hasEventDock ? 446 + 380 + 96 : 380 + 112;
  const maxAllowed = Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, viewportWidth - reserved));
  const clampedWidth = Math.max(MIN_DOCK_WIDTH, Math.min(maxAllowed, storedWidth ?? defaultWidth));
  const clampWidth = useCallback(
    (w: number) => Math.round(Math.max(MIN_DOCK_WIDTH, Math.min(maxAllowed, w))),
    [maxAllowed],
  );

  useEffect(() => {
    onDockWidthChange?.(!open || isSheet ? null : storedWidth !== null ? clampedWidth : null);
  }, [open, isSheet, storedWidth, clampedWidth, onDockWidthChange]);

  useEffect(() => {
    if (open || !rendered) return;
    const timer = setTimeout(() => setRendered(false), prefersReducedMotion() ? 0 : 320);
    return () => clearTimeout(timer);
  }, [open, rendered]);

  const commitWidth = (next: number | null) => {
    const clamped = next === null ? null : clampWidth(next);
    onDockWidthPreview?.(clamped);
    writeStoredDockWidth(clamped);
  };

  function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.userSelect = "";
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    commitWidth(drag.startWidth + (drag.startX - e.clientX));
  }

  function handleResizeKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: clampedWidth + 20, ArrowRight: clampedWidth - 20, Home: MIN_DOCK_WIDTH, End: maxAllowed }[
      e.key
    ];
    if (step === undefined) return;
    e.preventDefault();
    commitWidth(step);
  }

  const { onKeyDown, close } = useDialog(sheetRef, {
    active: open && isSheet,
    onClose,
    triggerSelector,
    initialFocus: () => sheetRef.current?.querySelector<HTMLElement>("[data-chat-close]") ?? null,
    skipRestoreFocusRef,
  });

  if (!rendered) return null;

  const panel = (
    <div className={styles.slot} data-chat-panel-slot>
      <AiChatPanel
        mode="trip"
        {...chatProps}
        initialMessages={messages}
        showJumpStrip={isSheet}
        onClose={isSheet ? close : onClose}
        onJumpToPlan={(proposalId) => {
          if (isSheet) skipRestoreFocusRef.current = true;
          onJumpToPlan(isSheet, proposalId);
        }}
      />
    </div>
  );

  if (isSheet) {
    return createPortal(
      <div
        className={styles.backdrop}
        data-modal
        data-state={open ? "open" : "closing"}
        inert={!open || undefined}
        onMouseDown={(e) => open && e.target === e.currentTarget && close()}
        onAnimationEnd={(e) => {
          if (!open && e.target === e.currentTarget) setRendered(false);
        }}
      >
        <section
          ref={sheetRef}
          className={styles.sheet}
          role="dialog"
          aria-modal="true"
          aria-label="AI Planner"
          data-chat-sheet
          onKeyDown={onKeyDown}
        >
          {panel}
        </section>
      </div>,
      document.body,
    );
  }

  return (
    <aside
      className={styles.dock}
      aria-label="AI Planner"
      data-chat-dock
      data-state={open ? "open" : "closing"}
      data-resizing={dragging ? "true" : undefined}
      inert={!open || undefined}
      onAnimationEnd={(e) => {
        if (!open && e.target === e.currentTarget) setRendered(false);
      }}
    >
      <div
        className={styles.resizeHandle}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize AI Planner panel"
        aria-valuemin={MIN_DOCK_WIDTH}
        aria-valuemax={maxAllowed}
        aria-valuenow={clampedWidth}
        tabIndex={0}
        data-chat-resize-handle
        title="Drag to resize · Double-click to reset"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { startX: e.clientX, startWidth: clampedWidth, pointerId: e.pointerId };
          setDragging(true);
          document.body.style.userSelect = "none";
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (drag && drag.pointerId === e.pointerId) {
            const nextWidth = clampWidth(drag.startWidth + (drag.startX - e.clientX));
            onDockWidthPreview?.(nextWidth);
            e.currentTarget.setAttribute("aria-valuenow", String(nextWidth));
          }
        }}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={() => commitWidth(null)}
      />
      {panel}
    </aside>
  );
}

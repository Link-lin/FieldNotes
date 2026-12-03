"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ActiveAiRunDTO, DirectChangeReceipt, TripChatMessageDTO, TripProposalDTO } from "@/shared/ai-chat";
import type { GmailConnectionState } from "@/shared/dto";
import { AiChatPanel, type AiAutoPrompt, type AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { useDialog } from "@/lib/use-dialog";
import styles from "./TripChatDock.module.css";

const MIN_DOCK_WIDTH = 340;
const MAX_DOCK_WIDTH = 520;
const DEFAULT_DOCK_WIDTH = 400;
const DEFAULT_3COL_WIDTH = 360;
const DOCK_WIDTH_KEY = "fieldnotes.aiDockWidth";
const dockWidthListeners = new Set<() => void>();
let memoryDockWidth: number | null = null;
let storageBlocked = false;

function readStoredDockWidth(): number | null {
  if (typeof window === "undefined") return null;
  if (storageBlocked) return memoryDockWidth;
  try {
    const raw = window.sessionStorage.getItem(DOCK_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= MIN_DOCK_WIDTH && parsed <= MAX_DOCK_WIDTH) {
      return Math.round(parsed);
    }
  } catch {
    return memoryDockWidth;
  }
  return null;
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

function subscribeStoredDockWidth(callback: () => void) {
  dockWidthListeners.add(callback);
  return () => {
    dockWidthListeners.delete(callback);
  };
}

function subscribeViewportWidth(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}

function getViewportWidthSnapshot(): number {
  return typeof window === "undefined" ? 1440 : window.innerWidth;
}

function getViewportWidthServerSnapshot(): number {
  return 1440;
}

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
  pendingProposalCount: number;
  loading?: boolean;
  activeRun?: ActiveAiRunDTO | null;
  onActiveRunChange?: (run: ActiveAiRunDTO | null) => void;
  onRunCancelled?: () => void;
  onRefreshTrip?: () => void;
  /** True when desktop EventPanel is also docked beside the itinerary (clamps max width cleanly). */
  hasEventDock?: boolean;
  chatContext?: AiChatContext | null;
  onClearContext?: () => void;
  autoPrompt?: AiAutoPrompt | null;
  focusRequest?: number;
  onDockWidthChange?: (width: number | null) => void;
  onDirectChange: (receipt: DirectChangeReceipt) => void;
  onProposal: (proposal: TripProposalDTO) => void;
  onUndoDirectChange: (receipt: DirectChangeReceipt) => Promise<boolean>;
  onCleared: () => void;
  onClose: () => void;
  onJumpToPlan: (closeChat?: boolean) => void;
};

const SHEET_QUERY = "(max-width: 1060px)";

function subscribeSheetQuery(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  const mql = window.matchMedia(SHEET_QUERY);
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getSheetSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia(SHEET_QUERY).matches;
}

function getSheetServerSnapshot(): boolean {
  return false;
}

/**
 * CHAT-2: Expandable AI Planner shell on `/trips/[tripId]`.
 * - On desktop (>= 1061 px): renders as a sticky 400 px right-hand docked pane beside the trip plan.
 * - On tablet/phone (<= 1060 px): opens as a full-height slide-over dialog sheet with focus trap,
 *   backdrop click, Escape handling, and a "View plan (N proposed)" trigger.
 */
export function TripChatDock({
  open,
  tripId,
  tripTitle,
  messages,
  onMessagesChange,
  pendingProposals,
  liveItemVersions,
  aiConfigured,
  gmailStatus = "disconnected",
  onGmailExpired,
  hasItems,
  pendingProposalCount,
  loading = false,
  activeRun = null,
  onActiveRunChange,
  onRunCancelled,
  onRefreshTrip,
  hasEventDock = false,
  chatContext = null,
  onClearContext,
  autoPrompt = null,
  focusRequest = 0,
  onDockWidthChange,
  onDirectChange,
  onProposal,
  onUndoDirectChange,
  onCleared,
  onClose,
  onJumpToPlan,
}: TripChatDockProps) {
  const isSheet = useSyncExternalStore(subscribeSheetQuery, getSheetSnapshot, getSheetServerSnapshot);
  const storedWidth = useSyncExternalStore(subscribeStoredDockWidth, readStoredDockWidth, () => null);
  const viewportWidth = useSyncExternalStore(
    subscribeViewportWidth,
    getViewportWidthSnapshot,
    getViewportWidthServerSnapshot,
  );
  const sheetRef = useRef<HTMLElement>(null);
  const skipRestoreFocusRef = useRef(false);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);

  const defaultWidth = hasEventDock ? DEFAULT_3COL_WIDTH : DEFAULT_DOCK_WIDTH;
  const reserved = hasEventDock ? 446 + 380 + 96 : 380 + 112;
  const maxAllowed = Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, viewportWidth - reserved));
  const rawWidth = dragWidth ?? storedWidth;
  const clampedWidth = Math.max(MIN_DOCK_WIDTH, Math.min(maxAllowed, rawWidth ?? defaultWidth));

  useEffect(() => {
    if (!open || isSheet) {
      onDockWidthChange?.(null);
      return;
    }
    onDockWidthChange?.(rawWidth !== null ? clampedWidth : null);
  }, [open, isSheet, rawWidth, clampedWidth, onDockWidthChange]);

  const commitWidth = useCallback(
    (next: number | null) => {
      setDragWidth(null);
      if (next === null) {
        writeStoredDockWidth(null);
        return;
      }
      const bounded = Math.round(Math.max(MIN_DOCK_WIDTH, Math.min(maxAllowed, next)));
      writeStoredDockWidth(bounded);
    },
    [maxAllowed],
  );

  function handleResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startWidth: clampedWidth, pointerId: e.pointerId };
    setDragging(true);
    document.body.style.userSelect = "none";
  }

  function handleResizePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const next = drag.startWidth + (drag.startX - e.clientX);
    const bounded = Math.round(Math.max(MIN_DOCK_WIDTH, Math.min(maxAllowed, next)));
    setDragWidth(bounded);
  }

  function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.userSelect = "";
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const finalW = drag.startWidth + (drag.startX - e.clientX);
    commitWidth(finalW);
  }

  function handleResizeKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      commitWidth(clampedWidth + 20);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      commitWidth(clampedWidth - 20);
    } else if (e.key === "Home") {
      e.preventDefault();
      commitWidth(MIN_DOCK_WIDTH);
    } else if (e.key === "End") {
      e.preventDefault();
      commitWidth(maxAllowed);
    }
  }

  const { onKeyDown, close } = useDialog(sheetRef, {
    active: open && isSheet,
    onClose,
    triggerSelector: "[data-ai-planner]",
    initialFocus: () => sheetRef.current?.querySelector<HTMLElement>("[data-chat-close]") ?? null,
    skipRestoreFocusRef,
  });

  if (!open) return null;

  const panel = (
    <div className={styles.slot} data-chat-panel-slot>
      <AiChatPanel
        mode="trip"
        tripId={tripId}
        tripTitle={tripTitle}
        hasItems={hasItems}
        aiConfigured={aiConfigured}
        gmailStatus={gmailStatus}
        onGmailExpired={onGmailExpired}
        initialMessages={messages}
        onMessagesChange={onMessagesChange}
        pendingProposals={pendingProposals}
        liveItemVersions={liveItemVersions}
        pendingProposalCount={pendingProposalCount}
        loading={loading}
        activeRun={activeRun}
        onActiveRunChange={onActiveRunChange}
        onRunCancelled={onRunCancelled}
        onRefreshTrip={onRefreshTrip}
        showJumpStrip={isSheet}
        chatContext={chatContext}
        onClearContext={onClearContext}
        autoPrompt={autoPrompt}
        focusRequest={focusRequest}
        onDirectChange={onDirectChange}
        onProposal={onProposal}
        onUndoDirectChange={onUndoDirectChange}
        onCleared={onCleared}
        onClose={isSheet ? close : onClose}
        onJumpToPlan={() => {
          if (isSheet) skipRestoreFocusRef.current = true;
          onJumpToPlan(isSheet);
        }}
      />
    </div>
  );

  if (isSheet) {
    return createPortal(
      <div
        className={styles.backdrop}
        data-modal
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) close();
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
    <aside className={styles.dock} aria-label="AI Planner" data-chat-dock data-resizing={dragging ? "true" : undefined}>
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
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={() => commitWidth(null)}
      />
      {panel}
    </aside>
  );
}

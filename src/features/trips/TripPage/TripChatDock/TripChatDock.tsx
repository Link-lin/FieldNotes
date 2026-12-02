"use client";

import { useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { DirectChangeReceipt, TripChatMessageDTO, TripProposalDTO } from "@/shared/ai-chat";
import { Button } from "@/components/ui/Button/Button";
import { useDialog } from "@/lib/use-dialog";
import styles from "./TripChatDock.module.css";

export type TripChatDockProps = {
  open: boolean;
  tripId: string;
  messages: TripChatMessageDTO[];
  aiConfigured: boolean;
  hasItems: boolean;
  pendingProposalCount: number;
  loading?: boolean;
  onDirectChange: (receipt: DirectChangeReceipt) => void;
  onProposal: (proposal: TripProposalDTO) => void;
  onUndoDirectChange: (receipt: DirectChangeReceipt) => Promise<boolean>;
  onCleared: () => void;
  onClose: () => void;
  onJumpToPlan: () => void;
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
  messages,
  aiConfigured,
  hasItems,
  pendingProposalCount,
  loading = false,
  onDirectChange,
  onProposal,
  onUndoDirectChange,
  onCleared,
  onClose,
  onJumpToPlan,
}: TripChatDockProps) {
  const isSheet = useSyncExternalStore(subscribeSheetQuery, getSheetSnapshot, getSheetServerSnapshot);
  const sheetRef = useRef<HTMLElement>(null);

  const { onKeyDown, close } = useDialog(sheetRef, {
    active: open && isSheet,
    onClose,
    triggerSelector: "[data-ai-planner]",
    initialFocus: () => sheetRef.current?.querySelector<HTMLElement>("[data-chat-close]") ?? null,
  });

  if (!open) return null;

  // Props wired to <AiChatPanel mode="trip" ... /> once Worktree B merges.
  const mergeWireProps = {
    mode: "trip" as const,
    tripId,
    messages,
    aiConfigured,
    hasItems,
    pendingProposalCount,
    onDirectChange,
    onProposal,
    onUndoDirectChange,
    onCleared,
    onClose: isSheet ? close : onClose,
    onJumpToPlan,
  };
  void mergeWireProps;

  const slotContent = (
    <div className={styles.slot} data-chat-panel-slot>
      {/* MERGE-WIRE: replace with <AiChatPanel mode="trip" ... /> */}
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 className={styles.title}>AI Planner</h2>
          {pendingProposalCount > 0 ? (
            <span className={styles.badge} aria-label={`${pendingProposalCount} proposed changes`}>
              {pendingProposalCount} proposed
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className={styles.close}
          data-chat-close
          aria-label="Close AI Planner"
          onClick={isSheet ? close : onClose}
        >
          ×
        </button>
      </div>

      {isSheet && pendingProposalCount > 0 ? (
        <div className={styles.jumpBar}>
          <Button variant="fill" block onClick={onJumpToPlan} data-chat-jump-plan>
            View plan ({pendingProposalCount} proposed)
          </Button>
        </div>
      ) : null}

      <div className={styles.body}>
        {loading ? (
          <p className={styles.note}>Loading conversation…</p>
        ) : !aiConfigured ? (
          <p className={styles.note}>
            The AI planner is not configured on this server. You can keep adding and editing events manually on the
            left.
          </p>
        ) : (
          <p className={styles.note}>
            {messages.length > 0
              ? `${messages.length} saved messages in this trip conversation.`
              : hasItems
                ? "Ask the AI planner to refine times, add stops, or rebalance a day."
                : "Tell the AI planner your pace, interests, and budget to draft an itinerary."}
          </p>
        )}
      </div>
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
          {slotContent}
        </section>
      </div>,
      document.body,
    );
  }

  return (
    <aside className={styles.dock} aria-label="AI Planner" data-chat-dock>
      {slotContent}
    </aside>
  );
}

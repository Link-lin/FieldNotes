"use client";

import { useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { DirectChangeReceipt, TripChatMessageDTO, TripProposalDTO } from "@/shared/ai-chat";
import { AiChatPanel } from "@/features/trips/AiChatPanel/AiChatPanel";
import { useDialog } from "@/lib/use-dialog";
import styles from "./TripChatDock.module.css";

export type TripChatDockProps = {
  open: boolean;
  tripId: string;
  tripTitle: string;
  messages: TripChatMessageDTO[];
  onMessagesChange: (messages: TripChatMessageDTO[]) => void;
  pendingProposals: TripProposalDTO[];
  liveItemVersions?: ReadonlyMap<string, number>;
  aiConfigured: boolean;
  hasItems: boolean;
  pendingProposalCount: number;
  loading?: boolean;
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
  const skipRestoreFocusRef = useRef(false);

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
        initialMessages={messages}
        onMessagesChange={onMessagesChange}
        pendingProposals={pendingProposals}
        liveItemVersions={liveItemVersions}
        pendingProposalCount={pendingProposalCount}
        loading={loading}
        showJumpStrip={isSheet}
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
    <aside className={styles.dock} aria-label="AI Planner" data-chat-dock>
      {panel}
    </aside>
  );
}

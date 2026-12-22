"use client";

import { useEffect, useRef, useState } from "react";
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
import { useMediaQuery } from "@/lib/client-value";
import { prefersReducedMotion } from "@/lib/dom";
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
  /** An open event is over the planner in the side place. */
  covered?: boolean;
  chatContext?: AiChatContext | null;
  onClearContext?: () => void;
  autoPrompt?: AiAutoPrompt | null;
  focusRequest?: number;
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

/** CHAT-2: the AI Planner on a trip: in the side place beside the plan, or a modal sheet at <= 1060px. */
export function TripChatDock(props: TripChatDockProps) {
  const { open, messages, covered = false, onClose, onJumpToPlan, triggerSelector, ...chatProps } = props;
  const isSheet = useMediaQuery("(max-width: 1060px)");
  const sheetRef = useRef<HTMLElement>(null);
  const skipRestoreFocusRef = useRef(false);
  const [rendered, setRendered] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setRendered(true);
    else if (prefersReducedMotion()) setRendered(false);
  }
  useEffect(() => {
    if (open || !rendered) return;
    const timer = setTimeout(() => setRendered(false), prefersReducedMotion() ? 0 : 320);
    return () => clearTimeout(timer);
  }, [open, rendered]);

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
      data-covered={covered || undefined}
      inert={!open || covered || undefined}
      onAnimationEnd={(e) => {
        if (!open && e.target === e.currentTarget) setRendered(false);
      }}
    >
      {panel}
    </aside>
  );
}

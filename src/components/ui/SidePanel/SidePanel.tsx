"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cx } from "@/lib/cx";
import { useDialog } from "@/lib/use-dialog";
import styles from "./SidePanel.module.css";

type Props = {
  /** False while the panel slides out; it unmounts (onExited) when that finishes. */
  open: boolean;
  /** A close was asked for (the close button, Escape, the faded page). The owner decides, after asking about unsaved changes if needed. */
  onClose: () => void;
  onExited?: () => void;
  /** The panel's accessible name, or the id of the heading that names it. */
  label?: string;
  labelledBy?: string;
  /** The panel's title or its Previous and Next. A page shows it on the right, after the back button. */
  bar?: React.ReactNode;
  /** Actions on the right of the bar, before the close button. */
  actions?: React.ReactNode;
  /** Messages under the bar, such as unsaved changes or a deletion elsewhere. */
  notices?: React.ReactNode;
  /** A sticky foot for a form's main actions. */
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** "dock": inline non-modal desktop side pane beside content; "page": standalone phone event page. */
  presentation?: "panel" | "dock" | "page";
  /** The event view is wide for its map; forms and lists are narrower. A "sheet" rises from the bottom of a phone. */
  size?: "wide" | "medium" | "sheet";
  closeLabel: string;
  /** Visible text on the close button of a page ("← Trip"); a panel shows ×. */
  closeText?: string;
  closeDisabled?: boolean;
  triggerSelector?: string | null;
  fallbackFocus?: () => HTMLElement | null;
  /** Defaults to the close button. */
  initialFocus?: () => HTMLElement | null;
  /** Replays the content's entrance when it changes, for example when stepping to another event. */
  contentKey?: string;
  panelRef?: React.RefObject<HTMLElement | null>;
  className?: string;
};

// Longest exit animation; unmount after it even when animations are off (reduced motion).
const EXIT_MS = 320;

/**
 * The app's right-hand panel for viewing, editing and creating things (events, the trip's details, sharing): it slides
 * in from the right while the page fades behind a paper-coloured wash, with a sticky bar, a scrolling body and an
 * optional sticky foot. Escape, the close button or a click on the faded page ask to close; focus moves in on open and
 * back to the trigger on close (useDialog). At phone widths it fills the screen.
 */
export function SidePanel({
  open,
  onClose,
  onExited,
  label,
  labelledBy,
  bar,
  actions,
  notices,
  footer,
  children,
  presentation = "panel",
  size = "medium",
  closeLabel,
  closeText,
  closeDisabled = false,
  triggerSelector,
  fallbackFocus,
  initialFocus,
  contentKey,
  panelRef,
  className,
}: Props) {
  const own = useRef<HTMLElement>(null);
  const ref = panelRef ?? own;
  const isPanel = presentation === "panel";
  const isDock = presentation === "dock";
  const { onKeyDown, close } = useDialog(ref, {
    active: isPanel && open,
    onClose,
    triggerSelector,
    fallbackFocus,
    initialFocus: initialFocus ?? (() => ref.current?.querySelector<HTMLElement>("[data-panel-close]") ?? null),
  });

  const exited = useRef(onExited);
  const closeCb = useRef(onClose);
  const dockOpts = useRef({ triggerSelector, fallbackFocus, initialFocus });
  useEffect(() => {
    exited.current = onExited;
    closeCb.current = onClose;
    dockOpts.current = { triggerSelector, fallbackFocus, initialFocus };
  });

  // Docked non-modal presentation: focus initial control when opening, and unmount immediately on close.
  const wasDockOpen = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isDock) {
      wasDockOpen.current = false;
      openerRef.current = null;
      return;
    }
    if (open && !wasDockOpen.current) {
      wasDockOpen.current = true;
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      const target =
        dockOpts.current.initialFocus?.() ?? ref.current?.querySelector<HTMLElement>("[data-panel-close]") ?? null;
      target?.focus();
      return;
    }
    if (!open && wasDockOpen.current) {
      wasDockOpen.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      const inside = Boolean(ref.current?.contains(document.activeElement)) || document.activeElement === document.body;
      exited.current?.();
      if (inside) {
        requestAnimationFrame(() => {
          const sel = dockOpts.current.triggerSelector;
          const trig = sel ? document.querySelector<HTMLElement>(sel) : null;
          const visible = (el: HTMLElement | null) => !!el && el.isConnected && el.getClientRects().length > 0;
          const fallback = visible(trig)
            ? trig
            : visible(opener)
              ? opener
              : (dockOpts.current.fallbackFocus?.() ?? null);
          fallback?.focus();
        });
      }
    } else if (!open) {
      exited.current?.();
    }
  }, [isDock, open, ref]);

  useEffect(() => {
    if (open || !isPanel) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      exited.current?.();
      return;
    }
    const t = setTimeout(() => exited.current?.(), EXIT_MS + 60);
    return () => clearTimeout(t);
  }, [open, isPanel]);

  const isPage = presentation === "page";
  const closeButton = (
    <button
      type="button"
      className={styles.close}
      data-panel-close
      aria-label={closeLabel}
      disabled={closeDisabled}
      onClick={close}
    >
      {isPage && closeText ? closeText : "×"}
    </button>
  );

  function handleDockKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.stopPropagation();
      e.preventDefault();
      closeCb.current();
    }
  }

  const surface = (
    <section
      className={cx(styles.panel, className)}
      data-presentation={presentation}
      data-event-dock={isDock ? "true" : undefined}
      data-size={size}
      role={isPanel ? "dialog" : undefined}
      aria-modal={isPanel ? true : undefined}
      aria-label={label}
      aria-labelledby={label ? undefined : labelledBy}
      ref={ref}
      onKeyDown={isPanel ? onKeyDown : isDock ? handleDockKeyDown : undefined}
      inert={isPanel && !open}
    >
      {/* A page is left by going back, so its button leads the bar; a panel is closed from the far corner. */}
      <div className={styles.bar}>
        {isPage ? closeButton : <div className={styles.barStart}>{bar}</div>}
        <div className={styles.barActions}>
          {isPage ? bar : null}
          {actions}
          {isPage ? null : closeButton}
        </div>
      </div>
      {notices}
      <div className={styles.body} key={contentKey}>
        {children}
      </div>
      {footer ? <div className={styles.footer}>{footer}</div> : null}
    </section>
  );

  if (isDock) return open ? surface : null;
  if (!isPanel) return <main className={styles.page}>{surface}</main>;
  return createPortal(
    <div
      className={styles.backdrop}
      data-modal
      data-state={open ? "open" : "closing"}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onAnimationEnd={(e) => {
        if (!open && e.target === e.currentTarget) onExited?.();
      }}
    >
      {surface}
    </div>,
    document.body,
  );
}

/** A notice under the panel's bar: unsaved changes to keep or discard, or another choice that needs an answer. */
export function PanelNotice({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className={styles.notice} role="alert">
      <p>{children}</p>
      {actions ? <div>{actions}</div> : null}
    </div>
  );
}

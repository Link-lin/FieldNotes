"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { prefersReducedMotion } from "@/lib/dom";
import { useDialog } from "@/lib/use-dialog";
import styles from "./Modal.module.css";

type Props = {
  title: string;
  subtitle?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  /** Where focus goes if the trigger no longer exists after the dialog closes. */
  fallbackFocus?: () => HTMLElement | null;
  /** A stable selector for the trigger, used when a re-render replaced it. */
  triggerSelector?: string | null;
};

/** Accessible dialog: focus trap, inert background, Escape to close, focus returned to the trigger. */
export function Modal({ title, subtitle, onClose, children, fallbackFocus, triggerSelector }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [closing, setClosing] = useState(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const requestClose = () => {
    if (closing) return;
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    setClosing(true);
  };

  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => onCloseRef.current(), 220);
    return () => clearTimeout(timer);
  }, [closing]);

  const { onKeyDown, close } = useDialog(ref, {
    active: !closing,
    onClose: requestClose,
    fallbackFocus,
    triggerSelector,
  });

  return createPortal(
    <div
      className={styles.backdrop}
      data-modal
      data-state={closing ? "closing" : "open"}
      inert={closing || undefined}
      onMouseDown={(e) => !closing && e.target === e.currentTarget && close()}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={ref}
        onKeyDown={onKeyDown}
      >
        <h2 className={styles.title} id={titleId}>
          {title}
        </h2>
        {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        {typeof children === "function" ? children(close) : children}
      </div>
    </div>,
    document.body,
  );
}

/** The row of buttons at the foot of a dialog, aligned right. */
export function ModalActions({ children }: { children: React.ReactNode }) {
  return <div className={styles.actions}>{children}</div>;
}

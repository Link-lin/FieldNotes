"use client";

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { PlanItemDTO } from "@/shared/dto";
import { stayName } from "@/shared/stay";
import { useDialog } from "@/lib/use-dialog";
import styles from "./ShowCard.module.css";

/** A card needs somewhere to go; a flight's airport is not an address to hand a driver. */
export const canShowCard = (item: PlanItemDTO) => !item.flightDetails && Boolean(item.location);

const LARGEST = 112;
/** Below this a driver can't read it at arm's length, so a word that keeps the type smaller is broken instead. */
const READABLE = 36;
const SMALLEST = 20;

/** The largest type size at which the words fit their box without being cut off. */
function largestFit(box: HTMLElement) {
  let [low, high] = [SMALLEST, LARGEST];
  while (low < high) {
    const size = Math.ceil((low + high) / 2);
    box.style.fontSize = `${size}px`;
    if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) low = size;
    else high = size - 1;
  }
  box.style.fontSize = `${low}px`;
  return low;
}

/** Whole words if they can be large enough; else words may break, and at the smallest size the box scrolls. */
function fit(box: HTMLElement) {
  box.removeAttribute("data-long");
  if (largestFit(box) >= READABLE) return;
  box.setAttribute("data-long", "");
  largestFit(box);
}

/** Keeps the screen on, where the browser can, until the card closes. It lets go by itself when the tab is hidden. */
function useAwake() {
  useEffect(() => {
    if (!("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then(
        (got) => {
          if (done) void got.release();
          else lock = got;
        },
        // Refused on low battery; the card works the same without it.
        () => {},
      );
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release();
    };
  }, []);
}

/** TRIP-18: an event's name and address, large and black on white, to hold up to a driver. */
export function ShowCard({
  item,
  triggerSelector,
  onClose,
}: {
  item: PlanItemDTO;
  triggerSelector: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const nameId = useId();
  const { onKeyDown } = useDialog(ref, { active: true, onClose, triggerSelector });
  useAwake();

  useLayoutEffect(() => {
    const box = words.current!;
    const sizes = new ResizeObserver(() => fit(box));
    sizes.observe(box);
    void document.fonts.ready.then(() => box.isConnected && fit(box));
    return () => sizes.disconnect();
  }, [item]);

  return createPortal(
    <div
      className={styles.card}
      data-modal
      data-show-card
      role="dialog"
      aria-modal="true"
      aria-labelledby={nameId}
      ref={ref}
      onKeyDown={onKeyDown}
      // A tap on the card is not a tap on what opened it.
      onClick={(e) => e.stopPropagation()}
    >
      <button type="button" className={styles.close} onClick={onClose}>
        Close
      </button>
      <div className={styles.words} ref={words}>
        <p className={styles.name} id={nameId}>
          {item.type === "lodging" ? stayName(item.title) : item.title}
        </p>
        <p className={styles.address}>{item.location}</p>
      </div>
      {item.confirmationRef ? (
        <p className={styles.reference}>
          Booking reference <strong>{item.confirmationRef}</strong>
        </p>
      ) : null}
    </div>,
    document.body,
  );
}

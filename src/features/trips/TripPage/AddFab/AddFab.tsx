"use client";

import { useEffect, useState } from "react";
import { PlusIcon } from "@/components/ui/Icon/icons";
import styles from "./AddFab.module.css";

/** Bottom viewport band (px) where the phone FAB sits, plus breathing room above the phone day picker. */
const PHONE_FAB_CLEARANCE = 104;

/**
 * The floating "Add to itinerary" button that stays on screen for people who can edit.
 * On phones (<= 600 px), hides while the header's Add to itinerary button is visible or while the
 * phone day picker sits in the bottom FAB band so Next day is never obscured at any scroll position.
 */
export function AddFab({ onClick }: { onClick: () => void }) {
  const [phoneHidden, setPhoneHidden] = useState(false);

  useEffect(() => {
    const topAdd = document.querySelector<HTMLElement>("[data-add-top]");
    const picker = document.querySelector<HTMLElement>("[data-day-picker]");
    if (!topAdd && !picker) return;

    const update = () => {
      const vh = window.innerHeight;
      let hide = false;
      if (topAdd) {
        const r = topAdd.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh) hide = true;
      }
      if (!hide && picker) {
        const r = picker.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > vh - PHONE_FAB_CLEARANCE && r.top < vh) hide = true;
      }
      setPhoneHidden((prev) => (prev === hide ? prev : hide));
    };

    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(update, { threshold: [0, 1] });
      if (topAdd) observer.observe(topAdd);
      if (picker) observer.observe(picker);
    }

    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, []);

  return (
    <button
      className={styles.fab}
      type="button"
      data-fab
      data-phone-hidden={phoneHidden || undefined}
      onClick={onClick}
    >
      <PlusIcon /> Add to itinerary
    </button>
  );
}

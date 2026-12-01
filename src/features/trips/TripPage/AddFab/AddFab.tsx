"use client";

import { useEffect, useState } from "react";
import { PlusIcon } from "@/components/ui/Icon/icons";
import styles from "./AddFab.module.css";

/**
 * The floating "Add to itinerary" button that stays on screen for people who can edit.
 * On phones (<= 600 px), hides while the header's own Add to itinerary button is visible
 * so it never covers the phone day picker's Next button on initial load.
 */
export function AddFab({ onClick }: { onClick: () => void }) {
  const [headerVisible, setHeaderVisible] = useState(false);

  useEffect(() => {
    const topAdd = document.querySelector<HTMLElement>("[data-add-top]");
    if (!topAdd || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        setHeaderVisible(entries[0]?.isIntersecting ?? false);
      },
      { threshold: 0 },
    );
    observer.observe(topAdd);
    return () => observer.disconnect();
  }, []);

  return (
    <button
      className={styles.fab}
      type="button"
      data-fab
      data-header-visible={headerVisible || undefined}
      onClick={onClick}
    >
      <PlusIcon /> Add to itinerary
    </button>
  );
}

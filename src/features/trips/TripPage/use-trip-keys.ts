import { useEffect, useRef } from "react";
import type { PlanItemDTO } from "@/shared/dto";
import { scrollBehavior } from "@/lib/dom";
import type { createMapFocus } from "./MapPanel/map-focus";
import type { useTripPanels } from "./useTripPanels";
import type { TripView } from "./TripViewNav/TripViewNav";

/** TRIP-9: Cmd or Ctrl K opens the command palette; J and K step through the events shown. */
export function useTripKeys({
  view,
  paletteOpen,
  setPaletteOpen,
  setPaletteQuery,
  eventModalOpen,
  eventDocked,
  shown,
  activeEventId,
  kbdEventId,
  setKbdEventId,
  mapFocus,
  root,
  panels,
}: {
  view: TripView;
  paletteOpen: boolean;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPaletteQuery: (query: string) => void;
  eventModalOpen: boolean;
  eventDocked: boolean;
  shown: PlanItemDTO[];
  activeEventId: string | null;
  kbdEventId: string | null;
  setKbdEventId: (id: string) => void;
  mapFocus: ReturnType<typeof createMapFocus>;
  root: React.RefObject<HTMLDivElement | null>;
  panels: ReturnType<typeof useTripPanels>;
}) {
  const onGlobalKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const isEditable = (el: HTMLElement | null) =>
      Boolean(
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable ||
          el.closest('[contenteditable="true"]')),
      );
    const isMac =
      typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

    onGlobalKeyRef.current = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        if (!e.metaKey && e.ctrlKey && isMac && isEditable(target)) return;
        if (
          !paletteOpen &&
          document.querySelector('[data-modal]:not([data-command-palette]):not([data-state="closing"])')
        )
          return;
        e.preventDefault();
        setPaletteQuery("");
        return setPaletteOpen((open) => !open);
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== "j" && e.key !== "k")) return;
      if (view !== "itinerary" || paletteOpen || eventModalOpen || shown.length === 0) return;
      if (isEditable(target) || target?.closest('[role="dialog"], [role="menu"]')) return;

      const currentId = activeEventId ?? kbdEventId;
      const idx = currentId ? shown.findIndex((item) => item.id === currentId) : -1;
      const delta = e.key === "j" ? 1 : -1;
      const targetItem =
        shown[idx === -1 ? (delta > 0 ? 0 : shown.length - 1) : (idx + delta + shown.length) % shown.length];
      if (!targetItem) return;

      e.preventDefault();
      setKbdEventId(targetItem.id);
      mapFocus.set(targetItem.coordinates ? { kind: "event", id: targetItem.id } : null);
      const row = root.current?.querySelector<HTMLElement>(`[data-timeline] [data-hl="${CSS.escape(targetItem.id)}"]`);
      row?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
      if (eventDocked && panels.panel?.kind === "event" && panels.panel.open) panels.go(targetItem);
      else row?.querySelector<HTMLElement>("[data-details]")?.focus({ preventScroll: true });
    };
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onGlobalKeyRef.current(e);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

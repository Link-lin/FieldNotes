import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { PlanItemDTO } from "@/shared/dto";
import { isPhoneWidth } from "@/lib/client-value";
import { connection } from "@/lib/connection";
import { rememberEventReturn } from "@/lib/event-return";
import { isPanelEntry, keepPanelEntryMark, panelEntry } from "@/lib/panel-history";
import type { QuickAddPrefill } from "./DaySection/QuickAddRow/QuickAddRow";
import type { PanelGuard } from "../EventPanel/EventPanel";
import type { TripView } from "./TripViewNav/TripViewNav";
import { panelFromSearch, type PanelRequest, type TripFocus } from "./panel-request";

export type { PanelRequest, TripFocus };

type Panel =
  | {
      kind: "event";
      id: string;
      open: boolean;
      snapshot: PlanItemDTO;
      focusTitle: boolean;
      trigger: string;
      fresh?: boolean;
    }
  | { kind: "add"; open: boolean; date: string; trigger: string | null; prefill?: QuickAddPrefill | null }
  | { kind: "trip"; open: boolean; focus: TripFocus; trigger: string | null }
  | { kind: "share"; open: boolean; trigger: string | null };

const PARAMS = ["event", "add", "trip", "share"] as const;

function urlFor(panel: Panel | null): string {
  const url = new URL(window.location.href);
  PARAMS.forEach((p) => url.searchParams.delete(p));
  if (panel?.kind === "event") url.searchParams.set("event", panel.id);
  if (panel?.kind === "add") url.searchParams.set("add", panel.date || "all");
  if (panel?.kind === "trip") url.searchParams.set("trip", panel.focus);
  if (panel?.kind === "share") url.searchParams.set("share", "1");
  return `${url.pathname}${url.search}${url.hash}`;
}

const sameKind = (a: PanelRequest | null, b: Panel | null) =>
  !!a && !!b && a.kind === b.kind && (a.kind !== "event" || (b.kind === "event" && a.id === b.id));

type From = "address" | "history";

/** Trip page side-panel & history state manager (TRIP-1, TRIP-9, TRIP-10, DASH-6, ACCESS-3). */
export function useTripPanels({
  tripId,
  items,
  shown,
  day,
  view,
  allows,
  closeMenu,
  onPanelPop,
}: {
  tripId: string;
  items: PlanItemDTO[];
  shown: PlanItemDTO[];
  day: string;
  view: TripView;
  allows: (want: PanelRequest) => boolean;
  closeMenu: () => void;
  onPanelPop?: () => void;
}) {
  const router = useRouter();
  const [panel, setPanel] = useState<Panel | null>(null);
  const pushed = useRef(false);
  const guard = useRef<PanelGuard | null>(null);
  const onPanelPopRef = useRef(onPanelPop);
  useEffect(() => {
    onPanelPopRef.current = onPanelPop;
  }, [onPanelPop]);
  const live = useRef({ panel, items });
  useEffect(() => {
    live.current = { panel, items };
  });

  const current = panel?.kind === "event" ? items.find((c) => c.id === panel.id) : undefined;
  const item =
    panel?.kind === "event" ? (current && current.version >= panel.snapshot.version ? current : panel.snapshot) : null;
  const gone = panel?.kind === "event" && !current && !panel.fresh;
  if (panel?.kind === "event" && panel.fresh && current) setPanel({ ...panel, fresh: false });
  const at = item ? shown.findIndex((c) => c.id === item.id) : -1;

  function show(next: Panel, history: "push" | "replace" | "arrive" | "none") {
    setPanel(next);
    if (history === "none") return;
    const url = urlFor(next);
    if (history === "arrive") window.history.replaceState(null, "", urlFor(null));
    if (history === "push" || history === "arrive") {
      window.history.pushState(panelEntry(), "", url);
      pushed.current = true;
    } else window.history.replaceState(pushed.current ? panelEntry() : null, "", url);
  }

  const how = (from?: From) =>
    from === "address" ? "arrive" : from === "history" || live.current.panel?.open ? "replace" : "push";

  function guardedSwitch(run: () => void, from?: From) {
    if (!from && live.current.panel?.open && guard.current && !guard.current(run)) return;
    run();
  }

  function openEvent(
    event: PlanItemDTO,
    { focusTitle = false, trigger, from }: { focusTitle?: boolean; trigger?: string; from?: From } = {},
  ) {
    closeMenu();
    // The event's own page needs the server; without it the event opens here.
    if (isPhoneWidth() && connection.isOnline()) {
      const q = new URLSearchParams();
      if (view !== "itinerary") q.set("view", view);
      else if (day !== "all") q.set("day", day);
      if (focusTitle) q.set("edit", "1");
      const href = `/trips/${tripId}/items/${event.id}${q.size ? `?${q}` : ""}`;
      if (from) router.replace(href);
      else {
        rememberEventReturn(tripId, event.id);
        router.push(href);
      }
      return;
    }
    const curOpen = live.current.panel;
    if (!from && curOpen?.kind === "event" && curOpen.open && curOpen.id === event.id && !focusTitle) return;
    guardedSwitch(
      () =>
        show(
          {
            kind: "event",
            id: event.id,
            open: true,
            snapshot: event,
            focusTitle,
            trigger: trigger ?? (focusTitle ? `[data-menu="${event.id}"]` : `[data-details="${event.id}"]`),
          },
          how(from),
        ),
      from,
    );
  }

  function openAdd(date: string, trigger: string | null, from?: From, prefill?: QuickAddPrefill | null) {
    closeMenu();
    const curOpen = live.current.panel;
    if (!from && !prefill && curOpen?.kind === "add" && curOpen.open && curOpen.date === date) return;
    guardedSwitch(() => show({ kind: "add", open: true, date, trigger, prefill: prefill ?? null }, how(from)), from);
  }

  const openTrip = (focus: TripFocus, trigger: string | null, from?: From) =>
    guardedSwitch(() => show({ kind: "trip", open: true, focus, trigger }, how(from)), from);

  const openShare = (trigger: string | null, from?: From) =>
    guardedSwitch(() => show({ kind: "share", open: true, trigger }, how(from)), from);

  function openRequest(want: PanelRequest, from: From) {
    if (want.kind === "event") {
      const found = live.current.items.find((c) => c.id === want.id);
      if (found) openEvent(found, { focusTitle: want.focusTitle, from });
      else window.history.replaceState(null, "", urlFor(null));
    } else if (want.kind === "add") openAdd(want.date, null, from);
    else if (want.kind === "trip") openTrip(want.focus, null, from);
    else openShare(null, from);
  }

  const closing = useRef<(() => void) | null>(null);
  /** Does `next` once no panel is open, closing one first, after asking about unsaved changes. */
  function closeThen(next: () => void) {
    if (!live.current.panel?.open) return next();
    guardedSwitch(() => void close().then(next));
  }

  function close(): Promise<void> {
    setPanel((s) => (s ? { ...s, open: false } : s));
    if (!pushed.current) {
      window.history.replaceState(null, "", urlFor(null));
      return Promise.resolve();
    }
    pushed.current = false;
    return new Promise((resolve) => {
      const done = () => {
        if (closing.current === done) closing.current = null;
        resolve();
      };
      closing.current = done;
      window.history.back();
      setTimeout(done, 600);
    });
  }

  const arriving = useRef(true);
  useEffect(() => {
    if (!arriving.current) return;
    const frame = requestAnimationFrame(() => {
      arriving.current = false;
      const want = panelFromSearch(window.location.search);
      if (want && allows(want)) {
        if (isPanelEntry()) pushed.current = true;
        openRequest(want, isPanelEntry() ? "history" : "address");
      } else if (want) window.history.replaceState(null, "", urlFor(null));
    });
    return () => cancelAnimationFrame(frame);
  });

  const reopen = useRef(openRequest);
  useEffect(() => {
    reopen.current = openRequest;
  });
  useEffect(() => {
    const onPop = () => {
      if (closing.current) {
        closing.current();
        onPanelPopRef.current?.();
        return;
      }
      const want = panelFromSearch(window.location.search);
      const openPanel = live.current.panel?.open ? live.current.panel : null;
      if (openPanel && !sameKind(want, openPanel)) {
        if (guard.current && !guard.current()) {
          window.history.pushState(panelEntry(), "", urlFor(openPanel));
          pushed.current = true;
        } else {
          pushed.current = false;
          setPanel((s) => (s ? { ...s, open: false } : s));
        }
        onPanelPopRef.current?.();
        return;
      }
      if (!openPanel && want) {
        pushed.current = true;
        reopen.current(want, "history");
        onPanelPopRef.current?.();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (panel?.open && pushed.current && sameKind(panelFromSearch(window.location.search), panel)) keepPanelEntryMark();
  });

  const showEventPanel = (event: PlanItemDTO, fresh: boolean, trigger: string) =>
    show({ kind: "event", id: event.id, open: true, snapshot: event, focusTitle: false, fresh, trigger }, "replace");

  return {
    panel,
    item,
    gone,
    guard,
    previous: at > 0 ? (shown[at - 1] ?? null) : null,
    next: at >= 0 ? (shown[at + 1] ?? null) : null,
    openEvent,
    openAdd,
    openTrip,
    openShare,
    close,
    closeThen,
    exited: () => setPanel((s) => (s && !s.open ? null : s)),
    go: (event: PlanItemDTO, fresh = false) =>
      showEventPanel(
        event,
        fresh,
        view === "bookings" ? `[data-task-open="${event.id}"]` : `[data-details="${event.id}"]`,
      ),
    acceptSaved: (saved: PlanItemDTO) =>
      setPanel((s) => (s?.kind === "event" && s.id === saved.id ? { ...s, snapshot: saved } : s)),
    created: (saved: PlanItemDTO) => {
      if (isPhoneWidth()) {
        setPanel(null);
        pushed.current = false;
        rememberEventReturn(tripId, saved.id);
        router.replace(`/trips/${tripId}/items/${saved.id}${day !== "all" ? `?day=${encodeURIComponent(day)}` : ""}`);
        return;
      }
      showEventPanel(saved, true, `[data-details="${saved.id}"]`);
    },
  };
}

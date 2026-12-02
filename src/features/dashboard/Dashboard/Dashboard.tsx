"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DashboardDTO } from "@/shared/dto";
import { useToast } from "@/components/ui/Toast/Toast";
import { TripDetails } from "@/features/trips/TripDetails/TripDetails";
import { lastWriteAt } from "@/lib/api";
import { isPanelEntry, keepPanelEntryMark, panelEntry } from "@/lib/panel-history";
import { useLiveRevision } from "@/lib/use-live-revision";
import { rememberReturn, innerScroller, takeReturn } from "@/lib/dashboard-return";
import { GlobeLoading } from "./GlobeLoading/GlobeLoading";
import { Hero } from "./Hero/Hero";
import { StatusCard } from "./StatusCard/StatusCard";
import { TripList, type Filter } from "./TripList/TripList";
import styles from "./Dashboard.module.css";

/** The status filter, which the dashboard page reads from its address. */
export type { Filter };

const Globe = dynamic(() => import("./Globe/Globe").then((m) => m.Globe), {
  ssr: false,
  loading: () => <GlobeLoading className={styles.globe} />,
});

/** A change that lands this soon after this tab saved something is its own (TRIP-11). */
const OWN_CHANGE_MS = 2500;

/** The dashboard's address with or without the New trip panel (`?new=trip`). */
function newTripUrl(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("new", "trip");
  else url.searchParams.delete("new");
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The atlas (DASH-1, DASH-7): globe-first layout with the status card over the globe's top-left
 * (in flow above the globe below 1,061 px) and the trip list in a 420 px right side panel that
 * scrolls on its own. Narrow screens place the list first and the globe below it; accounts with
 * no trips show the introduction in place of the globe.
 */
export function Dashboard({
  data,
  focus,
  initialFilter,
}: {
  data: DashboardDTO;
  focus: string | null;
  initialFilter: Filter;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [selected, setSelected] = useState<string | null>(focus);
  const [focusKey, setFocusKey] = useState(focus ? 1 : 0);
  // New trip opens in the side panel (DASH-3); false while it slides out.
  const [creating, setCreating] = useState<{ open: boolean } | null>(null);
  const visible = useMemo(
    () => data.trips.filter((t) => filter === "all" || t.status === filter),
    [data.trips, filter],
  );
  const hasTrips = data.trips.length > 0;

  // TRIP-11: trips created or shared elsewhere (a connected chat, another tab) appear on their own, with a short note.
  useLiveRevision("/api/dashboard/revision", data.revision);
  const toast = useToast();
  const loaded = useRef(data);
  useEffect(() => {
    const before = loaded.current;
    loaded.current = data;
    if (before === data || Date.now() - lastWriteAt() < OWN_CHANGE_MS) return;
    const known = new Set(before.trips.map((t) => t.id));
    const added = data.trips.filter((t) => !known.has(t.id));
    if (added.length === 1) toast({ message: `New trip: ${added[0]!.title}.`, quiet: true });
    else if (added.length > 1) toast({ message: `${added.length} new trips.`, quiet: true });
  }, [data, toast]);

  function select(id: string | null, fromGlobe: boolean) {
    setSelected(id);
    if (!fromGlobe && id) {
      setFocusKey((k) => k + 1);
      // On phones and tablets (<= 1060 px) the trip list sits above the globe: bring the globe
      // into view and focus its callout (or canvas) without interrupting smooth scroll.
      if (typeof window !== "undefined" && window.matchMedia("(max-width: 1060px)").matches) {
        const globe = document.querySelector<HTMLElement>('section[aria-label="Globe"]');
        if (globe) {
          const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          globe.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
          requestAnimationFrame(() => {
            const target =
              globe.querySelector<HTMLElement>("[data-trip-link]") ?? globe.querySelector<HTMLElement>("canvas");
            target?.focus({ preventScroll: true });
          });
        }
      }
    }
    if (fromGlobe && id) document.querySelector(`[data-trip="${id}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // Coming back from a trip: restore scroll and focus the card's entry point.
  useEffect(() => {
    const saved = takeReturn();
    if (!saved?.trip || focus) return;
    const booking = saved.booking
      ? document.querySelector<HTMLElement>(`[data-booking-link="${CSS.escape(saved.trip)}"]`)
      : null;
    const link = booking ?? document.querySelector<HTMLElement>(`[data-open="${CSS.escape(saved.trip)}"]`);
    if (!link) return;
    const list = innerScroller();
    if (list && typeof saved.list === "number") list.scrollTop = saved.list;
    if (typeof saved.y === "number") window.scrollTo(0, saved.y);
    link.focus({ preventScroll: typeof saved.y === "number" });
  }, [focus]);

  // Any link into a trip remembers where the dashboard was.
  const onOpen = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest?.("[data-trip-link]");
    const id = link?.getAttribute("data-trip-link");
    if (id) rememberReturn(id, link?.hasAttribute("data-booking-link") ?? false);
  };

  // New trip has an address (`?new=trip`): opening it adds a history entry, so browser Back closes it (asking first about
  // anything typed), Forward and a reload open it again, and the trip it creates takes its place in history.
  // `creatingNow` is the panel's state between renders, for Back; `pushed` whether this page added its entry.
  const creatingNow = useRef(false);
  const pushed = useRef(false);
  const newGuard = useRef<(() => boolean) | null>(null);
  const showNew = (open: boolean) => {
    creatingNow.current = open;
    setCreating((c) => (open ? { open: true } : c ? { open: false } : c));
  };
  function openNew() {
    showNew(true);
    window.history.pushState(panelEntry(), "", newTripUrl(true));
    pushed.current = true;
  }
  /** Closes New trip (it has already asked about anything typed). */
  function closeNew() {
    showNew(false);
    if (!pushed.current) return window.history.replaceState(null, "", newTripUrl(false));
    pushed.current = false;
    window.history.back();
  }
  function onTripCreated(id: string) {
    creatingNow.current = false;
    if (pushed.current) {
      pushed.current = false;
      router.replace(`/trips/${id}`);
    } else {
      window.history.replaceState(null, "", newTripUrl(false));
      router.push(`/trips/${id}`);
    }
  }
  // Arriving at ?new=trip opens New trip once, over an entry for the dashboard without it, so Back closes New trip (asking
  // about anything typed) rather than leaving with it; coming back to New trip's own entry (Back or Forward from another
  // page, a reload) reuses it (`panel-history.ts`). Without permission to create trips the address just drops it. Read
  // from the address as it is now: Back to the dashboard restores its first render, whose New trip may have closed
  // since. A frame also survives development's double mount.
  const arriving = useRef(true);
  const canCreate = useRef(data.canCreateTrips);
  useEffect(() => {
    if (!arriving.current) return;
    const frame = requestAnimationFrame(() => {
      arriving.current = false;
      if (new URLSearchParams(window.location.search).get("new") !== "trip") return;
      if (!canCreate.current) return window.history.replaceState(null, "", newTripUrl(false));
      if (!isPanelEntry()) {
        window.history.replaceState(null, "", newTripUrl(false));
        window.history.pushState(panelEntry(), "", newTripUrl(true));
      }
      pushed.current = true;
      showNew(true);
    });
    return () => cancelAnimationFrame(frame);
  });
  // Back and Forward. Added once: the router re-renders the page while the event is being dispatched.
  useEffect(() => {
    const onPop = () => {
      const wanted = new URLSearchParams(window.location.search).get("new") === "trip";
      if (creatingNow.current && !wanted) {
        if (newGuard.current && !newGuard.current()) {
          // Something typed: the panel keeps its entry and asks.
          window.history.pushState(panelEntry(), "", newTripUrl(true));
          pushed.current = true;
          return;
        }
        pushed.current = false;
        showNew(false);
      } else if (!creatingNow.current && wanted && canCreate.current) {
        pushed.current = true;
        showNew(true);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // A refresh (a trip created or shared elsewhere) replaces the entry's history state: keep New trip's mark on it.
  useEffect(() => {
    if (creating?.open && pushed.current && new URLSearchParams(window.location.search).get("new") === "trip")
      keepPanelEntryMark();
  });

  function onFilter(f: Filter) {
    setFilter(f);
    const url = new URL(window.location.href);
    if (f === "all") url.searchParams.delete("filter");
    else url.searchParams.set("filter", f);
    url.searchParams.delete("focus");
    window.history.replaceState(window.history.state, "", url);
    const sel = data.trips.find((t) => t.id === selected);
    if (sel && f !== "all" && sel.status !== f) setSelected(null);
  }

  return (
    <div className={styles.dash} data-one-screen data-has-trips={hasTrips || undefined}>
      <div className={styles.split} onClickCapture={onOpen}>
        <div className={styles.stageWrap}>
          {hasTrips ? (
            <>
              <Globe
                className={styles.globe}
                trips={visible}
                selectedId={selected}
                focusKey={focusKey}
                onSelect={select}
                hasStatus={Boolean(data.statusTrip)}
                initialTripId={data.statusTrip?.tripId ?? null}
              />
              {data.statusTrip ? <StatusCard className={styles.status} status={data.statusTrip} /> : null}
            </>
          ) : (
            <Hero className={styles.hero} data={data} onCreate={openNew} />
          )}
        </div>
        <div className={styles.panel} id="dashboard-trip-pane" data-dash-scroll>
          <TripList
            className={styles.trips}
            trips={data.trips}
            bookingTasks={data.ownerBookingTasks}
            filter={filter}
            onFilter={onFilter}
            selectedId={selected}
            onShowOnGlobe={(id) => select(id, false)}
            canCreate={data.canCreateTrips}
            onCreate={openNew}
          />
          {hasTrips ? (
            <p className={styles.foot}>
              Markers are approximate destinations, never live location. The globe uses bundled map data and sends
              nothing to a map service.
            </p>
          ) : null}
        </div>
      </div>
      {creating ? (
        <TripDetails
          trip={null}
          open={creating.open}
          recentCurrencies={data.recentCurrencies}
          guardRef={newGuard}
          onClose={closeNew}
          onCreated={onTripCreated}
          onExited={() => setCreating(null)}
        />
      ) : null}
    </div>
  );
}

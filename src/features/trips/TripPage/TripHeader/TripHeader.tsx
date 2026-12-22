"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TripDetailDTO, TripSummaryDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import {
  CalendarIcon,
  CopyIcon,
  DotsIcon,
  EditIcon,
  GlobeIcon,
  PlusIcon,
  PrinterIcon,
  SearchIcon,
  ShareIcon,
  SparkleIcon,
  TrashIcon,
  BackIcon,
  ImageIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuAnchor, MenuItem, MenuLink } from "@/components/ui/Menu/Menu";
import { cx } from "@/lib/cx";
import { dashboardUrl } from "@/lib/dashboard-return";
import { useOnline } from "@/lib/connection";
import { TripTitleField } from "@/features/trips/TripTitleField/TripTitleField";
import { CoverView } from "./CoverView/CoverView";
import { tripHeaderFacts } from "./facts";
import { OfflineLabel } from "@/components/layout/OfflineLabel/OfflineLabel";
import { NeedsConnection } from "@/components/ui/NeedsConnection/NeedsConnection";
import { NEEDS_CONNECTION } from "@/lib/api";
import { clockTime } from "@/lib/format";
import { useSaveState } from "@/lib/offline/save";
import { takeOpenedByKeys } from "@/lib/dashboard-return";
import styles from "./TripHeader.module.css";

/** TRIP-4: the title row, the same in all four views: back, title, facts, Share, More and Add. */
export function TripHeader({
  trip,
  canEdit,
  canManage,
  canCreateTrips = false,
  activeDay = "all",
  cost,
  attention,
  onAdd,
  onEdit,
  onShare,
  onCopyRecommendations,
  onDuplicatePlaces,
  onShowDeleted,
  deletedCount = 0,
  onOpenChat,
  pendingProposalCount = 0,
  aiRunning = false,
  aiRunDetail = null,
  onOpenPalette,
  onTripSaved,
}: {
  trip: TripDetailDTO["trip"];
  canEdit: boolean;
  canManage: boolean;
  canCreateTrips?: boolean;
  activeDay?: string;
  /** The planned cost, shown with the facts on phones, where the tabs have no room for it. */
  cost?: React.ReactNode;
  /** What wants a look, at the end of the facts line. */
  attention?: React.ReactNode;
  onAdd: () => void;
  onEdit: (trigger: string) => void;
  onShare: (trigger: string) => void;
  onCopyRecommendations?: () => void;
  onDuplicatePlaces?: () => void;
  onShowDeleted?: () => void;
  deletedCount?: number;
  onOpenChat?: () => void;
  pendingProposalCount?: number;
  aiRunning?: boolean;
  aiRunDetail?: string | null;
  onOpenPalette: () => void;
  onTripSaved?: (trip: TripSummaryDTO) => void;
}) {
  const router = useRouter();
  const offline = !useOnline();
  const saved = useSaveState(trip.id);
  useEffect(() => {
    if (takeOpenedByKeys()) document.getElementById("trip-title")?.focus({ preventScroll: true });
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewingCover, setViewingCover] = useState(false);
  const more = useRef<HTMLButtonElement | null>(null);
  const facts = tripHeaderFacts(trip);
  const singleDay = activeDay !== "all" ? activeDay : null;
  const chatNews = aiRunning || pendingProposalCount > 0;

  // Focus returns to More before the action runs, so a dialog it opens gives focus back there.
  const run = (action: () => void) => () => {
    setMenuOpen(false);
    more.current?.focus();
    action();
  };
  const close = () => setMenuOpen(false);

  return (
    <header className={styles.head}>
      <Link
        className={styles.back}
        href="/"
        aria-label="All trips"
        data-print-hide
        onClick={(e) => {
          const url = dashboardUrl();
          if (url !== "/") {
            e.preventDefault();
            router.push(url);
          }
        }}
      >
        <BackIcon />
      </Link>
      <div className={styles.lead}>
        <TripTitleField
          tripId={trip.id}
          title={trip.title}
          canEdit={canManage}
          as="h1"
          headingId="trip-title"
          className={styles.title}
          focusable
          onSaved={onTripSaved}
        />
        <p className={styles.facts}>
          <span className={styles.group}>
            {facts.line.map((part) => (
              <span key={part}>{part}</span>
            ))}
            {facts.role ? <span data-trip-role>{facts.role}</span> : null}
          </span>
          {/* What changes: a line of its own where the facts do not fit on one. */}
          <span className={styles.group} data-follows={attention ? "true" : undefined}>
            {cost ? <span className={styles.cost}>{cost}</span> : null}
            {attention ? <span data-print-hide>{attention}</span> : null}
            <OfflineLabel className={styles.offline} />
          </span>
        </p>
      </div>
      <div className={styles.actions} data-print-hide>
        {canManage ? (
          <Button
            className={styles.share}
            variant="quiet"
            data-share-trip
            disabled={offline}
            title={offline ? NEEDS_CONNECTION : undefined}
            onClick={() => onShare("[data-share-trip]")}
          >
            Share
          </Button>
        ) : null}
        <Menu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          popupClassName={styles.popup}
          trigger={({ ref, ...props }) => (
            <Button
              ref={(el) => {
                ref.current = el;
                more.current = el;
              }}
              className={styles.more}
              variant="quiet"
              data-more
              aria-label={aiRunning ? "More (AI Planner is running)" : "More"}
              title={aiRunning ? (aiRunDetail ?? "AI Planner running in background") : undefined}
              {...props}
            >
              <span className={styles.label}>More</span>
              <span className={styles.icon} aria-hidden="true">
                <DotsIcon />
              </span>
              {chatNews ? <span className={cx(styles.dot, aiRunning && "ai-running-dot")} /> : null}
            </Button>
          )}
          footer={
            saved.savedAt || saved.saving ? (
              <p className={styles.saved} data-saved-state role="status">
                {saved.saving && !saved.savedAt
                  ? "Saving for offline…"
                  : `Saved on this device, ${clockTime(saved.savedAt!)}`}
              </p>
            ) : null
          }
        >
          {canManage ? (
            <>
              <MenuItem
                icon={<EditIcon />}
                data-edit-trip
                disabled={offline}
                onClick={run(() => onEdit("[data-more]"))}
              >
                Trip details
                {offline ? <NeedsConnection /> : null}
              </MenuItem>
              <MenuItem
                className={styles.phoneItem}
                icon={<ShareIcon />}
                disabled={offline}
                onClick={run(() => onShare("[data-more]"))}
              >
                Share
                {offline ? <NeedsConnection /> : null}
              </MenuItem>
            </>
          ) : null}
          {onOpenChat ? (
            <MenuItem icon={<SparkleIcon />} data-ai-planner disabled={offline} onClick={run(onOpenChat)}>
              AI Planner
              {offline ? <NeedsConnection /> : null}
              {pendingProposalCount > 0 ? (
                <span className={styles.badge}>{pendingProposalCount} proposed</span>
              ) : aiRunning ? (
                <span className={styles.badge}>Running</span>
              ) : null}
            </MenuItem>
          ) : null}
          <MenuItem icon={<SearchIcon />} data-palette-trigger onClick={run(onOpenPalette)}>
            Jump to… <kbd className={styles.kbd}>⌘K</kbd>
          </MenuItem>
          {offline ? (
            <MenuItem icon={<CalendarIcon />} disabled>
              Download calendar (.ics)
              <NeedsConnection />
            </MenuItem>
          ) : (
            <>
              <MenuAnchor icon={<CalendarIcon />} href={`/api/trips/${trip.id}/calendar.ics`} download onClick={close}>
                Download calendar (.ics)
              </MenuAnchor>
              {singleDay ? (
                <MenuAnchor
                  icon={<CalendarIcon />}
                  href={`/api/trips/${trip.id}/calendar.ics?day=${encodeURIComponent(singleDay)}`}
                  download
                  onClick={close}
                >
                  Download this day (.ics)
                </MenuAnchor>
              ) : null}
            </>
          )}
          <MenuItem icon={<PrinterIcon />} onClick={run(() => requestAnimationFrame(() => window.print()))}>
            Print / Save PDF
          </MenuItem>
          {onCopyRecommendations ? (
            <MenuItem icon={<CopyIcon />} data-copy-recommendations onClick={run(onCopyRecommendations)}>
              Copy recommendations
            </MenuItem>
          ) : null}
          {canCreateTrips && onDuplicatePlaces ? (
            <MenuItem icon={<PlusIcon />} disabled={offline} data-reuse-places onClick={run(onDuplicatePlaces)}>
              Reuse places in new trip…
              {offline ? <NeedsConnection /> : null}
            </MenuItem>
          ) : null}
          {trip.cover ? (
            <MenuItem icon={<ImageIcon />} data-cover-open onClick={run(() => setViewingCover(true))}>
              Show cover
            </MenuItem>
          ) : null}
          {trip.atlasLocation ? (
            <MenuLink icon={<GlobeIcon />} href={`/?focus=${trip.id}`}>
              Show on globe
            </MenuLink>
          ) : null}
          {onShowDeleted && deletedCount > 0 ? (
            <MenuItem icon={<TrashIcon />} data-recently-deleted onClick={run(onShowDeleted)}>
              Recently deleted ({deletedCount})
            </MenuItem>
          ) : null}
        </Menu>
        {canEdit ? (
          <Button className={styles.add} data-add-top aria-label="Add to itinerary" onClick={onAdd}>
            <span className={styles.label}>Add</span>
            <span className={styles.icon} aria-hidden="true">
              <PlusIcon />
            </span>
          </Button>
        ) : null}
      </div>
      {trip.cover && viewingCover ? (
        <CoverView title={trip.title} cover={trip.cover} onClose={() => setViewingCover(false)} />
      ) : null}
    </header>
  );
}

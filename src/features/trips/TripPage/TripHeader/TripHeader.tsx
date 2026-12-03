"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import {
  CalendarIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  GlobeIcon,
  PlusIcon,
  PrinterIcon,
  ShareIcon,
  StatusIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuAnchor, MenuItem } from "@/components/ui/Menu/Menu";
import { Tag } from "@/components/ui/Tag/Tag";
import { TripCover } from "@/components/ui/TripCover/TripCover";
import { dashboardUrl } from "@/lib/dashboard-return";
import { TripTitleField } from "@/features/trips/TripTitleField/TripTitleField";
import { cx } from "@/lib/cx";
import { CoverView } from "./CoverView/CoverView";
import { tripHeaderFacts } from "./facts";
import { Stamp } from "./Stamp/Stamp";
import { UpNext } from "./UpNext/UpNext";
import styles from "./TripHeader.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  /** May add events (owners and editors). */
  canEdit: boolean;
  /** May edit the trip and share it (owners). */
  canManage: boolean;
  /** Allowlisted owner account may create new trips from this trip's places (DASH-9). */
  canCreateTrips?: boolean;
  compact?: boolean;
  /** Currently selected day tab ("all" or "YYYY-MM-DD"), used for single-day .ics export (TRIP-12). */
  activeDay?: string;
  /** Itinerary items for the Up next card's event and flight route lines. */
  items?: PlanItemDTO[];
  onOpenEvent?: (item: PlanItemDTO) => void;
  onAdd: () => void;
  onEdit: () => void;
  onShare: () => void;
  onCopyRecommendations?: () => void;
  onDuplicatePlaces?: () => void;
  /** Whether the right-hand AI Planner chat dock is open (CHAT-2). */
  chatOpen?: boolean;
  /** Number of pending AI proposal ops to badge on the AI Planner toggle (CHAT-4). */
  pendingProposalCount?: number;
  /** Whether a background AI planner run is active on this trip (CHAT-9, editors/owners only). */
  aiRunning?: boolean;
  /** Privacy-safe detail string for the active background run tooltip/label. */
  aiRunDetail?: string | null;
  onToggleChat?: () => void;
  /** Opens quick-jump command palette (TRIP-15). */
  onOpenPalette?: () => void;
};

const SparkleIcon = () => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 1.75 9.65 6.35 14.25 8 9.65 9.65 8 14.25 6.35 9.65 1.75 8 6.35 6.35Z" />
  </svg>
);

function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * One-band trip header (trip-page-v1 item 1): All trips, title (owner in-place rename), one facts
 * line and role actions on the left; Up next card and stamp or cover (DASH-8) on the right.
 */
export function TripHeader({
  trip,
  canEdit,
  canManage,
  canCreateTrips = false,
  compact = false,
  activeDay = "all",
  items,
  onOpenEvent,
  onAdd,
  onEdit,
  onShare,
  onCopyRecommendations,
  onDuplicatePlaces,
  chatOpen = false,
  pendingProposalCount = 0,
  aiRunning = false,
  aiRunDetail = null,
  onToggleChat,
  onOpenPalette,
}: Props) {
  const router = useRouter();
  const offline = useSyncExternalStore(subscribeOnline, isOffline, () => false);
  // The cover open at full size, by version: one replaced or removed elsewhere closes it.
  const [viewing, setViewing] = useState<string | null>(null);
  const [failedCoverVersion, setFailedCoverVersion] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const showVisual = !compact;
  const showCover = Boolean(trip.cover && failedCoverVersion !== trip.cover.version);
  const facts = tripHeaderFacts(trip);
  const singleDay = activeDay !== "all" ? activeDay : null;

  return (
    <>
      <header className={styles.head} data-compact={compact || undefined}>
        <div className={styles.lead}>
          <div className={styles.topRow}>
            <Link
              className={cx("mono", styles.back)}
              href="/"
              data-print-hide
              onClick={(e) => {
                // Return to the dashboard as it was (filter, scroll, focus on this trip; TRIP-1).
                const url = dashboardUrl();
                if (url !== "/") {
                  e.preventDefault();
                  router.push(url);
                }
              }}
            >
              ← All trips
            </Link>
            {onOpenPalette ? (
              <button
                type="button"
                className={cx("mono", styles.paletteTrigger)}
                data-print-hide
                data-palette-trigger
                onClick={onOpenPalette}
                aria-label="Open quick-jump palette (Command K)"
              >
                <span>Jump</span>
                <kbd className={styles.paletteKbd}>⌘K</kbd>
              </button>
            ) : null}
          </div>
          <TripTitleField
            tripId={trip.id}
            title={trip.title}
            canEdit={canManage}
            as="h1"
            headingId="trip-title"
            className={styles.title}
            focusable
          />
          <div className={styles.facts}>
            {facts.destination ? <span className={styles.dest}>{facts.destination}</span> : null}
            {facts.schedule.length ? (
              <span className={cx("mono", styles.dates)}>
                {facts.schedule.map((part, i) => (
                  <span key={`${part}-${i}`} className={styles.datePart}>
                    {i > 0 ? (
                      <span className={styles.dateSep} aria-hidden="true">
                        {"·\u00A0"}
                      </span>
                    ) : null}
                    {part}
                  </span>
                ))}
              </span>
            ) : null}
            <span className={styles.badges}>
              <Tag tone={facts.status}>
                <StatusIcon status={facts.status} />
                {facts.statusLabel}
              </Tag>
              <Tag tone="soft">{facts.roleLabel}</Tag>
            </span>
          </div>
        </div>
        <div className={styles.actions} data-print-hide>
          {canEdit ? (
            <Button className={cx(styles.action, styles.addAction)} variant="fill" data-add-top onClick={onAdd}>
              <span className={styles.keyCap} aria-hidden="true">
                <PlusIcon />
              </span>
              <span className={styles.actionLabel}>Add to itinerary</span>
            </Button>
          ) : null}
          {canEdit && onToggleChat ? (
            <Button
              className={cx(styles.action, styles.chatAction)}
              variant="outline"
              data-ai-planner
              data-active={chatOpen || undefined}
              data-ai-running={aiRunning || undefined}
              aria-expanded={chatOpen}
              aria-label={
                aiRunning
                  ? aiRunDetail
                    ? `AI Planner — running in background (${aiRunDetail})`
                    : "AI Planner — running in background"
                  : undefined
              }
              title={aiRunning ? (aiRunDetail ?? "AI Planner running in background") : undefined}
              onClick={onToggleChat}
            >
              <span className={styles.keyCap} aria-hidden="true">
                <SparkleIcon />
              </span>
              <span className={styles.actionLabel}>AI Planner</span>
              {aiRunning ? (
                <span className={styles.runningIndicator} aria-hidden="true">
                  <span className={styles.runningDot} />
                  <span className={styles.runningText}>Running</span>
                </span>
              ) : null}
              {pendingProposalCount > 0 ? (
                <span className={styles.proposalBadge} aria-label={`${pendingProposalCount} proposed`}>
                  {pendingProposalCount}
                </span>
              ) : null}
            </Button>
          ) : null}
          {canManage ? (
            <>
              <Button className={styles.action} data-edit-trip onClick={onEdit}>
                <span className={styles.keyCap} aria-hidden="true">
                  <EditIcon />
                </span>
                <span className={styles.actionLabel}>Trip details</span>
              </Button>
              <Button className={styles.action} data-share-trip onClick={onShare}>
                <span className={styles.keyCap} aria-hidden="true">
                  <ShareIcon />
                </span>
                <span className={styles.actionLabel}>Share</span>
              </Button>
            </>
          ) : null}
          <Menu
            open={exportOpen}
            onOpenChange={setExportOpen}
            className={styles.exportMenu}
            popupClassName={styles.exportPopup}
            trigger={({ ref, ...props }) => (
              <Button ref={ref} className={styles.action} variant="outline" data-export-trip {...props}>
                <span className={styles.keyCap} aria-hidden="true">
                  <DownloadIcon />
                </span>
                <span className={styles.actionLabel}>Export</span>
              </Button>
            )}
          >
            <MenuAnchor
              icon={<CalendarIcon />}
              href={`/api/trips/${trip.id}/calendar.ics`}
              download
              onClick={() => setExportOpen(false)}
            >
              Download calendar (.ics)
            </MenuAnchor>
            {singleDay ? (
              <MenuAnchor
                icon={<CalendarIcon />}
                href={`/api/trips/${trip.id}/calendar.ics?day=${encodeURIComponent(singleDay)}`}
                download
                onClick={() => setExportOpen(false)}
              >
                Download this day (.ics)
              </MenuAnchor>
            ) : null}
            <MenuItem
              icon={<PrinterIcon />}
              onClick={() => {
                setExportOpen(false);
                requestAnimationFrame(() => window.print());
              }}
            >
              Print / Save PDF
            </MenuItem>
            {onCopyRecommendations ? (
              <MenuItem
                icon={<CopyIcon />}
                data-copy-recommendations
                onClick={() => {
                  setExportOpen(false);
                  onCopyRecommendations();
                }}
              >
                Copy recommendations
              </MenuItem>
            ) : null}
            {canCreateTrips && onDuplicatePlaces ? (
              <MenuItem
                icon={<PlusIcon />}
                disabled={offline}
                data-reuse-places
                onClick={() => {
                  setExportOpen(false);
                  onDuplicatePlaces();
                }}
              >
                Reuse places in new trip…
              </MenuItem>
            ) : null}
          </Menu>
          {trip.atlasLocation ? (
            <ButtonLink className={styles.action} variant={canEdit ? "quiet" : "outline"} href={`/?focus=${trip.id}`}>
              <span className={cx(styles.keyCap, styles.globeCap)} aria-hidden="true">
                <GlobeIcon />
              </span>
              <span className={styles.actionLabel}>Show on globe</span>
            </ButtonLink>
          ) : null}
        </div>
        <UpNext className={styles.upNext} trip={trip} items={items} onOpen={onOpenEvent} compact={compact} />
        {showVisual && !showCover ? (
          <Stamp
            className={styles.stamp}
            city={trip.destination.split(",")[0] ?? trip.destination}
            start={trip.startDate}
            days={trip.dayCount}
            status={trip.status}
          />
        ) : null}
        {showVisual && showCover && trip.cover ? (
          <button
            type="button"
            className={styles.cover}
            data-cover-open
            onClick={() => setViewing(trip.cover?.version ?? null)}
            aria-label="Show the trip's cover"
          >
            <TripCover
              cover={trip.cover}
              size="small"
              onError={() => setFailedCoverVersion(trip.cover?.version ?? null)}
            />
          </button>
        ) : null}
      </header>
      {trip.cover && viewing === trip.cover.version ? (
        <CoverView title={trip.title} cover={trip.cover} onClose={() => setViewing(null)} />
      ) : null}
    </>
  );
}

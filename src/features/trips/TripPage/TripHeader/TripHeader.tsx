"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PlanItemDTO, TripDetailDTO, TripSummaryDTO } from "@/shared/dto";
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
  SparkleIcon,
  StatusIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuAnchor, MenuItem } from "@/components/ui/Menu/Menu";
import { Tag } from "@/components/ui/Tag/Tag";
import { TripCover } from "@/components/ui/TripCover/TripCover";
import { cx } from "@/lib/cx";
import { dashboardUrl } from "@/lib/dashboard-return";
import { useOnline } from "@/lib/map-support";
import { TripTitleField } from "@/features/trips/TripTitleField/TripTitleField";
import { CoverView } from "./CoverView/CoverView";
import { tripHeaderFacts } from "./facts";
import { Stamp } from "./Stamp/Stamp";
import { UpNext } from "./UpNext/UpNext";
import styles from "./TripHeader.module.css";

/** One-band trip header: All trips, title, facts line, role actions, Up next card and stamp or cover. */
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
  onTripSaved,
}: {
  trip: TripDetailDTO["trip"];
  canEdit: boolean;
  canManage: boolean;
  canCreateTrips?: boolean;
  compact?: boolean;
  activeDay?: string;
  items?: PlanItemDTO[];
  onOpenEvent?: (item: PlanItemDTO) => void;
  onAdd: () => void;
  onEdit: () => void;
  onShare: () => void;
  onCopyRecommendations?: () => void;
  onDuplicatePlaces?: () => void;
  chatOpen?: boolean;
  pendingProposalCount?: number;
  aiRunning?: boolean;
  aiRunDetail?: string | null;
  onToggleChat?: () => void;
  onOpenPalette?: () => void;
  onTripSaved?: (trip: TripSummaryDTO) => void;
}) {
  const router = useRouter();
  const offline = !useOnline();
  const [viewing, setViewing] = useState<string | null>(null);
  const [failedCoverVersion, setFailedCoverVersion] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const showVisual = !compact;
  const showCover = Boolean(trip.cover && failedCoverVersion !== trip.cover.version);
  const facts = tripHeaderFacts(trip);
  const singleDay = activeDay !== "all" ? activeDay : null;
  const actionLabel = (icon: React.ReactNode, label: string, capClass?: string) => (
    <>
      <span className={cx(styles.keyCap, capClass)} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.actionLabel}>{label}</span>
    </>
  );
  const runExport = (fn: () => void) => () => {
    setExportOpen(false);
    fn();
  };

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
            onSaved={onTripSaved}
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
              {actionLabel(<PlusIcon />, "Add to itinerary")}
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
                aiRunning ? `AI Planner — running in background${aiRunDetail ? ` (${aiRunDetail})` : ""}` : undefined
              }
              title={aiRunning ? (aiRunDetail ?? "AI Planner running in background") : undefined}
              onClick={onToggleChat}
            >
              {actionLabel(<SparkleIcon />, "AI Planner")}
              {aiRunning ? (
                <span className={styles.runningIndicator} aria-hidden="true">
                  <span className="ai-running-dot" />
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
                {actionLabel(<EditIcon />, "Trip details")}
              </Button>
              <Button className={styles.action} data-share-trip onClick={onShare}>
                {actionLabel(<ShareIcon />, "Share")}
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
                {actionLabel(<DownloadIcon />, "Export")}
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
            <MenuItem icon={<PrinterIcon />} onClick={runExport(() => requestAnimationFrame(() => window.print()))}>
              Print / Save PDF
            </MenuItem>
            {onCopyRecommendations ? (
              <MenuItem icon={<CopyIcon />} data-copy-recommendations onClick={runExport(onCopyRecommendations)}>
                Copy recommendations
              </MenuItem>
            ) : null}
            {canCreateTrips && onDuplicatePlaces ? (
              <MenuItem icon={<PlusIcon />} disabled={offline} data-reuse-places onClick={runExport(onDuplicatePlaces)}>
                Reuse places in new trip…
              </MenuItem>
            ) : null}
          </Menu>
          {trip.atlasLocation ? (
            <ButtonLink className={styles.action} variant={canEdit ? "quiet" : "outline"} href={`/?focus=${trip.id}`}>
              {actionLabel(<GlobeIcon />, "Show on globe", styles.globeCap)}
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

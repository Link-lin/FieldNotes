"use client";

import Link from "next/link";
import { useState } from "react";
import type { TripSummaryDTO } from "@/shared/dto";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { DotsIcon, EditIcon, ShareIcon, StatusIcon } from "@/components/ui/Icon/icons";
import { LinkPending } from "@/components/ui/LinkPending/LinkPending";
import { Menu, MenuLink } from "@/components/ui/Menu/Menu";
import { Tag } from "@/components/ui/Tag/Tag";
import { TripCover } from "@/components/ui/TripCover/TripCover";
import { cx } from "@/lib/cx";
import { dateRangeLabel, relativeLabel, STATUS_LABEL } from "@/lib/format";
import { canManage, ROLE_LABEL } from "@/shared/roles";
import styles from "./TripCard.module.css";

/**
 * One trip in the list, with a compact route to its booking work when needed. An owner's card has a three-dot menu that
 * opens the trip page with its Trip details or Share panel (DASH-6, ACCESS-3). A trip's cover sits beside its title and
 * opens the trip too (DASH-8).
 */
export function TripCard({
  trip,
  booking,
  index,
  selected,
  onShowOnGlobe,
}: {
  trip: TripSummaryDTO;
  booking?: { total: number; overdue: number };
  index: number;
  selected: boolean;
  onShowOnGlobe: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <li
      className={styles.card}
      data-trip={trip.id}
      data-status={trip.status}
      data-selected={selected}
      data-menu-open={menuOpen || undefined}
      data-cover={trip.cover ? true : undefined}
      style={{ animationDelay: `${Math.min(index, 6) * 35}ms` }}
    >
      <div className={styles.top}>
        <span className={cx("mono", styles.when)}>
          {dateRangeLabel(trip)} · <b>{relativeLabel(trip)}</b>
        </span>
        <span className={styles.topEnd}>
          <span className={styles.tags}>
            <Tag tone={trip.status}>
              <StatusIcon status={trip.status} />
              {STATUS_LABEL[trip.status]}
            </Tag>
            <Tag tone="soft">{ROLE_LABEL[trip.role]}</Tag>
          </span>
          {canManage(trip.role) ? (
            <Menu
              className={styles.menu}
              popupClassName={styles.popup}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              trigger={(props) => (
                <button
                  className={styles.kebab}
                  type="button"
                  data-card-menu={trip.id}
                  aria-label={`More for ${trip.title}`}
                  {...props}
                >
                  <DotsIcon />
                </button>
              )}
            >
              <MenuLink icon={<EditIcon />} href={`/trips/${trip.id}?trip=details`} data-trip-link={trip.id}>
                Trip details
              </MenuLink>
              <MenuLink icon={<ShareIcon />} href={`/trips/${trip.id}?share=1`} data-trip-link={trip.id}>
                Share
              </MenuLink>
            </Menu>
          ) : null}
        </span>
      </div>
      <h2 className={styles.title}>
        <Link href={`/trips/${trip.id}`} data-trip-link={trip.id}>
          <LinkPending showDot>{trip.title}</LinkPending>
        </Link>
      </h2>
      <p className={styles.dest}>
        {trip.destination}
        {!trip.primaryOwner && trip.ownerName ? <span className="muted"> · shared by {trip.ownerName}</span> : null}
      </p>
      {trip.cover ? (
        // The title is the card's link; this one only gives the picture the same target for a pointer.
        <Link className={styles.cover} href={`/trips/${trip.id}`} tabIndex={-1} aria-hidden data-trip-link={trip.id}>
          <TripCover cover={trip.cover} size="small" />
        </Link>
      ) : null}
      {trip.aiRunning ? (
        <div className={styles.aiRunningRow}>
          <span className="ai-running-pill" role="status" data-ai-running-pill>
            <span className="ai-running-dot" aria-hidden="true" />
            <span>AI planning…</span>
          </span>
        </div>
      ) : null}
      <div className={styles.actions}>
        <ButtonLink variant="link" href={`/trips/${trip.id}`} data-open={trip.id} data-trip-link={trip.id}>
          <LinkPending showDot>Open trip</LinkPending>
        </ButtonLink>
        {booking?.total ? (
          <ButtonLink
            variant="link"
            className={booking.overdue ? styles.urgent : undefined}
            href={`/trips/${trip.id}?view=bookings`}
            data-trip-link={trip.id}
            data-booking-link={trip.id}
          >
            <LinkPending showDot>
              Bookings {booking.total}
              {booking.overdue ? ` · ${booking.overdue} overdue` : ""}
            </LinkPending>
          </ButtonLink>
        ) : null}
        {trip.atlasLocation ? (
          <Button variant="link" onClick={onShowOnGlobe}>
            Show on globe
          </Button>
        ) : canManage(trip.role) ? (
          <ButtonLink variant="link" href={`/trips/${trip.id}?trip=globe`} data-trip-link={trip.id}>
            Set globe location
          </ButtonLink>
        ) : (
          <span className="muted">Not on the globe</span>
        )}
      </div>
    </li>
  );
}

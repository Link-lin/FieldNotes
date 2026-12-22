"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TripSummaryDTO } from "@/shared/dto";
import { EditIcon, ShareIcon } from "@/components/ui/Icon/icons";
import { LinkPending } from "@/components/ui/LinkPending/LinkPending";
import { KebabButton, Menu, MenuItem, MenuLink } from "@/components/ui/Menu/Menu";
import { TripCover } from "@/components/ui/TripCover/TripCover";
import { localToday, useClientValue } from "@/lib/client-value";
import { dayRangeLabel, plural, relativeLabel } from "@/lib/format";
import { canManage, ROLE_LABEL } from "@/shared/roles";
import styles from "./TripCard.module.css";

type Booking = { total: number; overdue: number };

const SKIES = ["night", "dawn", "day", "golden", "dusk"] as const;

/** The sky that stands in for a missing cover: the same one every time for a trip. */
const skyOf = (id: string) => SKIES[[...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % SKIES.length];

/** The one thing most worth knowing about a trip right now. */
function statusOf(trip: TripSummaryDTO, booking: Booking | undefined) {
  if (booking?.overdue) return { text: `${plural(booking.overdue, "booking")} overdue`, urgent: true };
  if (trip.status === "upcoming" && booking?.total) return { text: `${booking.total} to book`, urgent: false };
  const when = relativeLabel(trip);
  return { text: when.charAt(0).toUpperCase() + when.slice(1), urgent: false };
}

/**
 * One trip in the list (DASH-6, DASH-8). The whole card opens it; a menu holds everything else: its place on the
 * globe, its bookings, and for an owner its details and sharing.
 */
export function TripCard({
  trip,
  booking,
  index,
  selected,
  onShowOnGlobe,
}: {
  trip: TripSummaryDTO;
  booking?: Booking;
  index: number;
  selected: boolean;
  onShowOnGlobe: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const router = useRouter();
  // The year is left out when it is this one; the server does not know the reader's.
  const today = useClientValue(localToday, trip.startDate);
  const status = statusOf(trip, booking);
  const manages = canManage(trip.role);
  const href = `/trips/${trip.id}`;
  const go = (to: string) => () => router.push(to);
  const who = [
    trip.role === "owner" ? null : ROLE_LABEL[trip.role],
    !trip.primaryOwner && trip.ownerName ? `Shared by ${trip.ownerName}` : null,
  ].filter(Boolean);
  const hasMenu = Boolean(trip.atlasLocation || booking?.total || manages);

  return (
    <li
      className={styles.card}
      data-trip={trip.id}
      data-status={trip.status}
      data-selected={selected}
      data-menu-open={menuOpen || undefined}
      style={{ animationDelay: `${Math.min(index, 6) * 35}ms` }}
    >
      <span className={styles.photo} data-sky={trip.cover ? undefined : skyOf(trip.id)} aria-hidden="true">
        {trip.cover ? <TripCover cover={trip.cover} size="small" /> : [...trip.title.trim()][0]?.toUpperCase()}
      </span>
      <div className={styles.text}>
        <h2 className={styles.title}>
          <Link href={href} data-open={trip.id} data-trip-link={trip.id}>
            <LinkPending showDot>{trip.title}</LinkPending>
          </Link>
        </h2>
        <p className={styles.line}>{dayRangeLabel(trip, today)}</p>
        <p className={styles.line} data-urgent={status.urgent || undefined}>
          {status.text}
        </p>
        {who.length ? <p className={styles.line}>{who.join(" · ")}</p> : null}
        {trip.aiRunning ? (
          <span className="ai-running-pill" role="status" data-ai-running-pill>
            <span className="ai-running-dot" aria-hidden="true" />
            <span>AI planning…</span>
          </span>
        ) : null}
      </div>
      {hasMenu ? (
        <Menu
          className={styles.menu}
          popupClassName={styles.popup}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          trigger={(props) => <KebabButton data-card-menu={trip.id} aria-label={`More for ${trip.title}`} {...props} />}
        >
          {trip.atlasLocation ? (
            <MenuItem onClick={onShowOnGlobe}>Show on globe</MenuItem>
          ) : manages ? (
            <MenuItem onClick={go(`${href}?trip=globe`)}>Set globe location</MenuItem>
          ) : null}
          {booking?.total ? (
            <MenuLink href={`${href}?view=bookings`} data-trip-link={trip.id}>
              Bookings ({booking.total})
            </MenuLink>
          ) : null}
          {manages ? (
            <>
              <MenuLink icon={<EditIcon />} href={`${href}?trip=details`} data-trip-link={trip.id}>
                Trip details
              </MenuLink>
              <MenuLink icon={<ShareIcon />} href={`${href}?share=1`} data-trip-link={trip.id}>
                Share
              </MenuLink>
            </>
          ) : null}
        </Menu>
      ) : null}
    </li>
  );
}

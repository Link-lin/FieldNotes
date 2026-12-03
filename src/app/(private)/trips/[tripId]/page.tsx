import { notFound } from "next/navigation";
import { getDb } from "@/server/core/db/client";
import { HttpError } from "@/server/core/http/errors";
import { aiConfig, mapsEmbedKey, vectorMapConfig } from "@/server/core/env";
import { mailConfigured } from "@/server/core/mail";
import { getGmailStatus } from "@/server/modules/gmail/gmail.service";
import { placeLookupConfigured } from "@/server/modules/places/geocode.service";
import { currentActor, pageActor } from "@/server/auth/session";
import { tripDetailForPage } from "@/server/modules/trips/trips.service";
import { TripPage } from "@/features/trips/TripPage/TripPage";
import type { TripView } from "@/features/trips/TripPage/TripViewNav/TripViewNav";
import type { GmailBannerStatus } from "@/shared/dto";

type Props = {
  params: Promise<{ tripId: string }>;
  searchParams: Promise<{ day?: string; view?: string; chat?: string; gmail?: string }>;
};

function parseGmailBanner(raw: string | undefined): GmailBannerStatus | null {
  if (raw === "connected" || raw === "cancelled" || raw === "error") return raw;
  return null;
}

function parseTripView(raw: string | undefined): TripView {
  if (raw === "bookings" || raw === "ideas" || raw === "prep") return raw;
  return "itinerary";
}

export default async function TripRoute({ params, searchParams }: Props) {
  const { tripId } = await params;
  const actor = await pageActor();
  const { day, view, chat, gmail } = await searchParams;
  const data = await tripDetailForPage(actor, tripId).catch((err: unknown) => {
    if (err instanceof HttpError && err.status === 404) notFound();
    throw err;
  });
  const db = getDb();
  const [gmailStatus, sharedRow] = await Promise.all([
    getGmailStatus(db, actor.userId),
    db
      .selectFrom("trip_viewers")
      .select("id")
      .where("trip_id", "=", tripId)
      .where("status", "in", ["accepted", "pending"])
      .where((eb) => eb.or([eb("viewer_user_id", "is", null), eb("viewer_user_id", "!=", actor.userId)]))
      .limit(1)
      .executeTakeFirst(),
  ]);
  const isSharedTrip = Boolean(sharedRow) || (!data.trip.primaryOwner && !data.trip.creatorGone);
  const vectorMap = vectorMapConfig();
  const initialView = parseTripView(view);
  const defaultToday =
    !day &&
    !view &&
    data.trip.status === "ongoing" &&
    data.trip.startDate <= data.trip.today &&
    data.trip.today <= data.trip.endDate
      ? data.trip.today
      : null;

  return (
    <TripPage
      key={tripId}
      data={data}
      initialDay={day ?? defaultToday}
      initialView={initialView}
      mapsKey={mapsEmbedKey()}
      vectorTileUrl={vectorMap.tileUrl}
      vectorGlyphsUrl={vectorMap.glyphsUrl}
      canEmail={mailConfigured()}
      placeLookup={placeLookupConfigured()}
      aiConfigured={aiConfig() !== null}
      initialChatOpen={chat === "1"}
      initialGmailStatus={gmailStatus.status}
      initialGmailBanner={parseGmailBanner(gmail)}
      isSharedTrip={isSharedTrip}
      canCreateTrips={actor.isOwner}
    />
  );
}

export async function generateMetadata({ params }: Props) {
  const actor = await currentActor();
  if (!actor) return { title: "Field Notes" };
  try {
    const data = await tripDetailForPage(actor, (await params).tripId);
    return { title: `${data.trip.title} | Field Notes` };
  } catch {
    return { title: "Trip | Field Notes" };
  }
}

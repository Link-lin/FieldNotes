import { route } from "@/server/core/http/route";
import { exportTripCalendar } from "@/server/modules/trips/trips.service";

type P = { tripId: string };

/** TRIP-12: download an RFC 5545 `.ics` calendar for the trip (or one `?day=YYYY-MM-DD`). */
export const GET = route<P>({}, async ({ db, actor, params, req }) => {
  const day = new URL(req.url).searchParams.get("day");
  const { ics, filename } = await exportTripCalendar(db, actor, params.tripId, day);
  return new Response(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
});

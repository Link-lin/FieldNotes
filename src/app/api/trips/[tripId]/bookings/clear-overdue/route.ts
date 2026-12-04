import { route } from "@/server/core/http/route";
import { clearOverdueBookingDueDates } from "@/server/modules/items/items.service";

/** BOOK-8: atomically clear past-due book-by dates on all overdue booking items for a trip. */
export const POST = route<{ tripId: string }>({}, ({ db, actor, params }) =>
  clearOverdueBookingDueDates(db, actor, params.tripId),
);

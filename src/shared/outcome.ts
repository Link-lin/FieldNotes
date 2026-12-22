import type { PlanItemDTO } from "./dto";

type Marked = Pick<PlanItemDTO, "outcome">;

/** PLAN-11: a skipped event stays listed but stops counting: costs, checks, the route, the calendar and bookings. */
export const isInPlan = (item: Marked) => item.outcome !== "skipped";

/** Neither done nor skipped, so it can still be what is on now or next. */
export const isOpen = (item: Marked) => !item.outcome;

export const needsBooking = (item: Marked & Pick<PlanItemDTO, "bookingStatus">) =>
  item.bookingStatus === "needs_booking" && isInPlan(item);

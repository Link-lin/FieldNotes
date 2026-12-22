import type { PlanItemDTO } from "@/shared/dto";
import { googleSearchUrl } from "@/shared/map-links";

/** The maps app, at this event's place; null when it has none. */
export const directionsTo = (item: PlanItemDTO) =>
  item.mapUrl ?? (item.location ? googleSearchUrl(item.location) : null);

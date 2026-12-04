import "server-only";
import { cache } from "react";
import { sql, type Kysely } from "kysely";
import { getDb } from "@/server/core/db/client";
import type { Tx } from "@/server/core/db/client";
import type { DB, TripRow } from "@/server/core/db/schema";
import { conflict, fieldConflict, HttpError, invalid } from "@/server/core/http/errors";
import type { Later } from "@/server/core/later";
import type { Actor } from "@/server/auth/actor";
import {
  requireOwnerAccount,
  requireTripEditor,
  requireTripOwner,
  requireTripRead,
  type TripAccess,
} from "@/server/auth/access";
import { insertInitialMessages } from "@/server/modules/ai/chat.repository";
import { getAccessiblePendingProposals } from "@/server/modules/ai/chat.service";
import { deleteUserTripDraft } from "@/server/modules/ai/draft.repository";
import { abortLiveDraftRunsForUser } from "@/server/modules/ai/draft-run-manager";
import { abortLiveRunsForTrip, getActiveAiRunForTrip, reconcileOrphanedAiRuns } from "@/server/modules/ai/run-manager";
import { checklistItemDto } from "@/server/modules/checklist/checklist.mapper";
import { listChecklistItems } from "@/server/modules/checklist/checklist.repository";
import { ideaDto } from "@/server/modules/ideas/ideas.mapper";
import { insertIdeas, listIdeas } from "@/server/modules/ideas/ideas.repository";
import { MAX_TRIP_IDEAS } from "@/server/modules/ideas/ideas.service";
import { compareItems, itemDto } from "@/server/modules/items/items.mapper";
import { insertItem, insertUndatedCleanItems, liveItems } from "@/server/modules/items/items.repository";
import { scheduleErrors, toValues, type Values } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { matchDestination } from "@/server/modules/places/catalog";
import { proposedItemToItemInput } from "@/shared/ai-chat";
import { isCurrencyCode } from "@/shared/currencies";
import type {
  ConvertedBudgetComparisonDTO,
  FieldError,
  IdeaType,
  TripDayNoteDTO,
  TripDetailDTO,
  TripExchangeRateDTO,
  TripSummaryDTO,
} from "@/shared/dto";
import { buildTripIcs, icsFilename } from "@/shared/ics";
import { coordinatesFromMapUrl, firstMapUrl, firstPinnableMapUrl, parseMapUrl } from "@/shared/map-links";
import { trimAmount } from "@/shared/money";
import { isPrivateGmailLink, normalizePlaceTitle, sanitizePublicLinks } from "@/shared/recommendations";
import { tripRevision } from "@/shared/revision";
import { mergeFields, tripFieldsOf, type TripFields } from "@/shared/fields";
import {
  itemInputSchema,
  toFieldErrors,
  tripFieldsSchema,
  type DayNoteInput,
  type DuplicatePlacesInput,
  type ExchangeRatesPutInput,
  type ExchangeRatesRefreshInput,
  type TripFieldsPatch,
  type TripInput,
  type TripPatch,
} from "@/shared/schemas";
import { dateInZone, isDate } from "@/shared/time";
import { recentCurrencies } from "./budget.repository";
import { deleteDayNoteRow, listDayNotes, upsertDayNoteRow } from "./day-notes.repository";
import { listActiveTripMembers, listLiveExpenses } from "./expenses.repository";
import { expenseDto } from "./expenses.service";
import {
  deleteExchangeRate,
  listExchangeRates,
  pruneStaleExchangeRatesForBudget,
  upsertExchangeRates,
} from "./exchange-rates.repository";
import { fetchReferenceRates } from "./fx.service";
import { applyTimeZoneChange } from "./time-zone.service";
import { countUsage } from "@/server/modules/usage/usage.service";
import {
  budgetComparisonOf,
  convertedBudgetComparisonOf,
  dayNotesDto,
  exchangeRateDto,
  paidTotalsOf,
  plannedTotalsOf,
  tripSummary,
} from "./trips.mapper";
import { bumpTripVersion, deleteTripRow, insertTrip, updateTripRow } from "./trips.repository";

/** A trip page: the trip, its live items in timeline order, day notes, checklist, ideas, money totals, and pending proposals. */
export async function getTripDetail(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  now = new Date(),
): Promise<TripDetailDTO> {
  let access = await requireTripRead(db, actor, tripId);
  const canEdit = access.role === "owner" || access.role === "editor";
  if (canEdit && (await reconcileOrphanedAiRuns(db, access.trip.id))) {
    access = await requireTripRead(db, actor, tripId);
  }
  const { trip, role } = access;
  const editorRole: "owner" | "editor" = role === "owner" ? "owner" : "editor";
  const today = dateInZone(trip.time_zone, now.getTime());
  const [
    itemRows,
    dayNoteRows,
    checklistRows,
    ideaRows,
    exchangeRateRows,
    expenseRows,
    members,
    recentCur,
    pendingProposals,
    activeAiRun,
  ] = await Promise.all([
    liveItems(db, trip.id),
    listDayNotes(db, trip.id),
    listChecklistItems(db, trip.id),
    listIdeas(db, trip.id, actor.userId),
    listExchangeRates(db, trip.id),
    listLiveExpenses(db, trip.id),
    listActiveTripMembers(db, trip.id),
    role === "owner" ? recentCurrencies(db, actor.userId) : Promise.resolve([]),
    canEdit ? getAccessiblePendingProposals(db, trip.id, actor.userId) : Promise.resolve([]),
    canEdit ? getActiveAiRunForTrip(db, trip.id, actor.userId, editorRole) : Promise.resolve(null),
  ]);
  const items = itemRows.map((r) => itemDto(r, trip.time_zone, today)).sort(compareItems);
  const expenses = expenseRows.map(expenseDto);
  const budget =
    trip.budget_amount !== null && trip.budget_currency
      ? { amount: trimAmount(trip.budget_amount), currency: trip.budget_currency }
      : null;
  const planned = plannedTotalsOf(items);
  const paid = paidTotalsOf(items, expenses);
  const exchangeRates = exchangeRateRows.map(exchangeRateDto);
  return {
    trip: {
      ...tripSummary(trip, access, now),
      version: trip.version,
      budget,
      today,
    },
    items,
    dayNotes: dayNotesDto(dayNoteRows),
    checklist: checklistRows.map(checklistItemDto),
    ideas: ideaRows.map(ideaDto),
    plannedTotals: planned,
    paidTotals: paid,
    budgetComparison: budgetComparisonOf(budget, planned),
    exchangeRates,
    convertedBudgetComparison: convertedBudgetComparisonOf(budget, planned, paid, exchangeRates),
    recentCurrencies: recentCur,
    pendingProposals,
    activeAiRun,
    members,
    expenses,
    currentUserId: actor.userId,
  };
}

/**
 * Live updates (TRIP-11): the revision of the trip page, which the open page asks for every few seconds. Any role that can
 * read the trip; anyone else gets the same 404 as for the trip itself.
 */
export async function getTripRevision(db: Kysely<DB>, actor: Actor, tripId: string): Promise<{ revision: string }> {
  const { trip, role } = await requireTripRead(db, actor, tripId);
  return { revision: tripRevision({ version: trip.version, role }) };
}

/**
 * The trip page's data, read once per server render: the page and its metadata share it.
 * Pass the Actor from currentActor/pageActor, which is one object per render.
 */
export const tripDetailForPage = cache((actor: Actor, tripId: string) => getTripDetail(getDb(), actor, tripId));

/**
 * DASH-3, CHAT-1: only allowlisted owners create trips; the destination is matched to the place catalog.
 * Optional `initialItems` (inserted as AI drafts) and `initialMessages` (saved to `trip_chat_messages`)
 * commit in the same transaction as the trip, followed by server-side `autoPin` via `later`.
 */
export async function createTrip(
  db: Kysely<DB>,
  actor: Actor,
  input: TripInput,
  now = new Date(),
  later?: Later,
): Promise<TripSummaryDTO> {
  requireOwnerAccount(actor);

  const initialItems = input.initialItems ?? [];
  const initialMessages = input.initialMessages ?? [];

  if (initialItems.length > ITEM_CAP) {
    throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
  }

  const validatedValues: Values[] = [];
  if (initialItems.length > 0) {
    const errors: FieldError[] = [];
    for (let i = 0; i < initialItems.length; i++) {
      const prefix = `initialItems[${i}]`;
      const itemInput = proposedItemToItemInput(initialItems[i]!);
      const parsed = itemInputSchema.safeParse(itemInput);
      if (!parsed.success) {
        errors.push(
          ...toFieldErrors(parsed.error).map((e) => ({ ...e, path: e.path ? `${prefix}.${e.path}` : prefix })),
        );
        continue;
      }
      const schedErrs = scheduleErrors(parsed.data, input.timeZone);
      if (schedErrs.length) {
        errors.push(...schedErrs.map((e) => ({ ...e, path: e.path ? `${prefix}.${e.path}` : prefix })));
        continue;
      }
      const values = toValues(parsed.data, null);
      if ("path" in values) {
        errors.push({ ...values, path: values.path ? `${prefix}.${values.path}` : prefix });
        continue;
      }
      if (parsed.data.plannedPrice) values.price_source = "ai";
      validatedValues.push(values);
    }
    if (errors.length > 0) throw invalid(errors);
  }

  const point = matchDestination(input.destination);
  const autoPinCandidates: string[] = [];

  const row = await db.transaction().execute(async (tx) => {
    const trip = await insertTrip(tx, actor.userId, {
      title: input.title,
      destination: input.destination,
      start_date: input.startDate,
      end_date: input.endDate,
      time_zone: input.timeZone,
      budget_amount: input.budget?.amount ?? null,
      budget_currency: input.budget?.currency ?? null,
      atlas_latitude: point ? String(point.latitude) : null,
      atlas_longitude: point ? String(point.longitude) : null,
      atlas_source: point ? "catalog" : null,
    });

    if (validatedValues.length > 0) {
      const today = dateInZone(trip.time_zone, now.getTime());
      for (const values of validatedValues) {
        const itemRow = await insertItem(tx, trip.id, "ai", values);
        if (wantsAutoPin(itemDto(itemRow, trip.time_zone, today))) {
          autoPinCandidates.push(itemRow.id);
        }
      }
    }

    if (initialMessages.length > 0) {
      await insertInitialMessages(tx, trip.id, actor.userId, initialMessages, now);
    }

    if (input.clearSavedDraft === true) {
      await tx
        .updateTable("draft_ai_runs")
        .set({ status: "cancelled", updated_at: sql`now()`, finished_at: sql`now()` })
        .where("user_id", "=", actor.userId)
        .where("status", "=", "running")
        .execute();
      await deleteUserTripDraft(tx, actor.userId);
    }

    return trip;
  });

  if (input.clearSavedDraft === true) {
    abortLiveDraftRunsForUser(actor.userId, true);
  }

  if (validatedValues.length > 0) {
    await countUsage(db, [{ name: "ai_trip_created" }, { name: "ai_item_created", count: validatedValues.length }]);
  } else {
    await countUsage(db, [{ name: "manual_trip_created" }]);
  }

  if (later && autoPinCandidates.length > 0) {
    later(async () => void (await autoPin(db, row.id, autoPinCandidates)));
  }

  return tripSummary(row, { role: "owner", primaryOwner: true }, now);
}

/** DASH-6: edit a trip; a time-zone change needs confirmation, a destination change re-matches the globe point. */
export async function updateTrip(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  patch: TripPatch,
  now = new Date(),
): Promise<TripSummaryDTO> {
  return db.transaction().execute(async (tx) => {
    const access = await requireTripOwner(tx, actor, tripId, true);
    if (access.trip.version !== patch.expectedVersion) throw conflict();
    return writeTrip(
      tx,
      access,
      { ...patch, atlasLocation: patch.atlasLocation ?? null },
      patch.atlasLocation !== undefined,
      patch,
      now,
    );
  });
}

/**
 * DASH-6, ATLAS-4: change some of a trip's fields from the trip page. Each changed field must still hold the value it had
 * when the edit began, so a change elsewhere to another field (or to the trip's events, which also moves its version) is
 * no clash. The merged trip passes the same checks as a full edit, and a time-zone change still needs its impact confirmed.
 */
export async function updateTripFields(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  body: TripFieldsPatch,
  now = new Date(),
): Promise<TripSummaryDTO> {
  return db.transaction().execute(async (tx) => {
    const access = await requireTripOwner(tx, actor, tripId, true);
    const { merged, conflicts } = mergeFields(tripFieldsOfRow(access.trip), body.changes, body.base);
    if (conflicts.length) throw fieldConflict(conflicts);
    const parsed = tripFieldsSchema.safeParse(merged);
    if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
    return writeTrip(tx, access, parsed.data, "atlasLocation" in body.changes, body, now);
  });
}

/** A trip's editable fields as stored, in the shape the trip page edits (`tripFieldsOf`). */
function tripFieldsOfRow(trip: TripRow): TripFields {
  return tripFieldsOf({
    title: trip.title,
    destination: trip.destination,
    startDate: trip.start_date,
    endDate: trip.end_date,
    timeZone: trip.time_zone,
    budget:
      trip.budget_amount !== null && trip.budget_currency
        ? { amount: trimAmount(trip.budget_amount), currency: trip.budget_currency }
        : null,
    atlasLocation:
      trip.atlas_latitude !== null && trip.atlas_longitude !== null && trip.atlas_source
        ? { latitude: Number(trip.atlas_latitude), longitude: Number(trip.atlas_longitude) }
        : null,
  });
}

/** The checks and write a trip edit shares, full or field-level. `pointSet` says the globe point was edited explicitly. */
async function writeTrip(
  tx: Tx,
  access: TripAccess,
  next: TripFields,
  pointSet: boolean,
  zone: { confirmTimeZoneImpact?: boolean; timeDisambiguationByItem?: Record<string, "earlier" | "later"> },
  now: Date,
): Promise<TripSummaryDTO> {
  const { trip } = access;
  if (next.timeZone !== trip.time_zone)
    await applyTimeZoneChange(tx, trip, next.timeZone, zone.confirmTimeZoneImpact, zone.timeDisambiguationByItem ?? {});

  // Globe point (ATLAS-4, ATLAS-5): an explicit edit wins; otherwise a new destination re-matches a catalog point.
  let lat = trip.atlas_latitude;
  let lon = trip.atlas_longitude;
  let src = trip.atlas_source;
  if (pointSet) {
    if (next.atlasLocation === null) [lat, lon, src] = [null, null, null];
    else [lat, lon, src] = [next.atlasLocation.latitude.toFixed(5), next.atlasLocation.longitude.toFixed(5), "owner"];
  } else if (next.destination !== trip.destination && src !== "owner") {
    const p = matchDestination(next.destination);
    [lat, lon, src] = p ? [String(p.latitude), String(p.longitude), "catalog"] : [null, null, null];
  }

  const nextBudgetCurrency = next.budget?.currency ?? null;
  const row = await updateTripRow(tx, trip.id, trip.version, {
    title: next.title,
    destination: next.destination,
    start_date: next.startDate,
    end_date: next.endDate,
    time_zone: next.timeZone,
    budget_amount: next.budget?.amount ?? null,
    budget_currency: nextBudgetCurrency,
    atlas_latitude: lat,
    atlas_longitude: lon,
    atlas_source: src,
  });
  if (!row) throw conflict();
  if (nextBudgetCurrency !== trip.budget_currency) {
    await pruneStaleExchangeRatesForBudget(tx, trip.id, nextBudgetCurrency);
  }
  return tripSummary({ ...row, owner_name: trip.owner_name }, access, now);
}

/** TRIP-5: permanent deletion with its items and shares. */
export async function deleteTrip(db: Kysely<DB>, actor: Actor, tripId: string, expectedVersion: number): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    if (trip.version !== expectedVersion) throw conflict();
    await deleteTripRow(tx, trip.id);
  });
  abortLiveRunsForTrip(tripId, true);
}

/**
 * PLAN-7: set or clear a day's optional headline and reminder note.
 * Accepts dates within the trip's [start_date, end_date] or dates that currently hold a live item.
 * Runs under the trip lock and bumps `trips.version` so live updates (TRIP-11) propagate.
 */
export async function upsertDayNote(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  localDate: string,
  input: DayNoteInput,
): Promise<TripDayNoteDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    if (!isDate(localDate)) {
      throw invalid([{ path: "date", code: "invalid", message: "Use a real date (YYYY-MM-DD)." }]);
    }
    const inTripRange = localDate >= trip.start_date && localDate <= trip.end_date;
    if (!inTripRange) {
      const today = dateInZone(trip.time_zone, Date.now());
      const rows = await liveItems(tx, trip.id);
      const hasItemOnDate = rows.some((row) => itemDto(row, trip.time_zone, today).timelineDate === localDate);
      if (!hasItemOnDate) {
        throw invalid([{ path: "date", code: "out_of_range", message: "Choose a date on this trip." }]);
      }
    }
    const title = input.title?.trim() || null;
    const note = input.note?.trim() || null;
    if (title === null && note === null) {
      await deleteDayNoteRow(tx, trip.id, localDate);
    } else {
      await upsertDayNoteRow(tx, trip.id, localDate, title, note);
    }
    await bumpTripVersion(tx, trip.id);
    return { title, note };
  });
}

/**
 * TRIP-12: export a trip (or one selected day) as an RFC 5545 `.ics` calendar file.
 * Any authorized role (owner, editor, or viewer) may export; strangers get 404.
 */
export async function exportTripCalendar(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  day: string | null = null,
  now = new Date(),
): Promise<{ ics: string; filename: string }> {
  const access = await requireTripRead(db, actor, tripId);
  const { trip } = access;
  const trimmedDay = day?.trim() || null;
  if (trimmedDay !== null && !isDate(trimmedDay)) {
    throw invalid([{ path: "day", code: "invalid", message: "Use a real date (YYYY-MM-DD)." }]);
  }
  const today = dateInZone(trip.time_zone, now.getTime());
  const [itemRows, dayNoteRows] = await Promise.all([liveItems(db, trip.id), listDayNotes(db, trip.id)]);
  const items = itemRows.map((r) => itemDto(r, trip.time_zone, today)).sort(compareItems);
  const summary = tripSummary(trip, access, now);
  const ics = buildTripIcs(summary, items, dayNotesDto(dayNoteRows), { day: trimmedDay, now });
  return { ics, filename: icsFilename(trip.title, trimmedDay) };
}

type CleanPlaceCandidate = {
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: Array<{ label: string; url: string }>;
  mapUrl: string | null;
  latitude: string | null;
  longitude: string | null;
  pinSource: "lookup" | null;
};

/**
 * DASH-9: create a clean new trip pre-populated with sanitized non-flight places from a trip
 * the allowlisted owner can read (own or shared). Strips dates, flights, prices, paid spend,
 * booking states/due dates, confirmation refs, Gmail links, covers, shares, day notes, and chat.
 */
export async function duplicateTripPlaces(
  db: Kysely<DB>,
  actor: Actor,
  sourceTripId: string,
  input: DuplicatePlacesInput,
  now = new Date(),
): Promise<{ trip: TripSummaryDTO; copiedCount: number; destinationMode: "ideas" | "itinerary" }> {
  requireOwnerAccount(actor);

  const result = await db.transaction().execute(async (tx) => {
    const access = await requireTripRead(tx, actor, sourceTripId);
    const today = dateInZone(access.trip.time_zone, now.getTime());

    const [itemRows, ideaRows] = await Promise.all([
      liveItems(tx, access.trip.id),
      input.includeIdeas ? listIdeas(tx, access.trip.id, actor.userId) : Promise.resolve([]),
    ]);

    const sortedItems = itemRows
      .map((row) => ({ row, dto: itemDto(row, access.trip.time_zone, today) }))
      .sort((a, b) => compareItems(a.dto, b.dto));

    const candidates: CleanPlaceCandidate[] = [];
    const seen = new Set<string>();

    for (const { row } of sortedItems) {
      if (row.type === "flight") continue;
      const title = row.title.trim();
      const norm = normalizePlaceTitle(title);
      if (!title || !norm) continue;
      const key = `${row.type}\u0000${norm}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const safeMapUrl = row.map_url && !isPrivateGmailLink(row.map_url) ? parseMapUrl(row.map_url) : null;
      const hasCoords = safeMapUrl !== null && row.latitude !== null && row.longitude !== null;

      candidates.push({
        type: row.type,
        title,
        location: row.location,
        notes: input.includeNotes ? row.notes?.trim() || null : null,
        links: row.links ?? [],
        mapUrl: safeMapUrl,
        latitude: hasCoords ? row.latitude : null,
        longitude: hasCoords ? row.longitude : null,
        pinSource: hasCoords ? row.pin_source : null,
      });
    }

    for (const idea of ideaRows) {
      const title = idea.title.trim();
      const norm = normalizePlaceTitle(title);
      if (!title || !norm) continue;
      const key = `${idea.type}\u0000${norm}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const publicIdeaLinks = sanitizePublicLinks(idea.links ?? [], null, { includeMapUrlAsLink: false });
      const ideaMapUrl = firstPinnableMapUrl(publicIdeaLinks) ?? firstMapUrl(publicIdeaLinks);
      const coords = ideaMapUrl ? coordinatesFromMapUrl(ideaMapUrl) : null;

      candidates.push({
        type: idea.type,
        title,
        location: idea.location,
        notes: input.includeNotes ? idea.notes?.trim() || null : null,
        links: publicIdeaLinks,
        mapUrl: ideaMapUrl,
        latitude: coords ? String(coords[0]) : null,
        longitude: coords ? String(coords[1]) : null,
        pinSource: null,
      });
    }

    const point = matchDestination(input.destination);
    const newTrip = await insertTrip(tx, actor.userId, {
      title: input.title,
      destination: input.destination,
      start_date: input.startDate,
      end_date: input.endDate,
      time_zone: input.timeZone,
      budget_amount: null,
      budget_currency: null,
      atlas_latitude: point ? String(point.latitude) : null,
      atlas_longitude: point ? String(point.longitude) : null,
      atlas_source: point ? "catalog" : null,
    });

    let copiedCount = 0;
    if (input.destinationMode === "ideas") {
      const selected = candidates.slice(0, MAX_TRIP_IDEAS);
      if (selected.length > 0) {
        await insertIdeas(
          tx,
          newTrip.id,
          selected.map((place) => ({
            type: place.type,
            title: place.title,
            location: place.location,
            notes: place.notes,
            links: sanitizePublicLinks(place.links, place.mapUrl, { includeMapUrlAsLink: true }),
            estimated_amount: null,
            estimated_currency: null,
            source: "manual" as const,
          })),
        );
      }
      copiedCount = selected.length;
    } else {
      const selected = candidates.slice(0, ITEM_CAP);
      if (selected.length > 0) {
        await insertUndatedCleanItems(
          tx,
          newTrip.id,
          selected.map((place) => ({
            type: place.type,
            title: place.title,
            location: place.location,
            notes: place.notes,
            links: sanitizePublicLinks(place.links, null, { includeMapUrlAsLink: false }),
            map_url: place.mapUrl,
            latitude: place.latitude,
            longitude: place.longitude,
            pin_source: place.pinSource,
          })),
        );
      }
      copiedCount = selected.length;
    }

    return {
      trip: tripSummary(newTrip, { role: "owner", primaryOwner: true }, now),
      copiedCount,
      destinationMode: input.destinationMode,
    };
  });

  await countUsage(db, [
    { name: "manual_trip_created" },
    ...(result.destinationMode === "itinerary" && result.copiedCount > 0
      ? [{ name: "manual_item_created" as const, count: result.copiedCount }]
      : []),
  ]);

  return result;
}

export type ExchangeRatesResult = {
  exchangeRates: TripExchangeRateDTO[];
  convertedBudgetComparison: ConvertedBudgetComparisonDTO | null;
};

export type ExchangeRatesRefreshResult = ExchangeRatesResult & {
  updatedCurrencies: string[];
  unavailableCurrencies: string[];
};

async function exchangeRatesSnapshot(tx: Tx, trip: TripRow, now: Date): Promise<ExchangeRatesResult> {
  const today = dateInZone(trip.time_zone, now.getTime());
  const [rateRows, itemRows, expenseRows] = await Promise.all([
    listExchangeRates(tx, trip.id),
    liveItems(tx, trip.id),
    listLiveExpenses(tx, trip.id),
  ]);
  const items = itemRows.map((r) => itemDto(r, trip.time_zone, today));
  const expenses = expenseRows.map(expenseDto);
  const budget =
    trip.budget_amount !== null && trip.budget_currency
      ? { amount: trimAmount(trip.budget_amount), currency: trip.budget_currency }
      : null;
  const exchangeRates = rateRows.map(exchangeRateDto);
  return {
    exchangeRates,
    convertedBudgetComparison: convertedBudgetComparisonOf(
      budget,
      plannedTotalsOf(items),
      paidTotalsOf(items, expenses),
      exchangeRates,
    ),
  };
}

/** BUDGET-10: owner-only upsert of manual display-only exchange rates (`1 fromCurrency = rate toCurrency`). */
export async function setTripExchangeRates(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  body: ExchangeRatesPutInput,
  now = new Date(),
): Promise<ExchangeRatesResult> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    if (!trip.budget_currency || trip.budget_amount === null) {
      throw invalid([{ path: "rates", code: "invalid", message: "Set a trip budget before adding exchange rates." }]);
    }
    const errors: FieldError[] = [];
    for (let i = 0; i < body.rates.length; i++) {
      if (body.rates[i]!.toCurrency !== trip.budget_currency) {
        errors.push({
          path: `rates[${i}].toCurrency`,
          code: "invalid",
          message: `Exchange rates must convert to the trip budget currency (${trip.budget_currency}).`,
        });
      }
    }
    if (errors.length > 0) throw invalid(errors);

    await upsertExchangeRates(
      tx,
      trip.id,
      body.rates.map((r) => ({
        fromCurrency: r.fromCurrency,
        toCurrency: r.toCurrency,
        rate: trimAmount(r.rate),
        source: "manual",
        fetchedAt: null,
      })),
      now,
    );
    await bumpTripVersion(tx, trip.id);
    return exchangeRatesSnapshot(tx, trip, now);
  });
}

/** BUDGET-10: owner-only removal of a saved display-only exchange rate for `fromCurrency`. */
export async function deleteTripExchangeRate(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  fromCurrency: string,
  now = new Date(),
): Promise<ExchangeRatesResult> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    if (!isCurrencyCode(fromCurrency)) {
      throw invalid([{ path: "fromCurrency", code: "invalid", message: "Choose a real currency code, like USD." }]);
    }
    const deleted = await deleteExchangeRate(tx, trip.id, fromCurrency);
    if (deleted > 0) {
      await bumpTripVersion(tx, trip.id);
    }
    return exchangeRatesSnapshot(tx, trip, now);
  });
}

/**
 * BUDGET-10: owner-only privacy-safe fetch and upsert of reference exchange rates into `trip.budget_currency`.
 * Fetches external rates outside any database lock, then persists under row lock.
 */
export async function refreshTripExchangeRates(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  body: ExchangeRatesRefreshInput = {},
  now = new Date(),
): Promise<ExchangeRatesRefreshResult> {
  const { trip } = await requireTripOwner(db, actor, tripId);
  if (!trip.budget_currency || trip.budget_amount === null) {
    throw invalid([
      { path: "budget", code: "no_budget", message: "Set a trip budget before fetching reference exchange rates." },
    ]);
  }
  const targetCurrency = trip.budget_currency;
  const overwriteManual = body.overwriteManual ?? true;

  const candidateSet = new Set<string>();
  if (body.currencies !== undefined) {
    for (const c of body.currencies) {
      if (isCurrencyCode(c) && c !== targetCurrency) candidateSet.add(c);
    }
  } else {
    const [itemRows, expenseRows] = await Promise.all([liveItems(db, trip.id), listLiveExpenses(db, trip.id)]);
    for (const item of itemRows) {
      if (item.planned_currency && item.planned_currency !== targetCurrency && isCurrencyCode(item.planned_currency)) {
        candidateSet.add(item.planned_currency);
      }
      if (item.paid_currency && item.paid_currency !== targetCurrency && isCurrencyCode(item.paid_currency)) {
        candidateSet.add(item.paid_currency);
      }
    }
    for (const exp of expenseRows) {
      if (exp.currency !== targetCurrency && isCurrencyCode(exp.currency)) {
        candidateSet.add(exp.currency);
      }
    }
  }

  let toFetch = [...candidateSet].sort();
  if (!overwriteManual && toFetch.length > 0) {
    const existing = await listExchangeRates(db, trip.id);
    const manualSet = new Set(
      existing.filter((r) => r.to_currency === targetCurrency && r.source === "manual").map((r) => r.from_currency),
    );
    toFetch = toFetch.filter((c) => !manualSet.has(c));
  }

  const fetched = toFetch.length > 0 ? await fetchReferenceRates(toFetch, targetCurrency) : new Map<string, string>();

  return db.transaction().execute(async (tx) => {
    const { trip: lockedTrip } = await requireTripOwner(tx, actor, tripId, true);
    if (!lockedTrip.budget_currency || lockedTrip.budget_amount === null) {
      throw invalid([
        { path: "budget", code: "no_budget", message: "Set a trip budget before fetching reference exchange rates." },
      ]);
    }
    const lockedTarget = lockedTrip.budget_currency;
    if (lockedTarget !== targetCurrency) {
      const snapshot = await exchangeRatesSnapshot(tx, lockedTrip, now);
      return { ...snapshot, updatedCurrencies: [], unavailableCurrencies: toFetch };
    }

    let finalFetch = toFetch;
    if (!overwriteManual && finalFetch.length > 0) {
      const existing = await listExchangeRates(tx, lockedTrip.id);
      const manualSet = new Set(
        existing.filter((r) => r.to_currency === lockedTarget && r.source === "manual").map((r) => r.from_currency),
      );
      finalFetch = finalFetch.filter((c) => !manualSet.has(c));
    }

    const entries = finalFetch.flatMap((fromCurrency) => {
      const rate = fetched.get(fromCurrency);
      return rate
        ? [{ fromCurrency, toCurrency: lockedTarget, rate, source: "reference" as const, fetchedAt: now }]
        : [];
    });

    if (entries.length > 0) {
      await upsertExchangeRates(tx, lockedTrip.id, entries, now);
      await bumpTripVersion(tx, lockedTrip.id);
    }

    const snapshot = await exchangeRatesSnapshot(tx, lockedTrip, now);
    return {
      ...snapshot,
      updatedCurrencies: entries.map((e) => e.fromCurrency).sort(),
      unavailableCurrencies: finalFetch.filter((c) => !fetched.has(c)).sort(),
    };
  });
}

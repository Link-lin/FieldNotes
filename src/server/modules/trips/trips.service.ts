import "server-only";
import { cache } from "react";
import type { Kysely } from "kysely";
import { requireOwnerAccount, requireTripEditor, requireTripOwner, requireTripRead } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import { getDb, type Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, TripExchangeRateRow, TripExpenseRow, TripRow } from "@/server/core/db/schema";
import { conflict, fieldConflict, HttpError, invalid } from "@/server/core/http/errors";
import type { Later } from "@/server/core/later";
import { insertInitialMessages } from "@/server/modules/ai/chat.repository";
import { getAccessiblePendingProposals } from "@/server/modules/ai/chat.service";
import { abortLiveDraftRunsForUser, clearDraftTx } from "@/server/modules/ai/draft-run-manager";
import { abortLiveRunsForTrip, getActiveAiRunForTrip, reconcileOrphanedAiRuns } from "@/server/modules/ai/run-manager";
import { checklistItemDto } from "@/server/modules/checklist/checklist.mapper";
import { listChecklistItems } from "@/server/modules/checklist/checklist.repository";
import { ideaDto } from "@/server/modules/ideas/ideas.mapper";
import { insertIdeas, listIdeas } from "@/server/modules/ideas/ideas.repository";
import { MAX_TRIP_IDEAS } from "@/server/modules/ideas/ideas.service";
import { compareItems, itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { validateItemValues, type Values } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { lookUpPlaces, wantsLookup } from "@/server/modules/places/lookups.service";
import { matchDestination } from "@/server/modules/places/catalog";
import { listingsFor } from "@/server/modules/places/hours.service";
import { countUsage } from "@/server/modules/usage/usage.service";
import { proposedItemToItemInput, type AiProposedItem } from "@/shared/ai-chat";
import { isCurrencyCode } from "@/shared/currencies";
import type * as dto from "@/shared/dto";
import { mergeFields, tripFieldsOf, type TripFields } from "@/shared/fields";
import { buildTripIcs, icsFilename } from "@/shared/ics";
import { coordinatesFromMapUrl, firstMapUrl, firstPinnableMapUrl, parseMapUrl } from "@/shared/map-links";
import { trimAmount } from "@/shared/money";
import { isPrivateGmailLink, normalizePlaceTitle, sanitizePublicLinks } from "@/shared/recommendations";
import { tripRevision } from "@/shared/revision";
import * as schemas from "@/shared/schemas";
import { dateInZone, isDate } from "@/shared/time";
import { recentCurrencies } from "./budget.repository";
import { deleteDayNoteRow, listDayNotes, upsertDayNoteRow } from "./day-notes.repository";
import * as rateRepo from "./exchange-rates.repository";
import { listActiveTripMembers, listLiveExpenses } from "./expenses.repository";
import { expenseDto } from "./expenses.service";
import { fetchReferenceRates } from "./fx.service";
import { applyTimeZoneChange } from "./time-zone.service";
import * as mapper from "./trips.mapper";
import * as tripRepo from "./trips.repository";

type Db = Kysely<DB>;
const invalidOne = (path: string, code: string, message: string) => invalid([{ path, code, message }]);
const tripBudgetOf = (t: Pick<TripRow, "budget_amount" | "budget_currency">): dto.MoneyDTO | null =>
  t.budget_amount !== null && t.budget_currency
    ? { amount: trimAmount(t.budget_amount), currency: t.budget_currency }
    : null;

type AtlasPt = { lat: string | null; lon: string | null; src: "catalog" | "owner" | null };
type TripBaseFields = Pick<schemas.TripInput, "title" | "destination" | "startDate" | "endDate" | "timeZone"> & {
  budget?: dto.MoneyDTO | null;
};

const catalogAtlasCoords = (dest: string): AtlasPt => {
  const pt = matchDestination(dest);
  return pt
    ? { lat: String(pt.latitude), lon: String(pt.longitude), src: "catalog" }
    : { lat: null, lon: null, src: null };
};

const tripCols = (f: TripBaseFields, a: AtlasPt) => ({
  title: f.title,
  destination: f.destination,
  start_date: f.startDate,
  end_date: f.endDate,
  time_zone: f.timeZone,
  budget_amount: f.budget?.amount ?? null,
  budget_currency: f.budget?.currency ?? null,
  atlas_latitude: a.lat,
  atlas_longitude: a.lon,
  atlas_source: a.src,
});

function moneySummaryOf(
  trip: TripRow,
  itemRows: PlanItemRow[],
  expenseRows: TripExpenseRow[],
  rateRows: TripExchangeRateRow[],
  now: Date,
) {
  const today = dateInZone(trip.time_zone, now.getTime());
  const items = itemRows.map((r) => itemDto(r, trip.time_zone, today)).sort(compareItems);
  const expenses = expenseRows.map(expenseDto);
  const budget = tripBudgetOf(trip);
  const plannedTotals = mapper.plannedTotalsOf(items);
  const paidTotals = mapper.paidTotalsOf(items, expenses);
  const exchangeRates = rateRows.map(mapper.exchangeRateDto);
  return {
    today,
    items,
    expenses,
    budget,
    plannedTotals,
    paidTotals,
    budgetComparison: mapper.budgetComparisonOf(budget, plannedTotals),
    exchangeRates,
    convertedBudgetComparison: mapper.convertedBudgetComparisonOf(budget, plannedTotals, paidTotals, exchangeRates),
  };
}

/** A trip page: the trip, live items in timeline order, day notes, checklist, ideas, money totals, and pending proposals. */
export async function getTripDetail(
  db: Db,
  actor: Actor,
  tripId: string,
  now = new Date(),
): Promise<dto.TripDetailDTO> {
  // Read first: a change saved after this moment may or may not be in what follows (TRIP-13).
  const readAt = Date.now();
  let access = await requireTripRead(db, actor, tripId);
  const canEdit = access.role === "owner" || access.role === "editor";
  if (canEdit && (await reconcileOrphanedAiRuns(db, access.trip.id))) access = await requireTripRead(db, actor, tripId);
  const { trip, role } = access;
  const edRole = role === "owner" ? "owner" : "editor";
  const [
    itemRows,
    notes,
    checklist,
    ideas,
    rates,
    expenses,
    members,
    recent,
    pendingProposals,
    activeAiRun,
    sharedRow,
  ] = await Promise.all([
    itemsRepo.liveItems(db, trip.id),
    listDayNotes(db, trip.id),
    listChecklistItems(db, trip.id),
    listIdeas(db, trip.id, actor.userId),
    rateRepo.listExchangeRates(db, trip.id),
    listLiveExpenses(db, trip.id),
    listActiveTripMembers(db, trip.id),
    role === "owner" ? recentCurrencies(db, actor.userId) : Promise.resolve([]),
    canEdit ? getAccessiblePendingProposals(db, trip.id, actor.userId) : Promise.resolve([]),
    canEdit ? getActiveAiRunForTrip(db, trip.id, actor.userId, edRole) : Promise.resolve(null),
    db
      .selectFrom("trip_viewers")
      .select("id")
      .where("trip_id", "=", trip.id)
      .where("status", "in", ["accepted", "pending"])
      .where((eb) => eb.or([eb("viewer_user_id", "is", null), eb("viewer_user_id", "!=", actor.userId)]))
      .limit(1)
      .executeTakeFirst(),
  ]);
  const { today, ...summary } = moneySummaryOf(trip, itemRows, expenses, rates, now);
  const tripSummaryDto = {
    ...mapper.tripSummary(trip, access, now),
    version: trip.version,
    budget: summary.budget,
    today,
  };
  return {
    readAt,
    trip: tripSummaryDto,
    ...summary,
    openingHours: await listingsFor(db, summary.items, tripSummaryDto, today, now),
    dayNotes: mapper.dayNotesDto(notes),
    checklist: checklist.map(checklistItemDto),
    ideas: ideas.map(ideaDto),
    recentCurrencies: recent,
    pendingProposals,
    activeAiRun,
    members,
    currentUserId: actor.userId,
    isSharedTrip: Boolean(sharedRow) || (!tripSummaryDto.primaryOwner && !tripSummaryDto.creatorGone),
  };
}

export async function getTripRevision(db: Db, actor: Actor, tripId: string) {
  const { trip, role } = await requireTripRead(db, actor, tripId);
  return { revision: tripRevision({ version: trip.version, role }) };
}

export const tripDetailForPage = cache((actor: Actor, tripId: string) => getTripDetail(getDb(), actor, tripId));

function validateInitialTripItems(items: readonly AiProposedItem[], timeZone: string): Values[] {
  const [validated, errors] = [[] as Values[], [] as dto.FieldError[]];
  items.forEach((item, i) => {
    const res = validateItemValues(proposedItemToItemInput(item), timeZone);
    if (!res.ok)
      errors.push(
        ...res.errors.map((e) => ({ ...e, path: e.path ? `initialItems[${i}].${e.path}` : `initialItems[${i}]` })),
      );
    else {
      if (res.data.plannedPrice) res.values.price_source = "ai";
      validated.push(res.values);
    }
  });
  if (errors.length) throw invalid(errors);
  return validated;
}

/** DASH-3, CHAT-1: only allowlisted owners create trips; optional initial items & messages commit atomically. */
export async function createTrip(db: Db, actor: Actor, input: schemas.TripInput, now = new Date(), later?: Later) {
  requireOwnerAccount(actor);
  const [initialItems, initialMessages] = [input.initialItems ?? [], input.initialMessages ?? []];
  if (initialItems.length > ITEM_CAP)
    throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
  const validatedValues = initialItems.length ? validateInitialTripItems(initialItems, input.timeZone) : [];
  const lookupIds: string[] = [];

  const row = await db.transaction().execute(async (tx) => {
    const trip = await tripRepo.insertTrip(tx, actor.userId, tripCols(input, catalogAtlasCoords(input.destination)));
    const today = dateInZone(trip.time_zone, now.getTime());
    for (const values of validatedValues) {
      const itemRow = await itemsRepo.insertItem(tx, trip.id, "ai", values);
      if (wantsLookup(itemDto(itemRow, trip.time_zone, today))) lookupIds.push(itemRow.id);
    }
    if (initialMessages.length) await insertInitialMessages(tx, trip.id, actor.userId, initialMessages, now);
    if (input.clearSavedDraft === true) await clearDraftTx(tx, actor.userId);
    return trip;
  });

  if (input.clearSavedDraft === true) abortLiveDraftRunsForUser(actor.userId, true);
  const counts = validatedValues.length
    ? [{ name: "ai_trip_created" as const }, { name: "ai_item_created" as const, count: validatedValues.length }]
    : [{ name: "manual_trip_created" as const }];
  await countUsage(db, counts);
  if (later && lookupIds.length) later(() => lookUpPlaces(db, row.id, lookupIds));
  return mapper.tripSummary(row, { role: "owner", primaryOwner: true }, now);
}

type ZoneOpts = { confirmTimeZoneImpact?: boolean; timeDisambiguationByItem?: Record<string, "earlier" | "later"> };
type EditSpec = { next: TripFields; pointSet: boolean; zone: ZoneOpts };

async function saveTripEdit(db: Db, actor: Actor, tripId: string, now: Date, resolve: (t: TripRow) => EditSpec) {
  return db.transaction().execute(async (tx) => {
    const access = await requireTripOwner(tx, actor, tripId, true);
    const { trip } = access;
    const { next, pointSet, zone } = resolve(trip);
    if (next.timeZone !== trip.time_zone)
      await applyTimeZoneChange(
        tx,
        trip,
        next.timeZone,
        zone.confirmTimeZoneImpact,
        zone.timeDisambiguationByItem ?? {},
      );
    const curAtlas: AtlasPt = { lat: trip.atlas_latitude, lon: trip.atlas_longitude, src: trip.atlas_source };
    const atlas: AtlasPt = !pointSet
      ? next.destination !== trip.destination && curAtlas.src !== "owner"
        ? catalogAtlasCoords(next.destination)
        : curAtlas
      : next.atlasLocation === null
        ? { lat: null, lon: null, src: null }
        : { lat: next.atlasLocation.latitude.toFixed(5), lon: next.atlasLocation.longitude.toFixed(5), src: "owner" };
    const row = await tripRepo.updateTripRow(tx, trip.id, trip.version, tripCols(next, atlas));
    if (!row) throw conflict();
    const nextCurr = next.budget?.currency ?? null;
    if (nextCurr !== trip.budget_currency) await rateRepo.pruneStaleExchangeRatesForBudget(tx, trip.id, nextCurr);
    return mapper.tripSummary({ ...row, owner_name: trip.owner_name }, access, now);
  });
}

/** DASH-6: edit a trip; a time-zone change needs confirmation, a destination change re-matches the globe point. */
export const updateTrip = (db: Db, actor: Actor, tripId: string, patch: schemas.TripPatch, now = new Date()) =>
  saveTripEdit(db, actor, tripId, now, (t) => {
    if (t.version !== patch.expectedVersion) throw conflict();
    return {
      next: { ...patch, atlasLocation: patch.atlasLocation ?? null },
      pointSet: patch.atlasLocation !== undefined,
      zone: patch,
    };
  });

/** DASH-6, ATLAS-4: change some of a trip's fields from the trip page. */
export const updateTripFields = (
  db: Db,
  actor: Actor,
  tripId: string,
  body: schemas.TripFieldsPatch,
  now = new Date(),
) =>
  saveTripEdit(db, actor, tripId, now, (t) => {
    const hasPt = t.atlas_latitude !== null && t.atlas_longitude !== null && t.atlas_source;
    const atlasLocation = hasPt ? { latitude: Number(t.atlas_latitude), longitude: Number(t.atlas_longitude) } : null;
    const { title, destination, start_date: startDate, end_date: endDate, time_zone: timeZone } = t;
    const base = tripFieldsOf({
      title,
      destination,
      startDate,
      endDate,
      timeZone,
      budget: tripBudgetOf(t),
      atlasLocation,
    });
    const { merged, conflicts } = mergeFields(base, body.changes, body.base);
    if (conflicts.length) throw fieldConflict(conflicts);
    const parsed = schemas.tripFieldsSchema.safeParse(merged);
    if (!parsed.success) throw invalid(schemas.toFieldErrors(parsed.error));
    return { next: parsed.data, pointSet: "atlasLocation" in body.changes, zone: body };
  });

/** TRIP-5: permanent deletion with its items and shares. */
export async function deleteTrip(db: Db, actor: Actor, tripId: string, expectedVersion: number): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    if (trip.version !== expectedVersion) throw conflict();
    await tripRepo.deleteTripRow(tx, trip.id);
  });
  abortLiveRunsForTrip(tripId, true);
}

/** PLAN-7: set or clear a day's optional headline and reminder note. */
export const upsertDayNote = (db: Db, actor: Actor, tripId: string, localDate: string, input: schemas.DayNoteInput) =>
  db.transaction().execute(async (tx): Promise<dto.TripDayNoteDTO> => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    if (!isDate(localDate)) throw invalidOne("date", "invalid", "Use a real date (YYYY-MM-DD).");
    if (localDate < trip.start_date || localDate > trip.end_date) {
      const today = dateInZone(trip.time_zone, Date.now());
      const rows = await itemsRepo.liveItems(tx, trip.id);
      if (!rows.some((r) => itemDto(r, trip.time_zone, today).timelineDate === localDate))
        throw invalidOne("date", "out_of_range", "Choose a date on this trip.");
    }
    const [title, note] = [input.title?.trim() || null, input.note?.trim() || null];
    if (title === null && note === null) await deleteDayNoteRow(tx, trip.id, localDate);
    else await upsertDayNoteRow(tx, trip.id, localDate, title, note);
    await tripRepo.bumpTripVersion(tx, trip.id);
    return { title, note };
  });

/** TRIP-12: export a trip (or one selected day) as an RFC 5545 `.ics` calendar file. */
export async function exportTripCalendar(
  db: Db,
  actor: Actor,
  tripId: string,
  day: string | null = null,
  now = new Date(),
) {
  const access = await requireTripRead(db, actor, tripId);
  const { trip } = access;
  const trimmedDay = day?.trim() || null;
  if (trimmedDay !== null && !isDate(trimmedDay)) throw invalidOne("day", "invalid", "Use a real date (YYYY-MM-DD).");
  const today = dateInZone(trip.time_zone, now.getTime());
  const [itemRows, dayNoteRows] = await Promise.all([itemsRepo.liveItems(db, trip.id), listDayNotes(db, trip.id)]);
  const items = itemRows.map((r) => itemDto(r, trip.time_zone, today)).sort(compareItems);
  return {
    ics: buildTripIcs(mapper.tripSummary(trip, access, now), items, mapper.dayNotesDto(dayNoteRows), {
      day: trimmedDay,
      now,
    }),
    filename: icsFilename(trip.title, trimmedDay),
  };
}

const pubLinks = (ls: dto.TripLinkDTO[] | null, mapUrl: string | null = null, asLink = false) =>
  sanitizePublicLinks(ls ?? [], mapUrl, { includeMapUrlAsLink: asLink });

function itemToClean(row: PlanItemRow & { type: dto.IdeaType }): itemsRepo.UndatedCleanItemValues {
  const mapUrl = row.map_url && !isPrivateGmailLink(row.map_url) ? parseMapUrl(row.map_url) : null;
  const ok = mapUrl !== null && row.latitude !== null && row.longitude !== null;
  return {
    type: row.type,
    title: row.title,
    location: row.location,
    notes: row.notes,
    links: row.links ?? [],
    map_url: mapUrl,
    latitude: ok ? String(row.latitude) : null,
    longitude: ok ? String(row.longitude) : null,
    pin_source: ok ? row.pin_source : null,
  };
}

/** DASH-9: create a clean new trip pre-populated with sanitized non-flight places from a readable trip. */
export async function duplicateTripPlaces(
  db: Db,
  actor: Actor,
  tripId: string,
  input: schemas.DuplicatePlacesInput,
  now = new Date(),
) {
  requireOwnerAccount(actor);
  const result = await db.transaction().execute(async (tx) => {
    const { trip: src } = await requireTripRead(tx, actor, tripId);
    const today = dateInZone(src.time_zone, now.getTime());
    const [itemRows, ideaRows] = await Promise.all([
      itemsRepo.liveItems(tx, src.id),
      input.includeIdeas ? listIdeas(tx, src.id, actor.userId) : Promise.resolve([]),
    ]);
    const fromItems = itemRows
      .filter((r): r is typeof r & { type: dto.IdeaType } => r.type !== "flight")
      .map((r) => ({ r, dto: itemDto(r, src.time_zone, today) }))
      .sort((a, b) => compareItems(a.dto, b.dto))
      .map(({ r }) => itemToClean(r));
    const fromIdeas = ideaRows.map((idea): itemsRepo.UndatedCleanItemValues => {
      const links = pubLinks(idea.links);
      const mapUrl = firstPinnableMapUrl(links) ?? firstMapUrl(links);
      const c = mapUrl ? coordinatesFromMapUrl(mapUrl) : null;
      return {
        type: idea.type,
        title: idea.title,
        location: idea.location,
        notes: idea.notes,
        links,
        map_url: mapUrl,
        latitude: c ? String(c[0]) : null,
        longitude: c ? String(c[1]) : null,
        pin_source: null,
      };
    });
    const [seen, cands] = [new Set<string>(), [] as itemsRepo.UndatedCleanItemValues[]];
    for (const p of [...fromItems, ...fromIdeas]) {
      const [title, norm] = [p.title.trim(), normalizePlaceTitle(p.title.trim())];
      const key = `${p.type}\u0000${norm}`;
      if (title && norm && !seen.has(key) && seen.add(key))
        cands.push({ ...p, title, notes: input.includeNotes ? p.notes?.trim() || null : null });
    }
    const newTrip = await tripRepo.insertTrip(tx, actor.userId, tripCols(input, catalogAtlasCoords(input.destination)));
    const selected = cands.slice(0, input.destinationMode === "ideas" ? MAX_TRIP_IDEAS : ITEM_CAP);
    if (selected.length && input.destinationMode === "ideas") {
      const ideaRows = selected.map(({ type, title, location, notes, links, map_url }) => ({
        type,
        title,
        location,
        notes,
        links: pubLinks(links, map_url, true),
        estimated_amount: null,
        estimated_currency: null,
        source: "manual" as const,
      }));
      await insertIdeas(tx, newTrip.id, ideaRows);
    } else if (selected.length) {
      await itemsRepo.insertUndatedCleanItems(
        tx,
        newTrip.id,
        selected.map((p) => ({ ...p, links: pubLinks(p.links) })),
      );
    }
    return {
      trip: mapper.tripSummary(newTrip, { role: "owner", primaryOwner: true }, now),
      copiedCount: selected.length,
      destinationMode: input.destinationMode,
    };
  });

  const stat =
    result.destinationMode === "itinerary" && result.copiedCount > 0
      ? [{ name: "manual_item_created" as const, count: result.copiedCount }]
      : [];
  await countUsage(db, [{ name: "manual_trip_created" }, ...stat]);
  return result;
}

export type ExchangeRatesResult = {
  exchangeRates: dto.TripExchangeRateDTO[];
  convertedBudgetComparison: dto.ConvertedBudgetComparisonDTO | null;
};
export type ExchangeRatesRefreshResult = ExchangeRatesResult & {
  updatedCurrencies: string[];
  unavailableCurrencies: string[];
};

const NO_FX_BUDGET = "Set a trip budget before fetching reference exchange rates.";
const requireBudgetCurrency = (trip: TripRow, path: string, code: string, msg: string) => {
  if (!trip.budget_currency || trip.budget_amount === null) throw invalidOne(path, code, msg);
  return trip.budget_currency;
};

async function withOwnerFxTx<T>(
  db: Db,
  actor: Actor,
  tripId: string,
  now: Date,
  fn: (tx: Tx, trip: TripRow) => Promise<T & { mutated: boolean }>,
) {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    const { mutated, ...extra } = await fn(tx, trip);
    if (mutated) await tripRepo.bumpTripVersion(tx, trip.id);
    const [rates, items, expenses] = await Promise.all([
      rateRepo.listExchangeRates(tx, trip.id),
      itemsRepo.liveItems(tx, trip.id),
      listLiveExpenses(tx, trip.id),
    ]);
    const { exchangeRates, convertedBudgetComparison } = moneySummaryOf(trip, items, expenses, rates, now);
    return { exchangeRates, convertedBudgetComparison, ...(extra as Omit<T, "mutated">) };
  });
}

async function nonManual(conn: Db | Tx, tripId: string, target: string, curs: string[], overwrite: boolean) {
  if (overwrite || !curs.length) return curs;
  const rows = await rateRepo.listExchangeRates(conn, tripId);
  const skip = new Set(
    rows.filter((r) => r.to_currency === target && r.source === "manual").map((r) => r.from_currency),
  );
  return curs.filter((c) => !skip.has(c));
}

/** BUDGET-10: owner-only upsert of manual display-only exchange rates. */
export const setTripExchangeRates = (
  db: Db,
  actor: Actor,
  tripId: string,
  body: schemas.ExchangeRatesPutInput,
  now = new Date(),
) =>
  withOwnerFxTx(db, actor, tripId, now, async (tx, trip): Promise<{ mutated: boolean }> => {
    const cur = requireBudgetCurrency(trip, "rates", "invalid", "Set a trip budget before adding exchange rates.");
    const msg = `Exchange rates must convert to the trip budget currency (${cur}).`;
    const bad = body.rates.flatMap((r, i) =>
      r.toCurrency === cur ? [] : [{ path: `rates[${i}].toCurrency`, code: "invalid", message: msg }],
    );
    if (bad.length) throw invalid(bad);
    const fxRows = body.rates.map((r) => ({
      fromCurrency: r.fromCurrency,
      toCurrency: cur,
      rate: trimAmount(r.rate),
      source: "manual" as const,
      fetchedAt: null,
    }));
    await rateRepo.upsertExchangeRates(tx, trip.id, fxRows, now);
    return { mutated: true };
  });

/** BUDGET-10: owner-only removal of a saved display-only exchange rate for `fromCurrency`. */
export const deleteTripExchangeRate = (db: Db, actor: Actor, tripId: string, fromCurrency: string, now = new Date()) =>
  withOwnerFxTx(db, actor, tripId, now, async (tx, trip): Promise<{ mutated: boolean }> => {
    if (!isCurrencyCode(fromCurrency))
      throw invalidOne("fromCurrency", "invalid", "Choose a real currency code, like USD.");
    return { mutated: (await rateRepo.deleteExchangeRate(tx, trip.id, fromCurrency)) > 0 };
  });

/** BUDGET-10: owner-only privacy-safe fetch and upsert of reference exchange rates into `trip.budget_currency`. */
export async function refreshTripExchangeRates(
  db: Db,
  actor: Actor,
  tripId: string,
  body: schemas.ExchangeRatesRefreshInput = {},
  now = new Date(),
): Promise<ExchangeRatesRefreshResult> {
  const { trip } = await requireTripOwner(db, actor, tripId);
  const target = requireBudgetCurrency(trip, "budget", "no_budget", NO_FX_BUDGET);
  const overwrite = body.overwriteManual ?? true;
  const cands = new Set<string>();
  const addCur = (c: string | null | undefined) => c && c !== target && isCurrencyCode(c) && cands.add(c);
  if (body.currencies !== undefined) body.currencies.forEach(addCur);
  else {
    const [items, expenses] = await Promise.all([itemsRepo.liveItems(db, trip.id), listLiveExpenses(db, trip.id)]);
    items.forEach((i) => (addCur(i.planned_currency), addCur(i.paid_currency)));
    expenses.forEach((e) => addCur(e.currency));
  }
  const toFetch = await nonManual(db, trip.id, target, [...cands].sort(), overwrite);
  const fetched = toFetch.length ? await fetchReferenceRates(toFetch, target) : new Map<string, string>();

  return withOwnerFxTx(db, actor, tripId, now, async (tx, locked) => {
    if (requireBudgetCurrency(locked, "budget", "no_budget", NO_FX_BUDGET) !== target)
      return { mutated: false, updatedCurrencies: [], unavailableCurrencies: toFetch };
    const finalFetch = await nonManual(tx, locked.id, target, toFetch, overwrite);
    const entries = finalFetch.flatMap((c) => {
      const rate = fetched.get(c);
      return rate ? [{ fromCurrency: c, toCurrency: target, rate, source: "reference" as const, fetchedAt: now }] : [];
    });
    if (entries.length) await rateRepo.upsertExchangeRates(tx, locked.id, entries, now);
    return {
      mutated: entries.length > 0,
      updatedCurrencies: entries.map((e) => e.fromCurrency).sort(),
      unavailableCurrencies: finalFetch.filter((c) => !fetched.has(c)).sort(),
    };
  });
}

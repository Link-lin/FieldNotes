import type { ItemCreate } from "@/shared/schemas";
import type { ChecklistItemDTO, PlanItemDTO, TripDetailDTO, TripExpenseDTO, TripIdeaDTO } from "@/shared/dto";
import { coordinatesFromMapUrl, providerLabel } from "@/shared/map-links";
import { replanStep, type ReplanChange } from "@/shared/live-day";
import { trimAmount } from "@/shared/money";
import { fmtShort } from "./format";
import { resolveLocal } from "@/shared/time";
import { comparePlanItems } from "@/shared/trip-insights";
import type { Change, Entry } from "./outbox";

/**
 * TRIP-13: what a page shows is the server's data with the waiting changes applied, worked out here and nowhere else.
 * An entry the server has saved still applies to data read before it was saved, so nothing flickers back.
 */
const applies = (entry: Entry, data: TripDetailDTO) =>
  entry.tripId === data.trip.id && !entry.problem && (entry.savedAt === undefined || entry.savedAt >= data.readAt);

function instant(date: string | null, time: string | null, zone: string, choice: PlanItemDTO["timeDisambiguation"]) {
  if (!date || !time) return null;
  const r = resolveLocal(date, time, zone, choice);
  return r.ok ? new Date(r.epochMs).toISOString() : null;
}

/** An event as it will read once the server has it. Fields only the server can know stay empty until then. */
export function itemFromInput(input: ItemCreate, tripZone: string, at: string): PlanItemDTO {
  const coords = input.mapUrl ? coordinatesFromMapUrl(input.mapUrl) : null;
  const base = {
    id: input.id!,
    version: 0,
    type: input.type,
    title: input.title,
    source: "manual" as const,
    reviewedAt: null,
    outcome: null,
    location: input.location,
    notes: input.notes,
    links: input.links,
    mapUrl: input.mapUrl,
    mapProvider: input.mapUrl ? providerLabel(input.mapUrl) : null,
    coordinates: coords ? { latitude: coords[0], longitude: coords[1], source: "map_link" as const } : null,
    bookingStatus: input.bookingStatus,
    bookingDueDate: input.bookingDueDate,
    bookingDueState: null,
    plannedPrice: input.plannedPrice
      ? { ...input.plannedPrice, label: input.plannedPrice.label ?? "quote", source: "owner" as const }
      : null,
    paidPrice: null,
    confirmationRef: input.confirmationRef,
    createdAt: at,
    updatedAt: at,
  };
  if (input.type !== "flight") {
    const zone = input.timeZone ?? tripZone;
    return {
      ...base,
      localDate: input.localDate,
      localTime: input.localTime,
      timeZone: input.timeZone,
      timeDisambiguation: input.timeDisambiguation,
      durationMinutes: input.durationMinutes,
      timelineDate: input.localDate,
      sortInstant: instant(input.localDate, input.localTime, zone, input.timeDisambiguation),
      flightDetails: null,
    };
  }
  const { departure, arrival } = input;
  const date = departure.localDateTime?.slice(0, 10) ?? input.plannedDepartureDate;
  return {
    ...base,
    localDate: null,
    localTime: null,
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: null,
    timelineDate: date,
    sortInstant: instant(
      departure.localDateTime?.slice(0, 10) ?? null,
      departure.localDateTime?.slice(11, 16) ?? null,
      departure.timeZone ?? tripZone,
      departure.timeDisambiguation,
    ),
    flightDetails: {
      plannedDepartureDate: input.plannedDepartureDate,
      airline: input.airline,
      flightNumber: input.flightNumber,
      departure: { ...departure },
      arrival: { ...arrival },
    },
  };
}

/** An event after one replan change, as the server would leave it. */
export function replanned(item: PlanItemDTO, change: ReplanChange, tripZone: string): PlanItemDTO {
  const { moves } = replanStep(item, change);
  const next = {
    ...item,
    ...(change.localDate !== undefined && { localDate: change.localDate }),
    ...(change.localTime !== undefined && { localTime: change.localTime }),
    ...(moves && { timeDisambiguation: change.timeDisambiguation ?? null }),
    // A new start makes a done or skipped event part of the plan again.
    outcome: change.outcome !== undefined ? change.outcome : moves ? null : item.outcome,
  };
  if (!moves || item.flightDetails) return next;
  return {
    ...next,
    timelineDate: next.localDate,
    sortInstant: instant(next.localDate, next.localTime, next.timeZone ?? tripZone, next.timeDisambiguation),
  };
}

function ideaFromChange(change: Extract<Change, { kind: "addIdea" }>, at: string): TripIdeaDTO {
  const { id, type, title, location, notes, links, estimatedPrice } = change.idea;
  return {
    id,
    type,
    title,
    location,
    notes,
    links,
    estimatedPrice,
    source: "manual",
    starCount: 0,
    starredByMe: false,
    createdAt: at,
    updatedAt: at,
  };
}

export function promotedItem(change: Extract<Change, { kind: "promote" }>, tripZone: string, at = ""): PlanItemDTO {
  const { idea, body } = change;
  const localDate = body.localDate ?? null;
  const item = itemFromInput(
    {
      id: body.id,
      type: idea.type,
      title: idea.title,
      location: idea.location,
      notes: idea.notes,
      links: idea.links,
      mapUrl: null,
      bookingStatus: body.bookingStatus ?? "not_required",
      bookingDueDate: null,
      plannedPrice: idea.estimatedPrice ? { ...idea.estimatedPrice, label: "estimate" } : null,
      paidPrice: null,
      confirmationRef: null,
      localDate,
      localTime: localDate ? (body.localTime ?? null) : null,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: body.durationMinutes ?? null,
    },
    tripZone,
    at,
  );
  return { ...item, source: idea.source };
}

export type TripView = {
  items: PlanItemDTO[];
  ideas: TripIdeaDTO[];
  checklist: ChecklistItemDTO[];
  expenses: TripExpenseDTO[];
  /** Ids (of events, ideas, expenses and Prep items) with a change the server does not have yet. */
  unsent: Set<string>;
  /** Those of them that had to wait for the connection. */
  held: Set<string>;
};

type Lists = Pick<TripDetailDTO, "items" | "ideas" | "checklist" | "expenses">;

/** Server data with the waiting changes applied, in the order they were made. */
export function applyOutbox(data: TripDetailDTO, lists: Lists, entries: readonly Entry[]): TripView {
  const view: TripView = { ...lists, unsent: new Set(), held: new Set() };
  const mine = entries.filter((e) => applies(e, data));
  if (!mine.length) return view;
  const zone = data.trip.timeZone;
  const items = new Map(lists.items.map((i) => [i.id, i]));
  let { ideas, checklist, expenses } = lists;
  for (const { change, savedAt, order, held } of mine) {
    const at = new Date(order / 1000).toISOString();
    const touched: string[] = [];
    if (change.kind === "replan") {
      for (const step of change.changes) {
        const item = items.get(step.id);
        if (!item) continue;
        items.set(step.id, replanned(item, step, zone));
        touched.push(step.id);
      }
    } else if (change.kind === "addEvent") {
      if (!items.has(change.item.id)) items.set(change.item.id, itemFromInput(change.item, zone, at));
      touched.push(change.item.id);
    } else if (change.kind === "addIdea") {
      if (!ideas.some((i) => i.id === change.idea.id)) ideas = [...ideas, ideaFromChange(change, at)];
      touched.push(change.idea.id);
    } else if (change.kind === "promote") {
      ideas = ideas.filter((i) => i.id !== change.ideaId);
      if (!items.has(change.body.id)) items.set(change.body.id, promotedItem(change, zone, at));
      touched.push(change.body.id);
    } else if (change.kind === "addExpense") {
      const e = change.expense;
      if (!expenses.some((x) => x.id === e.id))
        expenses = [
          {
            id: e.id,
            title: e.title,
            category: e.category,
            amount: trimAmount(e.amount),
            currency: e.currency,
            expenseDate: e.expenseDate,
            paidByUserId: e.paidByUserId ?? null,
            notes: e.notes ?? null,
            createdAt: at,
            updatedAt: at,
          },
          ...expenses,
        ].sort((a, b) => b.expenseDate.localeCompare(a.expenseDate) || b.createdAt.localeCompare(a.createdAt));
      touched.push(e.id);
    } else {
      checklist = checklist.map((c) => (c.id === change.itemId ? { ...c, packed: change.packed } : c));
      touched.push(change.itemId);
    }
    if (savedAt !== undefined) continue;
    touched.forEach((id) => view.unsent.add(id));
    if (held) touched.forEach((id) => view.held.add(id));
  }
  return { ...view, items: [...items.values()].sort(comparePlanItems), ideas, checklist, expenses };
}

/** Said when changes meet someone else's, wherever the person is. */
export function conflictNotice(conflicts: readonly Entry[]): string {
  const [first, ...others] = conflicts;
  if (others.length) return `${conflicts.length} changes need your answer.`;
  if (first?.change.kind !== "replan" || first.problem?.kind !== "conflict") return "A change needs your answer.";
  const { title } = first.change.after[0]!;
  return first.problem.theirs ? `Someone else changed ${title} too.` : `Someone else deleted ${title}.`;
}

export type ConflictText = { text: string; keep: string; use: string | null };

/** What a change that met someone else's says, and its two answers (TRIP-13). */
export function conflictText(entry: Entry): ConflictText | null {
  if (entry.problem?.kind !== "conflict" || entry.change.kind !== "replan") return null;
  const { theirs } = entry.problem;
  const mine = entry.change.changes[0]!;
  const title = entry.change.after[0]!.title;
  const meanwhile = entry.held ? "while you were offline" : "meanwhile";
  if (!theirs) return { text: `Someone deleted ${title} ${meanwhile}.`, keep: "OK", use: null };
  const moved = mine.localDate !== undefined || mine.localTime !== undefined;
  const when = (date: string | null | undefined, time: string | null | undefined) =>
    date === mine.expected.localDate && time
      ? time
      : date
        ? [fmtShort(date), time].filter(Boolean).join(" ")
        : "no date";
  const theirWhen = when(theirs.localDate, theirs.localTime);
  const marked = theirs.outcome !== mine.expected.outcome && theirs.outcome;
  const did = marked
    ? marked === "skipped"
      ? `skipped ${title}`
      : `marked ${title} done`
    : `moved ${title} to ${theirWhen}`;
  const myWhen = when(
    mine.localDate !== undefined ? mine.localDate : mine.expected.localDate,
    mine.localTime !== undefined ? mine.localTime : mine.expected.localTime,
  );
  const [I, use] = moved
    ? [`You moved it to ${myWhen}.`, `Use ${myWhen}`]
    : mine.outcome === "skipped"
      ? ["You skipped it.", "Skip it"]
      : mine.outcome === "done"
        ? ["You marked it done.", "Mark it done"]
        : ["You put it back in the plan.", "Put it back"];
  const keep = marked ? (marked === "skipped" ? "Keep it skipped" : "Keep it done") : `Keep ${theirWhen}`;
  return { text: `Someone ${did} ${meanwhile}. ${I}`, keep, use };
}

import { z } from "zod";
import { aiProposedItemSchema, chatMessageInputSchema, MAX_INITIAL_ITEMS, MAX_INITIAL_MESSAGES } from "./ai-chat";
import { AMOUNT_PATTERN, isPositiveRate, PAID_AMOUNT_PATTERN } from "./money";
import { isCurrencyCode } from "./currencies";
import {
  canonicalTimeZone,
  isDate,
  isTime,
  isLocalDateTime,
  isTimeZone,
  MAX_TRIP_DAYS,
  withinTripLength,
} from "./time";
import { parseWebUrl, MAX_URL_LENGTH } from "./map-links";
import { CHECKLIST_CATEGORIES, EXPENSE_CATEGORIES, IDEA_TYPES, type FieldError } from "./dto";
import { ITEM_FIELDS, TRIP_FIELDS } from "./fields";
import { THEMES } from "./theme";

// Disable Zod JIT `new Function` compilation in browsers so production CSP without `'unsafe-eval'` never throws EvalError.
if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

const noNul = (v: string) => !v.includes("\u0000");
const NO_NUL_MSG = { message: "Remove unsupported control characters." };

const dateStr = z.string().refine(isDate, { message: "Use a real date (YYYY-MM-DD)." });
const timeStr = z.string().refine(isTime, { message: "Use a 24-hour time (HH:MM)." });
const localDateTime = z.string().refine(isLocalDateTime, { message: "Use a local date and time (YYYY-MM-DDTHH:MM)." });
const zone = z
  .string()
  .max(100)
  .refine(isTimeZone, { message: "Choose a valid time zone." })
  .transform(canonicalTimeZone);
const currency = z.string().refine(isCurrencyCode, { message: "Choose a real currency code, like USD." });
const amount = z.string().regex(AMOUNT_PATTERN, { message: "Use zero or more, with up to 4 decimals." });
const paidAmount = z.string().regex(PAID_AMOUNT_PATTERN, { message: "Use zero or more, with up to 2 decimals." });
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .transform((v) => (v === null || v.trim() === "" ? null : v.trim()));
const requiredNoNulText = (max: number, emptyMessage = "This field is required.") =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .min(1, { message: emptyMessage })
    .max(max, { message: `Keep it to ${max} characters or fewer.` });
const optionalNoNulText = (max: number) =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .max(max, { message: `Keep it to ${max} characters or fewer.` })
    .nullable()
    .optional()
    .transform((v) => (v == null || v === "" ? null : v));
const patchOptionalNoNulText = (max: number) =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .max(max, { message: `Keep it to ${max} characters or fewer.` })
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : v));
const choice = z.enum(["earlier", "later"]).nullable();

/** A trip is at most MAX_TRIP_DAYS long; invalid or reversed dates are reported by their own rules. */
export const tripLengthOk = (t: { startDate: string; endDate: string }) =>
  !isDate(t.startDate) || !isDate(t.endDate) || t.startDate > t.endDate || withinTripLength(t.startDate, t.endDate);
export const tripLengthIssue = { path: ["endDate"], message: `A trip can be at most ${MAX_TRIP_DAYS} days long.` };

export const moneySchema = z.object({ amount, currency }).strict();

const tripShape = {
  title: z.string().trim().min(1, { message: "Give the trip a name." }).max(120),
  destination: z.string().trim().min(1, { message: "Add a main destination." }).max(160),
  startDate: dateStr,
  endDate: dateStr,
  timeZone: zone,
  budget: moneySchema.nullable(),
};
const atlasPoint = z
  .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
  .strict()
  .nullable();
const startsBeforeEnd = (t: { startDate: string; endDate: string }) => t.startDate <= t.endDate;
const startsBeforeEndIssue = { path: ["endDate"], message: "The trip can't end before it starts." };

export const createTripSchema = z
  .object({
    ...tripShape,
    initialItems: z.array(aiProposedItemSchema).max(MAX_INITIAL_ITEMS).optional(),
    initialMessages: z.array(chatMessageInputSchema).max(MAX_INITIAL_MESSAGES).optional(),
    clearSavedDraft: z.boolean().optional(),
  })
  .strict()
  .refine(startsBeforeEnd, startsBeforeEndIssue)
  .refine(tripLengthOk, tripLengthIssue);

export const tripInputSchema = createTripSchema;
export type CreateTripInput = z.infer<typeof createTripSchema>;

export const tripPatchSchema = z
  .object({
    ...tripShape,
    expectedVersion: z.number().int().min(1),
    atlasLocation: atlasPoint.optional(),
    confirmTimeZoneImpact: z.boolean().optional(),
    timeDisambiguationByItem: z.record(z.string().uuid(), z.enum(["earlier", "later"])).optional(),
  })
  .strict()
  .refine(startsBeforeEnd, startsBeforeEndIssue)
  .refine(tripLengthOk, tripLengthIssue);

/** A trip's editable fields after a field-level save is merged onto them: the same rules as a full edit. */
export const tripFieldsSchema = z
  .object({ ...tripShape, atlasLocation: atlasPoint })
  .strict()
  .refine(startsBeforeEnd, startsBeforeEndIssue)
  .refine(tripLengthOk, tripLengthIssue);

/** Some of the named fields, each holding any JSON value; the merged result is what gets validated. */
const someFields = <K extends string>(keys: readonly K[]) =>
  z
    .object(Object.fromEntries(keys.map((k) => [k, z.unknown()])) as Record<K, z.ZodUnknown>)
    .partial()
    .strict();
/** A field-level save changes at least one field and sends the value each changed field had when the edit began. */
const fieldSaveRules = <S extends z.ZodType<{ changes: object; base: object }>>(schema: S) =>
  schema
    .refine((b) => Object.keys(b.changes).length > 0, { path: ["changes"], message: "Nothing to save." })
    .refine((b) => Object.keys(b.changes).every((k) => k in b.base), {
      path: ["base"],
      message: "Send the value each changed field had when the edit began.",
    });

/**
 * DASH-6: change some of a trip's fields (TRIP_FIELDS), each with the value it had when the edit began. A time-zone
 * change still needs its impact confirmed, as in a full edit.
 */
export const tripFieldsPatchSchema = fieldSaveRules(
  z
    .object({
      changes: someFields(TRIP_FIELDS),
      base: someFields(TRIP_FIELDS),
      confirmTimeZoneImpact: z.boolean().optional(),
      timeDisambiguationByItem: z.record(z.string().uuid(), z.enum(["earlier", "later"])).optional(),
    })
    .strict(),
);
export type TripFieldsPatch = z.infer<typeof tripFieldsPatchSchema>;

export const tripDeleteSchema = z
  .object({ confirm: z.literal(true), expectedVersion: z.number().int().min(1) })
  .strict();
/** DASH-8: removing a trip's cover names the cover it removes (its version, "" for none), so one changed elsewhere stays. */
export const coverRemoveSchema = z.object({ base: z.string().regex(/^([0-9a-f]{16})?$/) }).strict();

const link = z
  .object({
    label: requiredNoNulText(80, "Add a link label."),
    url: z
      .string()
      .refine(noNul, NO_NUL_MSG)
      .max(MAX_URL_LENGTH)
      .refine((u) => parseWebUrl(u) !== null, { message: "Use an http or https link." }),
  })
  .strict();

const priceSchema = z
  .object({ amount, currency, label: z.enum(["estimate", "quote"]) })
  .strict()
  .nullable();

export const paidPriceSchema = z
  .object({
    amount: paidAmount,
    currency,
    paidDate: dateStr,
    paidByUserId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .nullable();

const common = {
  title: z.string().trim().min(1, { message: "Describe what it is." }).max(200),
  location: optionalText(500),
  notes: optionalText(5000),
  links: z.array(link).max(20),
  mapUrl: optionalText(MAX_URL_LENGTH),
  bookingStatus: z.enum(["not_required", "needs_booking", "booked"]),
  bookingDueDate: dateStr.nullable(),
  plannedPrice: priceSchema,
  paidPrice: paidPriceSchema.optional().transform((v) => v ?? null),
  confirmationRef: optionalNoNulText(80),
};

const endpoint = z
  .object({
    airportCode: z
      .string()
      .transform((v) => v.trim().toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{3,4}$/, { message: "Use a three- or four-character airport code." }))
      .nullable(),
    localDateTime: localDateTime.nullable(),
    timeZone: zone.nullable(),
    timeDisambiguation: choice,
  })
  .strict();

const flightItem = z
  .object({
    type: z.literal("flight"),
    plannedDepartureDate: dateStr.nullable(),
    airline: optionalText(120),
    flightNumber: optionalText(24),
    departure: endpoint,
    arrival: endpoint,
    ...common,
  })
  .strict();

const otherItem = z
  .object({
    type: z.enum(["lodging", "transport", "meal", "activity", "other"]),
    localDate: dateStr.nullable(),
    localTime: timeStr.nullable(),
    timeZone: zone.nullable(),
    timeDisambiguation: choice,
    durationMinutes: z.number().int().min(1).max(20160).nullable(),
    ...common,
  })
  .strict();

function crossRules(item: z.infer<typeof flightItem> | z.infer<typeof otherItem>, ctx: z.RefinementCtx) {
  const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (item.bookingDueDate && item.bookingStatus !== "needs_booking")
    add(["bookingDueDate"], "A book-by date is only for events that need booking.");
  if (item.type === "flight") {
    if (item.bookingStatus === "not_required") add(["bookingStatus"], "A flight either needs booking or is booked.");
    for (const side of ["departure", "arrival"] as const) {
      const e = item[side];
      if (e.localDateTime && !e.timeZone) add([side, "timeZone"], "Add the airport's time zone.");
      if (e.timeDisambiguation && !e.localDateTime)
        add([side, "timeDisambiguation"], "Only for a repeated local time.");
    }
    if (item.plannedDepartureDate && item.departure.localDateTime)
      add(["plannedDepartureDate"], "Use either a planned date or the exact departure time.");
    if (item.bookingStatus === "booked") {
      for (const side of ["departure", "arrival"] as const) {
        const e = item[side];
        if (!e.airportCode) add([side, "airportCode"], "Required to mark the flight booked.");
        if (!e.localDateTime) add([side, "localDateTime"], "Required to mark the flight booked.");
        if (!e.timeZone) add([side, "timeZone"], "Required to mark the flight booked.");
      }
    }
  } else {
    if (item.localTime && !item.localDate) add(["localTime"], "A time needs a date.");
    if (item.timeDisambiguation && !item.localTime) add(["timeDisambiguation"], "Only for a repeated local time.");
  }
}

export const itemInputSchema = z.discriminatedUnion("type", [flightItem, otherItem]).superRefine(crossRules);
export type ItemInput = z.infer<typeof itemInputSchema>;
export type TripInput = z.infer<typeof tripInputSchema>;
export type TripPatch = z.infer<typeof tripPatchSchema>;

export const itemPatchSchema = z
  .object({
    item: itemInputSchema,
    expectedVersion: z.number().int().min(1),
    confirmTypeChange: z.boolean().optional(),
    confirmPrice: z.boolean().optional(),
  })
  .strict();
/**
 * TRIP-10: change some of an event's fields (ITEM_FIELDS) from its view, each with the value it had when the edit began.
 * The merged event then passes the same checks as a full edit, including the confirmations.
 */
export const itemFieldsPatchSchema = fieldSaveRules(
  z
    .object({
      changes: someFields(ITEM_FIELDS),
      base: someFields(ITEM_FIELDS),
      confirmTypeChange: z.boolean().optional(),
      confirmPrice: z.boolean().optional(),
    })
    .strict(),
);
export type ItemFieldsPatch = z.infer<typeof itemFieldsPatchSchema>;
/**
 * TRIP-10: the owner edits an event's notes from its side panel; the rest of the event is unchanged. `baseNotes`, the notes
 * the edit started from, lets it save over a newer version of the event whose notes are still those (TRIP-11).
 */
export const itemNotesSchema = z
  .object({
    notes: optionalText(5000),
    expectedVersion: z.number().int().min(1),
    baseNotes: z.string().max(5000).nullable().optional(),
  })
  .strict();
export const versionSchema = z.object({ expectedVersion: z.number().int().min(1) }).strict();
/** IMPORT-7: mark AI drafts reviewed, one event or a whole trip's at once; `reviewed: false` undoes it. */
export const itemReviewSchema = z
  .object({
    items: z
      .array(z.object({ id: z.string().uuid(), expectedVersion: z.number().int().min(1) }).strict())
      .min(1)
      .max(250)
      .refine((list) => new Set(list.map((i) => i.id)).size === list.length, { message: "List each event once." }),
    reviewed: z.boolean(),
  })
  .strict();
export type ItemReview = z.infer<typeof itemReviewSchema>;
const bookingQuickPriceSchema = z
  .object({
    amount,
    currency,
    label: z.enum(["estimate", "quote"]).optional(),
  })
  .strict()
  .nullable();

const bookingConfirmationRefSchema = z
  .string()
  .refine(noNul, NO_NUL_MSG)
  .trim()
  .max(80, { message: "Keep it to 80 characters or fewer." })
  .nullable()
  .transform((v) => (v === null || v === "" ? null : v))
  .optional();

const bookingRestoreSnapshotSchema = z
  .object({
    confirmationRef: bookingConfirmationRefSchema,
    plannedPrice: priceSchema,
    priceSource: z.enum(["ai", "owner"]).nullable().optional(),
    paidPrice: paidPriceSchema,
  })
  .strict();

/** BOOK-3, BOOK-4, BOOK-8: a booking-list action with optional quick-confirm details when Booked, or Undo snapshot. */
export const itemBookingSchema = z
  .object({
    bookingStatus: z.enum(["needs_booking", "booked"]),
    bookingDueDate: dateStr.nullable(),
    expectedVersion: z.number().int().min(1),
    confirmationRef: bookingConfirmationRefSchema,
    plannedPrice: bookingQuickPriceSchema.optional(),
    recordPaid: z.boolean().optional(),
    paidByUserId: z.string().uuid().nullable().optional(),
    restoreSnapshot: bookingRestoreSnapshotSchema.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.bookingDueDate && b.bookingStatus !== "needs_booking") {
      ctx.addIssue({
        code: "custom",
        path: ["bookingDueDate"],
        message: "A book-by date is only for events that need booking.",
      });
    }
    if (b.bookingStatus !== "booked") {
      if (b.confirmationRef !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["confirmationRef"],
          message: "Confirmation number can only be set when marking an event booked.",
        });
      }
      if (b.plannedPrice !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["plannedPrice"],
          message: "Price can only be confirmed when marking an event booked.",
        });
      }
      if (b.recordPaid !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["recordPaid"],
          message: "Payment can only be recorded when marking an event booked.",
        });
      }
      if (b.paidByUserId !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["paidByUserId"],
          message: "Payment can only be recorded when marking an event booked.",
        });
      }
    } else {
      if (b.paidByUserId !== undefined && b.recordPaid !== true) {
        ctx.addIssue({
          code: "custom",
          path: ["paidByUserId"],
          message: "Select record paid when setting who paid.",
        });
      }
      if (b.restoreSnapshot !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["restoreSnapshot"],
          message: "restoreSnapshot is only valid when restoring to needs_booking.",
        });
      }
    }
  });
export type ItemBookingInput = z.infer<typeof itemBookingSchema>;

/** Convert zod issues into stable, path-addressed field errors. */
export function toFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((i) => ({
    path: i.path
      .map((p) => (typeof p === "number" ? `[${p}]` : String(p)))
      .join(".")
      .replace(/\.\[/g, "["),
    code: i.code === "custom" ? "invalid" : i.code,
    message: i.message,
  }));
}

/** POST /api/trips/{id}/time-zone-preview */
export const timeZonePreviewSchema = z.object({ timeZone: zone, expectedVersion: z.number().int().min(1) }).strict();

/**
 * DELETE /api/account: the person typed DELETE, and chose what happens to a trip they own: keep it with its
 * other owners, delete it, or make someone on it (by grant id) its owner. At most one choice per trip
 * (ACCESS-10). A trip with no choice stays with its other owners, or is deleted when nobody else is on it.
 */
const tripDecision = z.discriminatedUnion("action", [
  z.object({ tripId: z.string().uuid(), action: z.literal("keep") }).strict(),
  z.object({ tripId: z.string().uuid(), action: z.literal("delete") }).strict(),
  z.object({ tripId: z.string().uuid(), action: z.literal("transfer"), personId: z.string().uuid() }).strict(),
]);
export const accountDeleteSchema = z
  .object({ confirm: z.literal("DELETE"), trips: z.array(tripDecision).max(200).default([]) })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.trips.forEach((d, i) => {
      if (seen.has(d.tripId))
        ctx.addIssue({ code: "custom", path: ["trips", i, "tripId"], message: "Choose one thing for each trip." });
      seen.add(d.tripId);
    });
  });

/**
 * ACCESS-3: invite one person with a role (viewer unless chosen otherwise), either by email address (stored trimmed
 * and lowercased) or by link, with a label the owner picks for them (shown only to owners). Exactly one of the two.
 */
const memberRole = z.enum(["viewer", "editor", "owner"], { message: "Choose viewer, editor or owner." });
export const invitationCreateSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254, { message: "That email address is too long." })
      .pipe(z.email({ message: "Enter an email address, like sam@example.com." }))
      .optional(),
    label: z
      .string()
      .trim()
      .min(1, { message: "Give the person a name or note, like Mei on WeChat." })
      .max(80, { message: "Keep it to 80 characters or fewer." })
      .optional(),
    role: memberRole.default("viewer"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.email === undefined && value.label === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "Enter the email address of the person you want to invite.",
      });
    if (value.email !== undefined && value.label !== undefined)
      ctx.addIssue({ code: "custom", path: ["label"], message: "Invite by email or by link, not both." });
  });

/** ACCESS-5: an owner changes what a person the trip is shared with may do. */
export const invitationRoleSchema = z.object({ role: memberRole }).strict();

/** The token from an invitation link's fragment. Its format is checked by the service, which answers with one generic error. */
export const invitationStageSchema = z.object({ token: z.string().max(200) }).strict();

/** THEME-3: PATCH /api/account/theme saves the signed-in person's chosen theme. */
export const accountThemeSchema = z
  .object({ theme: z.enum(THEMES, { message: "Choose Paper, Instrument or Archipelago." }) })
  .strict();

const optionalDayNoteText = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes("\u0000"), { message: "Remove unsupported control characters." })
    .trim()
    .max(max, { message: `Keep it to ${max} characters or fewer.` })
    .nullable()
    .optional()
    .transform((v) => (v == null || v === "" ? null : v));

/** PLAN-7: PUT /api/trips/{tripId}/days/{date} saves or clears a day's optional headline and note. */
export const dayNoteInputSchema = z
  .object({
    title: optionalDayNoteText(120),
    note: optionalDayNoteText(2000),
  })
  .strict();
export type DayNoteInput = z.infer<typeof dayNoteInputSchema>;

/** PREP-1: checklist category and item schemas. */
export const checklistCategorySchema = z.enum(CHECKLIST_CATEGORIES);

export const checklistItemInputSchema = z
  .object({
    category: checklistCategorySchema.default("other"),
    label: requiredNoNulText(200, "Add a checklist item."),
    note: optionalNoNulText(500),
  })
  .strict();
export type ChecklistItemInput = z.infer<typeof checklistItemInputSchema>;

export const checklistBatchCreateSchema = z
  .object({
    items: z
      .array(checklistItemInputSchema)
      .min(1, { message: "Add at least one item." })
      .max(40, { message: "Add at most 40 items at once." }),
  })
  .strict();

export const checklistCreateSchema = z.union([checklistBatchCreateSchema, checklistItemInputSchema]);
export type ChecklistCreateInput = z.infer<typeof checklistCreateSchema>;

export const checklistPatchSchema = z
  .object({
    category: checklistCategorySchema.optional(),
    label: requiredNoNulText(200, "Add a checklist item.").optional(),
    note: patchOptionalNoNulText(500),
    packed: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.category !== undefined ||
      v.label !== undefined ||
      v.note !== undefined ||
      v.packed !== undefined ||
      v.sortOrder !== undefined,
    { message: "Specify at least one field to update." },
  );
export type ChecklistPatchInput = z.infer<typeof checklistPatchSchema>;

/** IDEA-1, IDEA-2: candidate non-flight shortlist schemas. */
export const ideaTypeSchema = z.enum(IDEA_TYPES);

const estimatedPriceSchema = z.object({ amount: paidAmount, currency }).strict().nullable();

export const ideaCreateSchema = z
  .object({
    type: ideaTypeSchema.default("activity"),
    title: requiredNoNulText(200, "Give the idea a title."),
    location: optionalNoNulText(500),
    notes: optionalNoNulText(5000),
    links: z.array(link).max(20).default([]),
    estimatedPrice: estimatedPriceSchema.optional().transform((v) => v ?? null),
  })
  .strict();
export type IdeaCreateInput = z.infer<typeof ideaCreateSchema>;

export const ideaPatchSchema = z
  .object({
    type: ideaTypeSchema.optional(),
    title: requiredNoNulText(200, "Give the idea a title.").optional(),
    location: patchOptionalNoNulText(500),
    notes: patchOptionalNoNulText(5000),
    links: z.array(link).max(20).optional(),
    estimatedPrice: estimatedPriceSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.type !== undefined ||
      v.title !== undefined ||
      v.location !== undefined ||
      v.notes !== undefined ||
      v.links !== undefined ||
      v.estimatedPrice !== undefined,
    { message: "Specify at least one field to update." },
  );
export type IdeaPatchInput = z.infer<typeof ideaPatchSchema>;

export const ideaPromoteSchema = z
  .object({
    localDate: dateStr.nullable().optional(),
    localTime: timeStr.nullable().optional(),
    durationMinutes: z.number().int().min(1).max(20160).nullable().optional(),
    bookingStatus: z.enum(["not_required", "needs_booking", "booked"]).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.localTime && !val.localDate) {
      ctx.addIssue({ code: "custom", path: ["localTime"], message: "A time needs a date." });
    }
  });
export type IdeaPromoteInput = z.infer<typeof ideaPromoteSchema>;

/** IDEA-4: POST /api/trips/{tripId}/ideas/{ideaId}/star toggles or sets a member's star on a saved idea. */
export const ideaStarSchema = z.object({ starred: z.boolean().optional() }).strict();
export type IdeaStarInput = z.infer<typeof ideaStarSchema>;

/** DASH-9: POST /api/trips/{tripId}/duplicate-places creates a clean new trip from non-flight places. */
export const duplicatePlacesInputSchema = z
  .object({
    title: requiredNoNulText(120, "Give the trip a name."),
    destination: requiredNoNulText(160, "Add a main destination."),
    startDate: dateStr,
    endDate: dateStr,
    timeZone: zone,
    destinationMode: z.enum(["ideas", "itinerary"]).default("ideas"),
    includeIdeas: z.boolean().default(true),
    includeNotes: z.boolean().default(false),
  })
  .strict()
  .refine(startsBeforeEnd, startsBeforeEndIssue)
  .refine(tripLengthOk, tripLengthIssue);
export type DuplicatePlacesInput = z.infer<typeof duplicatePlacesInputSchema>;

/** BOOK-5: PATCH /api/account/preferences updates opt-in booking reminders. */
export const accountPreferencesPatchSchema = z
  .object({
    bookingRemindersEnabled: z.boolean().optional(),
    reminderLeadDays: z
      .union([z.literal(1), z.literal(3), z.literal(7)], { message: "Choose 1, 3, or 7 days." })
      .optional(),
  })
  .strict()
  .refine((v) => v.bookingRemindersEnabled !== undefined || v.reminderLeadDays !== undefined, {
    message: "Specify at least one preference to update.",
  });
export type AccountPreferencesPatch = z.infer<typeof accountPreferencesPatchSchema>;

/** BUDGET-10: PUT /api/trips/{tripId}/exchange-rates saves one or more manual display FX rates. */
export const exchangeRatesPutSchema = z
  .object({
    rates: z
      .array(
        z
          .object({
            fromCurrency: currency,
            toCurrency: currency,
            rate: z.string().trim().refine(isPositiveRate, "Enter a positive rate with up to 10 decimal places."),
          })
          .strict(),
      )
      .min(1, { message: "Add at least one exchange rate." })
      .max(30, { message: "Save at most 30 exchange rates at once." }),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < val.rates.length; i++) {
      const entry = val.rates[i]!;
      if (entry.fromCurrency === entry.toCurrency) {
        ctx.addIssue({
          code: "custom",
          path: ["rates", i, "fromCurrency"],
          message: "Choose two different currencies.",
        });
      }
      const key = `${entry.fromCurrency}->${entry.toCurrency}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["rates", i, "fromCurrency"],
          message: "List each currency pair once.",
        });
      }
      seen.add(key);
    }
  });
export type ExchangeRatesPutInput = z.infer<typeof exchangeRatesPutSchema>;

/** BUDGET-10: POST /api/trips/{tripId}/exchange-rates/refresh fetches privacy-safe reference rates. */
export const exchangeRatesRefreshSchema = z
  .object({
    currencies: z.array(currency).max(30).optional(),
    overwriteManual: z.boolean().optional(),
  })
  .strict();
export type ExchangeRatesRefreshInput = z.infer<typeof exchangeRatesRefreshSchema>;

/** M13: standalone trip expense schemas. */
export const expenseCategorySchema = z.enum(EXPENSE_CATEGORIES);

export const createExpenseSchema = z
  .object({
    title: requiredNoNulText(160, "Give the expense a title."),
    category: expenseCategorySchema,
    amount: paidAmount,
    currency,
    expenseDate: dateStr,
    paidByUserId: z.string().uuid().nullable().optional(),
    notes: optionalNoNulText(500),
  })
  .strict();
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

export const updateExpenseSchema = z
  .object({
    title: requiredNoNulText(160, "Give the expense a title.").optional(),
    category: expenseCategorySchema.optional(),
    amount: paidAmount.optional(),
    currency: currency.optional(),
    expenseDate: dateStr.optional(),
    paidByUserId: z.string().uuid().nullable().optional(),
    notes: patchOptionalNoNulText(500),
  })
  .strict()
  .refine(
    (v) =>
      v.title !== undefined ||
      v.category !== undefined ||
      v.amount !== undefined ||
      v.currency !== undefined ||
      v.expenseDate !== undefined ||
      v.paidByUserId !== undefined ||
      v.notes !== undefined,
    { message: "Specify at least one field to update." },
  );
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;

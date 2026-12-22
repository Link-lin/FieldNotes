import { z } from "zod";
import { aiProposedItemSchema, chatMessageInputSchema, MAX_INITIAL_ITEMS, MAX_INITIAL_MESSAGES } from "./ai-chat";
import { CHECKLIST_CATEGORIES, EXPENSE_CATEGORIES, IDEA_TYPES, ITEM_OUTCOMES, type FieldError } from "./dto";
import { ITEM_FIELDS, TRIP_FIELDS } from "./fields";
import { MAX_URL_LENGTH } from "./map-links";
import { isPositiveRate } from "./money";
import * as p from "./schema-primitives";
import { THEMES } from "./theme";
import { isDate, MAX_TRIP_DAYS, withinTripLength } from "./time";

export const moneySchema = p.moneySchema;
const choice = z.enum(["earlier", "later"]).nullable();

/** A trip is at most MAX_TRIP_DAYS long; invalid or reversed dates are reported by their own rules. */
export const tripLengthOk = (t: { startDate: string; endDate: string }) =>
  !isDate(t.startDate) || !isDate(t.endDate) || t.startDate > t.endDate || withinTripLength(t.startDate, t.endDate);
export const tripLengthIssue = { path: ["endDate"], message: `A trip can be at most ${MAX_TRIP_DAYS} days long.` };

const tripShape = {
  title: z.string().trim().min(1, { message: "Give the trip a name." }).max(120),
  destination: z.string().trim().min(1, { message: "Add a main destination." }).max(160),
  startDate: p.dateStr,
  endDate: p.dateStr,
  timeZone: p.zone,
  budget: moneySchema.nullable(),
};
const atlasPoint = p
  .strictObj({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
  .nullable();
const withTripDateRules = <S extends z.ZodType<{ startDate: string; endDate: string }>>(schema: S) =>
  schema
    .refine((t) => t.startDate <= t.endDate, { path: ["endDate"], message: "The trip can't end before it starts." })
    .refine(tripLengthOk, tripLengthIssue);

export const createTripSchema = withTripDateRules(
  p.strictObj({
    ...tripShape,
    initialItems: z.array(aiProposedItemSchema).max(MAX_INITIAL_ITEMS).optional(),
    initialMessages: z.array(chatMessageInputSchema).max(MAX_INITIAL_MESSAGES).optional(),
    clearSavedDraft: z.boolean().optional(),
  }),
);
export const tripInputSchema = createTripSchema;
export type CreateTripInput = z.infer<typeof createTripSchema>;

export const tripPatchSchema = withTripDateRules(
  p.strictObj({
    ...tripShape,
    expectedVersion: z.number().int().min(1),
    atlasLocation: atlasPoint.optional(),
    confirmTimeZoneImpact: z.boolean().optional(),
    timeDisambiguationByItem: z.record(z.string().uuid(), z.enum(["earlier", "later"])).optional(),
  }),
);
export const tripFieldsSchema = withTripDateRules(p.strictObj({ ...tripShape, atlasLocation: atlasPoint }));

const someFields = <K extends string>(keys: readonly K[]) =>
  z
    .object(Object.fromEntries(keys.map((k) => [k, z.unknown()])) as Record<K, z.ZodUnknown>)
    .partial()
    .strict();
const fieldSaveRules = <S extends z.ZodType<{ changes: object; base: object }>>(schema: S) =>
  schema
    .refine((b) => Object.keys(b.changes).length > 0, { path: ["changes"], message: "Nothing to save." })
    .refine((b) => Object.keys(b.changes).every((k) => k in b.base), {
      path: ["base"],
      message: "Send the value each changed field had when the edit began.",
    });

export const tripFieldsPatchSchema = fieldSaveRules(
  p.strictObj({
    changes: someFields(TRIP_FIELDS),
    base: someFields(TRIP_FIELDS),
    confirmTimeZoneImpact: z.boolean().optional(),
    timeDisambiguationByItem: z.record(z.string().uuid(), z.enum(["earlier", "later"])).optional(),
  }),
);
export type TripFieldsPatch = z.infer<typeof tripFieldsPatchSchema>;

export const tripDeleteSchema = p.strictObj({ confirm: z.literal(true), expectedVersion: z.number().int().min(1) });
export const coverRemoveSchema = p.strictObj({ base: z.string().regex(/^([0-9a-f]{16})?$/) });

const priceSchema = p
  .strictObj({ amount: p.amount, currency: p.currency, label: z.enum(["estimate", "quote"]) })
  .nullable();
export const paidPriceSchema = p
  .strictObj({
    amount: p.paidAmount,
    currency: p.currency,
    paidDate: p.dateStr,
    paidByUserId: z.string().uuid().nullable().optional(),
  })
  .nullable();

const common = {
  title: z.string().trim().min(1, { message: "Describe what it is." }).max(200),
  location: p.optionalText(500),
  notes: p.optionalText(5000),
  links: z.array(p.linkSchema).max(20),
  mapUrl: p.optionalText(MAX_URL_LENGTH),
  bookingStatus: z.enum(["not_required", "needs_booking", "booked"]),
  bookingDueDate: p.dateStr.nullable(),
  plannedPrice: priceSchema,
  paidPrice: paidPriceSchema.optional().transform((v) => v ?? null),
  confirmationRef: p.optionalNoNulText(80),
};
const endpoint = p.strictObj({
  airportCode: p.airportCode.nullable(),
  localDateTime: p.localDateTime.nullable(),
  timeZone: p.zone.nullable(),
  timeDisambiguation: choice,
});

export const itemInputSchema = z
  .discriminatedUnion("type", [
    p.strictObj({
      type: z.literal("flight"),
      plannedDepartureDate: p.dateStr.nullable(),
      airline: p.optionalText(120),
      flightNumber: p.optionalText(24),
      departure: endpoint,
      arrival: endpoint,
      ...common,
    }),
    p.strictObj({
      type: z.enum(["lodging", "transport", "meal", "activity", "other"]),
      localDate: p.dateStr.nullable(),
      localTime: p.timeStr.nullable(),
      timeZone: p.zone.nullable(),
      timeDisambiguation: choice,
      durationMinutes: z.number().int().min(1).max(20160).nullable(),
      ...common,
    }),
  ])
  .superRefine((item, ctx) => {
    if (item.bookingDueDate && item.bookingStatus !== "needs_booking")
      p.issue(ctx, ["bookingDueDate"], "A book-by date is only for events that need booking.");
    if (item.type === "flight") {
      if (item.bookingStatus === "not_required")
        p.issue(ctx, ["bookingStatus"], "A flight either needs booking or is booked.");
      for (const side of ["departure", "arrival"] as const) {
        const e = item[side];
        if (e.localDateTime && !e.timeZone) p.issue(ctx, [side, "timeZone"], "Add the airport's time zone.");
        if (e.timeDisambiguation && !e.localDateTime)
          p.issue(ctx, [side, "timeDisambiguation"], "Only for a repeated local time.");
        if (item.bookingStatus === "booked") {
          for (const k of ["airportCode", "localDateTime", "timeZone"] as const)
            if (!e[k]) p.issue(ctx, [side, k], "Required to mark the flight booked.");
        }
      }
      if (item.plannedDepartureDate && item.departure.localDateTime)
        p.issue(ctx, ["plannedDepartureDate"], "Use either a planned date or the exact departure time.");
    } else {
      if (item.localTime && !item.localDate) p.issue(ctx, ["localTime"], "A time needs a date.");
      if (item.timeDisambiguation && !item.localTime)
        p.issue(ctx, ["timeDisambiguation"], "Only for a repeated local time.");
    }
  });
export type TripInput = z.infer<typeof tripInputSchema>;
export type TripPatch = z.infer<typeof tripPatchSchema>;

/**
 * TRIP-13: a create made on a device names itself with a UUID, so sending it twice makes one. Takes the id off and
 * checks the rest with `schema`.
 */
export const withDeviceId = <S extends z.ZodType>(schema: S) =>
  z.unknown().transform((raw, ctx): z.output<S> & { id?: string } => {
    const { id, ...rest } = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as { id?: unknown };
    const parsedId = z.string().uuid().toLowerCase().optional().safeParse(id);
    const parsed = schema.safeParse(rest);
    for (const issue of parsed.error?.issues ?? []) ctx.addIssue(issue as never);
    for (const issue of parsedId.error?.issues ?? []) ctx.addIssue({ ...issue, path: ["id"] } as never);
    if (!parsed.success || !parsedId.success) return z.NEVER;
    return { ...(parsed.data as object), ...(parsedId.data && { id: parsedId.data }) } as never;
  });
export type ItemInput = z.infer<typeof itemInputSchema>;
export type ItemCreate = ItemInput & { id?: string };

export const itemPatchSchema = p.strictObj({
  item: itemInputSchema,
  expectedVersion: z.number().int().min(1),
  confirmTypeChange: z.boolean().optional(),
  confirmPrice: z.boolean().optional(),
});
export const itemFieldsPatchSchema = fieldSaveRules(
  p.strictObj({
    changes: someFields(ITEM_FIELDS),
    base: someFields(ITEM_FIELDS),
    confirmTypeChange: z.boolean().optional(),
    confirmPrice: z.boolean().optional(),
  }),
);
export type ItemFieldsPatch = z.infer<typeof itemFieldsPatchSchema>;

export const itemNotesSchema = p.strictObj({
  notes: p.optionalText(5000),
  expectedVersion: z.number().int().min(1),
  baseNotes: z.string().max(5000).nullable().optional(),
});
export const versionSchema = p.strictObj({ expectedVersion: z.number().int().min(1) });
export const itemReviewSchema = p.strictObj({
  items: z
    .array(p.strictObj({ id: z.string().uuid(), expectedVersion: z.number().int().min(1) }))
    .min(1)
    .max(250)
    .refine((list) => new Set(list.map((i) => i.id)).size === list.length, { message: "List each event once." }),
  reviewed: z.boolean(),
});
export type ItemReview = z.infer<typeof itemReviewSchema>;

const START_KEYS = ["localDate", "localTime"] as const;
const startFields = { localDate: p.dateStr.nullable().optional(), localTime: p.timeStr.nullable().optional() };
const outcomeValue = z.enum(ITEM_OUTCOMES).nullable();
/** PLAN-11: move, skip or finish several events of a day in one step; every change lands or none does. */
export const replanSchema = p.strictObj({
  changes: z
    .array(
      p
        .strictObj({
          id: z.string().uuid().toLowerCase(),
          expected: p.strictObj({ ...startFields, outcome: outcomeValue }),
          ...startFields,
          timeDisambiguation: choice.optional(),
          outcome: outcomeValue.optional(),
        })
        .refine((c) => c.outcome !== undefined || START_KEYS.some((k) => c[k] !== undefined), {
          message: "Nothing to change.",
        })
        .refine((c) => START_KEYS.every((k) => c[k] === undefined || c.expected[k] !== undefined), {
          message: "Say what the event's start was before this change.",
          path: ["expected"],
        }),
    )
    .min(1)
    .max(100)
    .refine((list) => new Set(list.map((c) => c.id)).size === list.length, { message: "List each event once." }),
});
export type ReplanInput = z.infer<typeof replanSchema>;

const bookingConfRef = p.patchOptionalNoNulText(80).optional();
export const itemBookingSchema = p
  .strictObj({
    bookingStatus: z.enum(["needs_booking", "booked"]),
    bookingDueDate: p.dateStr.nullable(),
    expectedVersion: z.number().int().min(1),
    confirmationRef: bookingConfRef,
    plannedPrice: p
      .strictObj({ amount: p.amount, currency: p.currency, label: z.enum(["estimate", "quote"]).optional() })
      .nullable()
      .optional(),
    recordPaid: z.boolean().optional(),
    paidByUserId: z.string().uuid().nullable().optional(),
    restoreSnapshot: p
      .strictObj({
        confirmationRef: bookingConfRef,
        plannedPrice: priceSchema,
        priceSource: z.enum(["ai", "owner"]).nullable().optional(),
        paidPrice: paidPriceSchema,
      })
      .optional(),
  })
  .superRefine((b, ctx) => {
    if (b.bookingDueDate && b.bookingStatus !== "needs_booking")
      p.issue(ctx, ["bookingDueDate"], "A book-by date is only for events that need booking.");
    if (b.bookingStatus !== "booked") {
      const msgs: Array<[keyof typeof b, string]> = [
        ["confirmationRef", "Confirmation number can only be set when marking an event booked."],
        ["plannedPrice", "Price can only be confirmed when marking an event booked."],
        ["recordPaid", "Payment can only be recorded when marking an event booked."],
        ["paidByUserId", "Payment can only be recorded when marking an event booked."],
      ];
      for (const [k, m] of msgs) if (b[k] !== undefined) p.issue(ctx, [k], m);
    } else {
      if (b.paidByUserId !== undefined && b.recordPaid !== true)
        p.issue(ctx, ["paidByUserId"], "Select record paid when setting who paid.");
      if (b.restoreSnapshot !== undefined)
        p.issue(ctx, ["restoreSnapshot"], "restoreSnapshot is only valid when restoring to needs_booking.");
    }
  });
export type ItemBookingInput = z.infer<typeof itemBookingSchema>;

export const toFieldErrors = (error: z.ZodError): FieldError[] =>
  error.issues.map((i) => ({
    path: i.path
      .map((x) => (typeof x === "number" ? `[${x}]` : String(x)))
      .join(".")
      .replace(/\.\[/g, "["),
    code: i.code === "custom" ? "invalid" : i.code,
    message: i.message,
  }));

export const timeZonePreviewSchema = p.strictObj({ timeZone: p.zone, expectedVersion: z.number().int().min(1) });
const tripDecision = z.discriminatedUnion("action", [
  p.strictObj({ tripId: z.string().uuid(), action: z.literal("keep") }),
  p.strictObj({ tripId: z.string().uuid(), action: z.literal("delete") }),
  p.strictObj({ tripId: z.string().uuid(), action: z.literal("transfer"), personId: z.string().uuid() }),
]);

export const accountDeleteSchema = p
  .strictObj({ confirm: z.literal("DELETE"), trips: z.array(tripDecision).max(200).default([]) })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.trips.forEach((d, i) => {
      if (seen.has(d.tripId)) p.issue(ctx, ["trips", i, "tripId"], "Choose one thing for each trip.");
      seen.add(d.tripId);
    });
  });

const memberRole = z.enum(["viewer", "editor", "owner"], { message: "Choose viewer, editor or owner." });
export const invitationCreateSchema = p
  .strictObj({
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
  .superRefine((v, ctx) => {
    if (v.email === undefined && v.label === undefined)
      p.issue(ctx, ["email"], "Enter the email address of the person you want to invite.");
    if (v.email !== undefined && v.label !== undefined)
      p.issue(ctx, ["label"], "Invite by email or by link, not both.");
  });

export const invitationRoleSchema = p.strictObj({ role: memberRole });
export const invitationStageSchema = p.strictObj({ token: z.string().max(200) });
export const accountThemeSchema = p.strictObj({
  theme: z.enum(THEMES, { message: "Choose Paper, Instrument or Archipelago." }),
});
export const dayNoteInputSchema = p.strictObj({ title: p.optionalNoNulText(120), note: p.optionalNoNulText(2000) });
export type DayNoteInput = z.infer<typeof dayNoteInputSchema>;

export const checklistCategorySchema = z.enum(CHECKLIST_CATEGORIES);
export const checklistItemInputSchema = p.strictObj({
  category: checklistCategorySchema.default("other"),
  label: p.requiredNoNulText(200, "Add a checklist item."),
  note: p.optionalNoNulText(500),
});
export type ChecklistItemInput = z.infer<typeof checklistItemInputSchema>;
export const checklistBatchCreateSchema = p.strictObj({
  items: z
    .array(checklistItemInputSchema)
    .min(1, { message: "Add at least one item." })
    .max(40, { message: "Add at most 40 items at once." }),
});
export const checklistCreateSchema = z.union([checklistBatchCreateSchema, checklistItemInputSchema]);
export type ChecklistCreateInput = z.infer<typeof checklistCreateSchema>;

export const checklistPatchSchema = p.atLeastOne(
  p.strictObj({
    category: checklistCategorySchema.optional(),
    label: p.requiredNoNulText(200, "Add a checklist item.").optional(),
    note: p.patchOptionalNoNulText(500),
    packed: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  }),
  ["category", "label", "note", "packed", "sortOrder"],
);
export type ChecklistPatchInput = z.infer<typeof checklistPatchSchema>;

export const ideaTypeSchema = z.enum(IDEA_TYPES);
const estimatedPriceSchema = p.strictObj({ amount: p.paidAmount, currency: p.currency }).nullable();
export const ideaCreateSchema = p.strictObj({
  type: ideaTypeSchema.default("activity"),
  title: p.requiredNoNulText(200, "Give the idea a title."),
  location: p.optionalNoNulText(500),
  notes: p.optionalNoNulText(5000),
  links: z.array(p.linkSchema).max(20).default([]),
  estimatedPrice: estimatedPriceSchema.optional().transform((v) => v ?? null),
});
export type IdeaCreateInput = z.infer<typeof ideaCreateSchema>;

export const ideaPatchSchema = p.atLeastOne(
  p.strictObj({
    type: ideaTypeSchema.optional(),
    title: p.requiredNoNulText(200, "Give the idea a title.").optional(),
    location: p.patchOptionalNoNulText(500),
    notes: p.patchOptionalNoNulText(5000),
    links: z.array(p.linkSchema).max(20).optional(),
    estimatedPrice: estimatedPriceSchema.optional(),
  }),
  ["type", "title", "location", "notes", "links", "estimatedPrice"],
);
export type IdeaPatchInput = z.infer<typeof ideaPatchSchema>;

export const ideaPromoteSchema = p
  .strictObj({
    localDate: p.dateStr.nullable().optional(),
    localTime: p.timeStr.nullable().optional(),
    durationMinutes: z.number().int().min(1).max(20160).nullable().optional(),
    bookingStatus: z.enum(["not_required", "needs_booking", "booked"]).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.localTime && !v.localDate) p.issue(ctx, ["localTime"], "A time needs a date.");
  });
export type IdeaPromoteInput = z.infer<typeof ideaPromoteSchema>;
export const ideaStarSchema = p.strictObj({ starred: z.boolean().optional() });
export type IdeaStarInput = z.infer<typeof ideaStarSchema>;

export const duplicatePlacesInputSchema = withTripDateRules(
  p.strictObj({
    title: p.requiredNoNulText(120, "Give the trip a name."),
    destination: p.requiredNoNulText(160, "Add a main destination."),
    startDate: p.dateStr,
    endDate: p.dateStr,
    timeZone: p.zone,
    destinationMode: z.enum(["ideas", "itinerary"]).default("ideas"),
    includeIdeas: z.boolean().default(true),
    includeNotes: z.boolean().default(false),
  }),
);
export type DuplicatePlacesInput = z.infer<typeof duplicatePlacesInputSchema>;

export const accountPreferencesPatchSchema = p.atLeastOne(
  p.strictObj({
    bookingRemindersEnabled: z.boolean().optional(),
    reminderLeadDays: z
      .union([z.literal(1), z.literal(3), z.literal(7)], { message: "Choose 1, 3, or 7 days." })
      .optional(),
  }),
  ["bookingRemindersEnabled", "reminderLeadDays"],
);
export type AccountPreferencesPatch = z.infer<typeof accountPreferencesPatchSchema>;

export const exchangeRatesPutSchema = p
  .strictObj({
    rates: z
      .array(
        p.strictObj({
          fromCurrency: p.currency,
          toCurrency: p.currency,
          rate: z.string().trim().refine(isPositiveRate, "Enter a positive rate with up to 10 decimal places."),
        }),
      )
      .min(1, { message: "Add at least one exchange rate." })
      .max(30, { message: "Save at most 30 exchange rates at once." }),
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.rates.forEach((entry, i) => {
      if (entry.fromCurrency === entry.toCurrency)
        p.issue(ctx, ["rates", i, "fromCurrency"], "Choose two different currencies.");
      const key = `${entry.fromCurrency}->${entry.toCurrency}`;
      if (seen.has(key)) p.issue(ctx, ["rates", i, "fromCurrency"], "List each currency pair once.");
      seen.add(key);
    });
  });
export type ExchangeRatesPutInput = z.infer<typeof exchangeRatesPutSchema>;

export const exchangeRatesRefreshSchema = p.strictObj({
  currencies: z.array(p.currency).max(30).optional(),
  overwriteManual: z.boolean().optional(),
});
export type ExchangeRatesRefreshInput = z.infer<typeof exchangeRatesRefreshSchema>;

export const expenseCategorySchema = z.enum(EXPENSE_CATEGORIES);
const expenseBase = {
  amount: p.paidAmount,
  currency: p.currency,
  expenseDate: p.dateStr,
  paidByUserId: z.string().uuid().nullable().optional(),
};
export const createExpenseSchema = p.strictObj({
  title: p.requiredNoNulText(160, "Give the expense a title."),
  category: expenseCategorySchema,
  ...expenseBase,
  notes: p.optionalNoNulText(500),
});
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

export const updateExpenseSchema = p.atLeastOne(
  p.strictObj({
    title: p.requiredNoNulText(160, "Give the expense a title.").optional(),
    category: expenseCategorySchema.optional(),
    amount: p.paidAmount.optional(),
    currency: p.currency.optional(),
    expenseDate: p.dateStr.optional(),
    paidByUserId: z.string().uuid().nullable().optional(),
    notes: p.patchOptionalNoNulText(500),
  }),
  ["title", "category", "amount", "currency", "expenseDate", "paidByUserId", "notes"],
);
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;

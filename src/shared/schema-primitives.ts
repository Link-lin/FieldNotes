import { z } from "zod";
import { isCurrencyCode } from "./currencies";
import { MAX_URL_LENGTH, parseWebUrl } from "./map-links";
import { AMOUNT_PATTERN, PAID_AMOUNT_PATTERN } from "./money";
import { canonicalTimeZone, isDate, isLocalDateTime, isTime, isTimeZone } from "./time";

if (typeof window !== "undefined") z.config({ jitless: true });

export const noNul = (v: string) => !v.includes("\u0000");
export const NO_NUL_MSG = { message: "Remove unsupported control characters." };
export const issue = (ctx: z.RefinementCtx, path: (string | number)[], message: string) =>
  ctx.addIssue({ code: "custom", path, message });
export const strictObj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
export const atLeastOne = <S extends z.ZodTypeAny>(schema: S, keys: readonly string[]) =>
  schema.refine((v) => keys.some((k) => (v as Record<string, unknown>)[k] !== undefined), {
    message: "Specify at least one field to update.",
  });

export const dateStr = z.string().refine(isDate, { message: "Use a real date (YYYY-MM-DD)." });
export const timeStr = z.string().refine(isTime, { message: "Use a 24-hour time (HH:MM)." });
export const localDateTime = z
  .string()
  .refine(isLocalDateTime, { message: "Use a local date and time (YYYY-MM-DDTHH:MM)." });
export const zone = z
  .string()
  .max(100)
  .refine(isTimeZone, { message: "Choose a valid time zone." })
  .transform(canonicalTimeZone);
export const currency = z.string().refine(isCurrencyCode, { message: "Choose a real currency code, like USD." });
export const amount = z.string().regex(AMOUNT_PATTERN, { message: "Use zero or more, with up to 4 decimals." });
export const paidAmount = z
  .string()
  .regex(PAID_AMOUNT_PATTERN, { message: "Use zero or more, with up to 2 decimals." });
export const airportCode = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{3,4}$/, { message: "Use a three- or four-character airport code." }));

export const nullableOpt = <T extends z.ZodTypeAny>(schema: T) =>
  schema
    .nullable()
    .optional()
    .transform((v) => v ?? null);
export const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .transform((v) => (v === null || v.trim() === "" ? null : v.trim()));
export const optionalTextOpt = (max: number) => nullableOpt(optionalText(max));

const noNulTrimmed = (max: number) =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .max(max, { message: `Keep it to ${max} characters or fewer.` });

export const requiredNoNulText = (max: number, emptyMessage = "This field is required.") =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .min(1, { message: emptyMessage })
    .max(max, {
      message: `Keep it to ${max} characters or fewer.`,
    });

export const optionalNoNulText = (max: number) =>
  noNulTrimmed(max)
    .nullable()
    .optional()
    .transform((v) => (v == null || v === "" ? null : v));

export const patchOptionalNoNulText = (max: number) =>
  noNulTrimmed(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : v));

export const moneySchema = strictObj({ amount, currency });
export const paidMoneySchema = strictObj({ amount: paidAmount, currency });

export const linkSchema = strictObj({
  label: requiredNoNulText(80, "Add a link label."),
  url: z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .max(MAX_URL_LENGTH)
    .refine((u) => parseWebUrl(u) !== null, { message: "Use an http or https link." }),
});

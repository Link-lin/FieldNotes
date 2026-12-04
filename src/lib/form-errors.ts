"use client";

import type { FieldError } from "@/shared/dto";
import { focusById } from "@/lib/dom";

export function fieldError(errors: readonly FieldError[], path: string): string | undefined {
  return errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;
}

export function fieldAria(errors: readonly FieldError[], prefix: string, path: string) {
  return fieldError(errors, path)
    ? ({ "aria-invalid": true as const, "aria-describedby": `${prefix}${path}-err` } as const)
    : {};
}

export function focusFirstFieldError(errors: readonly FieldError[], prefix: string, fallbackId?: string): void {
  const first = errors[0]?.path.split(".")[0];
  focusById(first ? `${prefix}${first}` : (fallbackId ?? `${prefix}form-error`));
}

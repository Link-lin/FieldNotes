"use client";

import { useState } from "react";
import type { ApiResult } from "@/lib/api";

export function useBusyAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<ApiResult<T>>): Promise<T | null> {
    if (busy) return null;
    setError(null);
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      setError(res.fields[0]?.message ?? res.message);
      return null;
    }
    return res.data;
  }

  return { busy, error, setError, run };
}

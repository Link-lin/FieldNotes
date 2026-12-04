"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiResult } from "@/lib/api";
import { updateUrlParams } from "@/lib/dom";
import type { GmailBannerStatus } from "@/shared/dto";

const GMAIL_BANNER_MSG: Record<GmailBannerStatus, string> = {
  connected: "Gmail connected. Ready to scan bookings.",
  cancelled: "Gmail connection was cancelled.",
  error: "Couldn’t connect Gmail. Try again from Settings.",
};

export function useGmailBannerToast(
  banner: GmailBannerStatus | null,
  toast: (opts: { message: string; quiet?: boolean }) => void,
) {
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!banner || handled.current === banner) return;
    handled.current = banner;
    toast({ message: GMAIL_BANNER_MSG[banner], quiet: true });
    updateUrlParams((p) => p.delete("gmail"));
  }, [banner, toast]);
}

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

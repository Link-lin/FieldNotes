import { parseTheme, type Theme } from "@/shared/theme";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useClientValue } from "@/lib/client-value";

export function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

export function getOnlineSnapshot(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
}

export function canUseWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    return gl !== null;
  } catch {
    return false;
  }
}

export function readActiveTheme(): Theme {
  if (typeof document === "undefined") return "instrument";
  return parseTheme(document.documentElement.getAttribute("data-theme")) ?? "instrument";
}

export function useVectorMapStatus() {
  const online = useOnline();
  const mounted = useClientValue(() => true, false);
  const webglReady = useClientValue(canUseWebGL, false);
  const [tileFailed, setTileFailed] = useState(false);

  useEffect(() => {
    const recover = () => setTileFailed(false);
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, []);

  const onTileFailed = useCallback(() => setTileFailed(true), []);
  return { online, mounted, canVector: online && webglReady && !tileFailed, onTileFailed };
}

import { parseTheme, type Theme } from "@/shared/theme";

import { useCallback, useState } from "react";
import { useClientValue } from "@/lib/client-value";
import { useOnline } from "@/lib/connection";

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

  // Coming back online is a reason to try the tiles again.
  const [wasOnline, setWasOnline] = useState(online);
  if (wasOnline !== online) {
    setWasOnline(online);
    if (online) setTileFailed(false);
  }

  const onTileFailed = useCallback(() => setTileFailed(true), []);
  return { online, mounted, canVector: webglReady && !tileFailed, onTileFailed };
}

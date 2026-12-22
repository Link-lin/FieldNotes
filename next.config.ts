import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  // TRIP-13: a page fetch that fails for want of a network waits and tries again instead of loading the page anew,
  // which would lose what is being typed.
  experimental: { useOffline: true },
  // `BUILD_STANDALONE=1 npm run build` produces a self-contained server in .next/standalone
  // (used for container deployment and for the local browser checks).
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
};

export default config;

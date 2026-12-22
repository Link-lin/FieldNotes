/** TRIP-13: the caches this app keeps. public/sw.js, which can't import, uses the same names. */
export const CACHE = { static: "fn-static-v2", private: "fn-private-v2", tiles: "fn-tiles-v2" } as const;

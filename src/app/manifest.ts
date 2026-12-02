import type { MetadataRoute } from "next";

/** TRIP-13: installable PWA web manifest for offline read-only trip access. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Field Notes",
    short_name: "Field Notes",
    description: "Private multi-trip planner with itineraries, maps, and offline read-only access.",
    start_url: "/",
    display: "standalone",
    background_color: "#ecece8",
    theme_color: "#161614",
    icons: [
      { src: "/icon.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png", purpose: "any" },
    ],
  };
}

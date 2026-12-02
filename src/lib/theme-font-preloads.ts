import archivoLatin from "@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2";
import bricolageLatin from "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2";
import ibmPlexMono400Latin from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2";
import ibmPlexMono500Latin from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2";
import sourceSerif700Latin from "@fontsource/source-serif-4/files/source-serif-4-latin-700-normal.woff2";
import type { Theme } from "@/shared/theme";

/**
 * Self-hosted @fontsource latin woff2 URLs for the active theme's display and body/label faces,
 * emitted as <link rel="preload"> by the server root layout so cold loads fetch them at high
 * priority without downloading fonts for inactive themes.
 */
export const THEME_FONT_PRELOADS: Record<Theme, readonly string[]> = {
  paper: [sourceSerif700Latin, ibmPlexMono400Latin, ibmPlexMono500Latin],
  instrument: [archivoLatin],
  archipelago: [bricolageLatin],
};

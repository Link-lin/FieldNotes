import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildThemeMapStyle,
  DEFAULT_VECTOR_GLYPHS_URL,
  DEFAULT_VECTOR_TILE_URL,
  vectorMapTransformRequest,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/mapStyles";
import type { Theme } from "@/shared/theme";

const ALLOWED_FONTS = new Set(["Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"]);
const ALLOWED_SOURCE_LAYERS = new Set([
  "aerodrome_label",
  "aeroway",
  "boundary",
  "building",
  "housenumber",
  "landcover",
  "landuse",
  "mountain_peak",
  "park",
  "place",
  "poi",
  "transportation",
  "transportation_name",
  "water",
  "water_name",
  "waterway",
]);

afterEach(() => vi.unstubAllEnvs());

describe("VectorDayMap theme styles and privacy transform", () => {
  it.each(["paper", "instrument", "archipelago"] satisfies Theme[])(
    "builds a valid MapLibre v8 style for %s using only verified OpenFreeMap fonts and layers",
    (theme) => {
      const style = buildThemeMapStyle(theme);
      expect(style.version).toBe(8);
      expect(style.glyphs).toBe(DEFAULT_VECTOR_GLYPHS_URL);
      expect(style.sources.openmaptiles).toEqual({
        type: "vector",
        url: DEFAULT_VECTOR_TILE_URL,
      });
      expect(style.sources.route).toMatchObject({ type: "geojson" });

      const layerIds = new Set<string>();
      for (const layer of style.layers) {
        expect(layerIds.has(layer.id)).toBe(false);
        layerIds.add(layer.id);

        if ("source" in layer && layer.source === "openmaptiles" && "source-layer" in layer && layer["source-layer"]) {
          expect(ALLOWED_SOURCE_LAYERS.has(layer["source-layer"])).toBe(true);
        }
        if ("layout" in layer && layer.layout && "text-font" in layer.layout) {
          const fonts = layer.layout["text-font"];
          expect(Array.isArray(fonts)).toBe(true);
          for (const f of fonts as string[]) {
            expect(ALLOWED_FONTS.has(f)).toBe(true);
          }
        }
      }

      expect(layerIds.has("route-line")).toBe(true);
      expect(layerIds.has("water")).toBe(true);
      expect(layerIds.has("water-shoreline")).toBe(true);
      expect(layerIds.has("building")).toBe(true);
      expect(layerIds.has("road-major")).toBe(true);
      expect(layerIds.has("place-city")).toBe(true);
    },
  );

  it("uses distinct theme palettes for Paper, Instrument, and Archipelago", () => {
    const paper = buildThemeMapStyle("paper");
    const instrument = buildThemeMapStyle("instrument");
    const archipelago = buildThemeMapStyle("archipelago");

    const paintOf = (style: ReturnType<typeof buildThemeMapStyle>, id: string) =>
      (style.layers.find((l) => l.id === id) as { paint?: Record<string, unknown> } | undefined)?.paint;

    expect(paintOf(paper, "background")?.["background-color"]).toBe("#F4EBD3");
    expect(paintOf(instrument, "background")?.["background-color"]).toBe("#ECECE8");
    expect(paintOf(archipelago, "background")?.["background-color"]).toBe("#F3DFA6");

    expect(paintOf(paper, "water")?.["fill-color"]).toBe("#EAF3F4");
    expect(paintOf(instrument, "water")?.["fill-color"]).toBe("#FFFFFF");
    expect(paintOf(archipelago, "water")?.["fill-color"]).toBe("#6CC4D3");

    expect(paintOf(paper, "route-line")?.["line-color"]).toBe("#3A3026");
    expect(paintOf(instrument, "route-line")?.["line-color"]).toBe("#FF5A1F");
    expect(paintOf(archipelago, "route-line")?.["line-color"]).toBe("#FF7A5C");
    expect(paintOf(archipelago, "route-casing")?.["line-color"]).toBe("#1F2340");
  });

  it("honors NEXT_PUBLIC_VECTOR_TILE_URL and NEXT_PUBLIC_VECTOR_GLYPHS_URL overrides", () => {
    vi.stubEnv("NEXT_PUBLIC_VECTOR_TILE_URL", "https://tiles.example.com/planet");
    vi.stubEnv("NEXT_PUBLIC_VECTOR_GLYPHS_URL", "https://tiles.example.com/fonts/{fontstack}/{range}.pbf");
    const style = buildThemeMapStyle("instrument");
    expect(style.sources.openmaptiles).toEqual({
      type: "vector",
      url: "https://tiles.example.com/planet",
    });
    expect(style.glyphs).toBe("https://tiles.example.com/fonts/{fontstack}/{range}.pbf");
  });

  it("enforces credentials: omit on external tile and glyph requests (ATLAS-7)", () => {
    expect(vectorMapTransformRequest("https://tiles.openfreemap.org/planet")).toEqual({
      url: "https://tiles.openfreemap.org/planet",
      credentials: "omit",
    });
    expect(vectorMapTransformRequest("https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf")).toEqual({
      url: "https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf",
      credentials: "omit",
    });
  });
});

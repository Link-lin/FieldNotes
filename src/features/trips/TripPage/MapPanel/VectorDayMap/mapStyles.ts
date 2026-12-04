import type { LayerSpecification, RequestParameters, RequestTransformFunction, StyleSpecification } from "maplibre-gl";
import type { Theme } from "@/shared/theme";

export const DEFAULT_VECTOR_TILE_URL = "https://tiles.openfreemap.org/planet";
export const DEFAULT_VECTOR_GLYPHS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

/**
 * ATLAS-7 privacy invariant: all external tile, TileJSON, and glyph requests omit
 * credentials/cookies so zero session data ever leaves the browser to the tile host.
 */
export const vectorMapTransformRequest: RequestTransformFunction = (url) => {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      if (typeof window === "undefined" || parsed.origin !== window.location.origin) {
        return { url: parsed.toString(), credentials: "omit" as RequestParameters["credentials"] };
      }
    }
  } catch {
    // Fall back to default request parameters.
  }
  return { url };
};

type MapPalette = {
  land: string;
  landSubtle: string;
  park: string;
  wood: string;
  water: string;
  waterDeep: string;
  shoreline: string;
  shorelineWidth: number;
  boundary: string;
  building: string;
  buildingOutline: string;
  roadMinor: string;
  roadMinorCasing: string;
  roadMajor: string;
  roadMajorCasing: string;
  roadMinorMinZoom: number;
  roadSecondaryMinZoom: number;
  roadMajorMinZoom: number;
  rail: string;
  railDash: number[];
  aeroway: string;
  labelPrimary: string;
  labelSecondary: string;
  labelHalo: string;
  waterLabel: string;
  routeLine: string;
  routeWidth: number;
  routeDash?: number[];
  routeCasing?: string;
  routeCasingWidth?: number;
  flightArc: string;
};

const PALETTES: Record<Theme, MapPalette> = {
  paper: {
    land: "#F4EBD3",
    landSubtle: "#EFE4C7",
    park: "#DDE6D6",
    wood: "#D4DFCB",
    water: "#DCECEE",
    waterDeep: "#BBD4DA",
    shoreline: "#9C8B68",
    shorelineWidth: 1.4,
    boundary: "#B8AA8E",
    building: "#EDE1C5",
    buildingOutline: "#D8CBB0",
    roadMinor: "#FFFDF6",
    roadMinorCasing: "#D8CBB0",
    roadMajor: "#F8DACD",
    roadMajorCasing: "#CDBE96",
    roadMinorMinZoom: 12,
    roadSecondaryMinZoom: 9,
    roadMajorMinZoom: 6,
    rail: "#8E8066",
    railDash: [3, 3],
    aeroway: "#E4D9BF",
    labelPrimary: "#3A3026",
    labelSecondary: "#675C4C",
    labelHalo: "#F4EBD3",
    waterLabel: "#465B62",
    routeLine: "#3A3026",
    routeWidth: 2.5,
    routeDash: [3, 2.5],
    flightArc: "#23414B",
  },
  instrument: {
    land: "#ECECE8",
    landSubtle: "#E6E6E1",
    park: "#E1E6E1",
    wood: "#D7DFD7",
    water: "#FFFFFF",
    waterDeep: "#E4E4DF",
    shoreline: "#B5B5AE",
    shorelineWidth: 1,
    boundary: "#9A9A92",
    building: "#E2E2DC",
    buildingOutline: "#D0D0C8",
    roadMinor: "#FFFFFF",
    roadMinorCasing: "#C4C4BD",
    roadMajor: "#FFFFFF",
    roadMajorCasing: "#B5B5AE",
    roadMinorMinZoom: 12,
    roadSecondaryMinZoom: 9,
    roadMajorMinZoom: 6,
    rail: "#84847E",
    railDash: [4, 3],
    aeroway: "#DCDCD6",
    labelPrimary: "#161614",
    labelSecondary: "#4A4A45",
    labelHalo: "#FFFFFF",
    waterLabel: "#63635E",
    routeLine: "#FF5A1F",
    routeWidth: 2.5,
    routeCasing: "#161614",
    routeCasingWidth: 4.5,
    flightArc: "#4A4A45",
  },
  archipelago: {
    land: "#F3DFA6",
    landSubtle: "#F5E5B4",
    park: "#8FCFC0",
    wood: "#6CBF7E",
    water: "#6CC4D3",
    waterDeep: "#2E8FA6",
    shoreline: "#1F2340",
    shorelineWidth: 1.8,
    boundary: "#3F4560",
    building: "#FFFDF8",
    buildingOutline: "#C9DCD8",
    roadMinor: "#FFFDF8",
    roadMinorCasing: "#1F2340",
    roadMajor: "#FFFDF8",
    roadMajorCasing: "#1F2340",
    roadMinorMinZoom: 12.5,
    roadSecondaryMinZoom: 10,
    roadMajorMinZoom: 7,
    rail: "#3F4560",
    railDash: [1.5, 3],
    aeroway: "#E8D5A0",
    labelPrimary: "#1F2340",
    labelSecondary: "#2E3550",
    labelHalo: "#FFFDF8",
    waterLabel: "#1F2340",
    routeLine: "#FF7A5C",
    routeWidth: 2.6,
    routeDash: [2, 2],
    routeCasing: "#1F2340",
    routeCasingWidth: 4.5,
    flightArc: "#1F2340",
  },
};

function validHttpUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function resolvedTileUrl(override?: string): string {
  return validHttpUrl(override) ?? validHttpUrl(process.env.NEXT_PUBLIC_VECTOR_TILE_URL) ?? DEFAULT_VECTOR_TILE_URL;
}

function resolvedGlyphsUrl(override?: string): string {
  return validHttpUrl(override) ?? validHttpUrl(process.env.NEXT_PUBLIC_VECTOR_GLYPHS_URL) ?? DEFAULT_VECTOR_GLYPHS_URL;
}

/**
 * Generates an OpenMapTiles StyleSpecification matched strictly to the active account theme
 * (`paper` | `instrument` | `archipelago`), referencing only verified OpenFreeMap Noto Sans fonts.
 */
export function buildThemeMapStyle(
  theme: Theme,
  options?: { tileJsonUrl?: string; glyphsUrl?: string },
): StyleSpecification {
  const p = PALETTES[theme];
  const tileJsonUrl = resolvedTileUrl(options?.tileJsonUrl);
  const glyphsUrl = resolvedGlyphsUrl(options?.glyphsUrl);

  const layers: LayerSpecification[] = [
    {
      id: "background",
      type: "background",
      paint: { "background-color": p.land },
    },
    {
      id: "landuse-urban",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landuse",
      minzoom: 10,
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["residential", "commercial", "industrial", "retail", "hospital", "school"]],
      ],
      paint: { "fill-color": p.landSubtle, "fill-opacity": 0.7 },
    },
    {
      id: "landcover-grass",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landcover",
      filter: ["in", ["get", "class"], ["literal", ["grass", "farmland", "wetland"]]],
      paint: { "fill-color": p.park, "fill-opacity": 0.6 },
    },
    {
      id: "landcover-wood",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landcover",
      filter: ["==", ["get", "class"], "wood"],
      paint: { "fill-color": p.wood, "fill-opacity": 0.75 },
    },
    {
      id: "park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "park",
      paint: { "fill-color": p.park, "fill-opacity": 0.75 },
    },
    {
      id: "landuse-park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landuse",
      filter: ["in", ["get", "class"], ["literal", ["park", "cemetery", "pitch", "playground"]]],
      paint: { "fill-color": p.park, "fill-opacity": 0.75 },
    },
    {
      id: "water",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: { "fill-color": p.water },
    },
    {
      id: "waterway",
      type: "line",
      source: "openmaptiles",
      "source-layer": "waterway",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.waterDeep,
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.7, 14, 2.5],
      },
    },
    {
      id: "water-shoreline",
      type: "line",
      source: "openmaptiles",
      "source-layer": "water",
      filter: ["!=", ["get", "intermittent"], 1],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.shoreline,
        "line-width": p.shorelineWidth,
      },
    },
    {
      id: "aeroway-area",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "aeroway",
      minzoom: 11,
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": p.aeroway, "fill-opacity": 0.85 },
    },
    {
      id: "aeroway-runway",
      type: "line",
      source: "openmaptiles",
      "source-layer": "aeroway",
      minzoom: 10,
      filter: ["==", ["geometry-type"], "LineString"],
      paint: {
        "line-color": p.aeroway,
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2, 15, 10],
      },
    },
    {
      id: "boundary-country",
      type: "line",
      source: "openmaptiles",
      "source-layer": "boundary",
      filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
      paint: {
        "line-color": p.boundary,
        "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.8, 10, 1.8],
        "line-opacity": 0.8,
      },
    },
    {
      id: "boundary-state",
      type: "line",
      source: "openmaptiles",
      "source-layer": "boundary",
      minzoom: 4,
      filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      paint: {
        "line-color": p.boundary,
        "line-width": 0.8,
        "line-dasharray": [3, 3],
        "line-opacity": 0.55,
      },
    },
    {
      id: "building",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 14,
      paint: {
        "fill-color": p.building,
        "fill-outline-color": p.buildingOutline,
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0.45, 15.5, 0.92],
      },
    },
    {
      id: "road-path",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: 14,
      filter: ["in", ["get", "class"], ["literal", ["path", "track"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMinorCasing,
        "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.8, 17, 1.8],
        "line-dasharray": [2, 2],
        "line-opacity": 0.75,
      },
    },
    {
      id: "road-minor-casing",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadMinorMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["minor", "service"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMinorCasing,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.5, 16, 7.2],
      },
    },
    {
      id: "road-secondary-casing",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadSecondaryMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["secondary", "tertiary"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMinorCasing,
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.4, 16, 10],
      },
    },
    {
      id: "road-major-casing",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadMajorMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMajorCasing,
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.3, 16, 13],
      },
    },
    {
      id: "road-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadMinorMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["minor", "service"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMinor,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.9, 16, 5.5],
      },
    },
    {
      id: "road-secondary",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadSecondaryMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["secondary", "tertiary"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMinor,
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.9, 16, 8],
      },
    },
    {
      id: "road-major",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: p.roadMajorMinZoom,
      filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.roadMajor,
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.8, 16, 10.5],
      },
    },
    {
      id: "rail",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      minzoom: 10,
      filter: ["in", ["get", "class"], ["literal", ["rail", "transit"]]],
      paint: {
        "line-color": p.rail,
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 15, 1.8],
        "line-dasharray": p.railDash,
      },
    },
    {
      id: "flight-arc-line",
      type: "line",
      source: "flight-arc",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.flightArc,
        "line-width": 2,
        "line-dasharray": [5, 4],
        "line-opacity": 0.72,
      },
    },
    ...(p.routeCasing
      ? [
          {
            id: "route-casing",
            type: "line",
            source: "route",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": p.routeCasing,
              "line-width": [
                "case",
                ["boolean", ["get", "highlighted"], false],
                (p.routeCasingWidth ?? p.routeWidth + 2) + 2.5,
                p.routeCasingWidth ?? p.routeWidth + 2,
              ],
              "line-opacity": [
                "case",
                ["boolean", ["get", "highlighted"], false],
                1,
                ["boolean", ["get", "dimmed"], false],
                0.35,
                ["boolean", ["get", "interDay"], false],
                0.78,
                0.9,
              ],
            },
          } satisfies LayerSpecification,
        ]
      : []),
    {
      id: "route-line",
      type: "line",
      source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": p.routeLine,
        "line-width": ["case", ["boolean", ["get", "highlighted"], false], p.routeWidth + 2.2, p.routeWidth],
        ...(p.routeDash ? { "line-dasharray": p.routeDash } : {}),
        "line-opacity": [
          "case",
          ["boolean", ["get", "highlighted"], false],
          1,
          ["boolean", ["get", "dimmed"], false],
          0.4,
          ["boolean", ["get", "interDay"], false],
          0.78,
          0.95,
        ],
      },
    },
    {
      id: "water-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "water_name",
      minzoom: 3,
      layout: {
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Italic"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 3, 10, 12, 13],
        "text-letter-spacing": 0.12,
      },
      paint: {
        "text-color": p.waterLabel,
        "text-halo-color": p.water,
        "text-halo-width": 1.4,
        "text-opacity": 0.95,
      },
    },
    {
      id: "road-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "transportation_name",
      minzoom: 12,
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 16, 12],
        "text-max-angle": 30,
      },
      paint: {
        "text-color": p.labelSecondary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.6,
      },
    },
    {
      id: "aerodrome-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "aerodrome_label",
      minzoom: 10,
      layout: {
        "text-field": ["coalesce", ["get", "iata"], ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 11,
      },
      paint: {
        "text-color": p.labelSecondary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.5,
      },
    },
    {
      id: "place-neighborhood",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 11,
      filter: ["in", ["get", "class"], ["literal", ["suburb", "neighbourhood", "quarter"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10.5, 15, 12.5],
        "text-transform": "uppercase",
        "text-letter-spacing": 0.08,
      },
      paint: {
        "text-color": p.labelSecondary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.5,
      },
    },
    {
      id: "place-town",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 8,
      filter: ["in", ["get", "class"], ["literal", ["town", "village", "hamlet", "island"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 8, 11, 14, 14],
      },
      paint: {
        "text-color": p.labelPrimary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.6,
      },
    },
    {
      id: "place-city",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 3,
      filter: ["==", ["get", "class"], "city"],
      layout: {
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 3, 11, 10, 15, 14, 18],
      },
      paint: {
        "text-color": p.labelPrimary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.8,
      },
    },
    {
      id: "place-country",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      maxzoom: 7,
      filter: ["in", ["get", "class"], ["literal", ["country", "state"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 2, 10, 6, 13],
        "text-transform": "uppercase",
        "text-letter-spacing": 0.1,
      },
      paint: {
        "text-color": p.labelSecondary,
        "text-halo-color": p.labelHalo,
        "text-halo-width": 1.6,
      },
    },
  ];

  return {
    version: 8,
    name: `field-notes-${theme}`,
    glyphs: glyphsUrl,
    sources: {
      openmaptiles: {
        type: "vector",
        url: tileJsonUrl,
      },
      route: {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
      "flight-arc": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
    },
    layers,
  };
}

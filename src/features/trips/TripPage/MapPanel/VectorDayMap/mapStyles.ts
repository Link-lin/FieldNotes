import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  RequestParameters,
  RequestTransformFunction,
  StyleSpecification,
} from "maplibre-gl";
import type { Theme } from "@/shared/theme";

export const DEFAULT_VECTOR_TILE_URL = "https://tiles.openfreemap.org/planet";
export const DEFAULT_VECTOR_GLYPHS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

/** ATLAS-7 privacy invariant: external tile/TileJSON/glyph fetches omit credentials/cookies. */
export const vectorMapTransformRequest: RequestTransformFunction = (url) => {
  try {
    const u = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (typeof window === "undefined" || u.origin !== window.location.origin)
    )
      return { url: u.toString(), credentials: "omit" as RequestParameters["credentials"] };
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
  const s = raw?.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? s : null;
  } catch {
    return null;
  }
}

const pickUrl = (a: string | undefined, b: string | undefined, d: string) => validHttpUrl(a) ?? validHttpUrl(b) ?? d;
const ROUND = { "line-cap": "round", "line-join": "round" } as const;
const NAME_EN: ExpressionSpecification = ["coalesce", ["get", "name:en"], ["get", "name"]];
const inCls = (...cs: string[]) => ["in", ["get", "class"], ["literal", cs]] as FilterSpecification;
const interp = (...args: number[]) => ["interpolate", ["linear"], ["zoom"], ...args];
const emptyGeo = () => ({ type: "geojson" as const, data: { type: "FeatureCollection" as const, features: [] } });

const fill = (
  id: string,
  sl: string,
  color: string,
  opacity?: number,
  filter?: FilterSpecification,
  minzoom?: number,
) =>
  ({
    id,
    type: "fill",
    source: "openmaptiles",
    "source-layer": sl,
    ...(minzoom !== undefined ? { minzoom } : {}),
    ...(filter ? { filter } : {}),
    paint: { "fill-color": color, ...(opacity !== undefined ? { "fill-opacity": opacity } : {}) },
  }) as LayerSpecification;

const line = (id: string, sl: string, paint: Record<string, unknown>, extra?: Record<string, unknown>) =>
  ({ id, type: "line", source: "openmaptiles", "source-layer": sl, paint, ...extra }) as LayerSpecification;

const road = (id: string, minzoom: number, cs: string[], color: string, w: [number, number, number, number]) =>
  line(
    id,
    "transportation",
    { "line-color": color, "line-width": interp(...w) },
    { minzoom, filter: inCls(...cs), layout: ROUND },
  );

const sym = (
  id: string,
  sl: string,
  layout: Record<string, unknown>,
  color: string,
  haloColor: string,
  haloWidth: number,
  extra?: Record<string, unknown>,
  paintExtra?: Record<string, unknown>,
) =>
  ({
    id,
    type: "symbol",
    source: "openmaptiles",
    "source-layer": sl,
    layout,
    paint: { "text-color": color, "text-halo-color": haloColor, "text-halo-width": haloWidth, ...paintExtra },
    ...extra,
  }) as LayerSpecification;

const routeOp = (base: number, dimmed = 0.4): ExpressionSpecification => [
  "case",
  ["boolean", ["get", "highlighted"], false],
  1,
  ["boolean", ["get", "dimmed"], false],
  dimmed,
  ["boolean", ["get", "interDay"], false],
  0.78,
  base,
];

/** Generates an OpenMapTiles StyleSpecification matched strictly to the active account theme. */
export function buildThemeMapStyle(
  theme: Theme,
  options?: { tileJsonUrl?: string; glyphsUrl?: string },
): StyleSpecification {
  const p = PALETTES[theme];
  const tileJsonUrl = pickUrl(options?.tileJsonUrl, process.env.NEXT_PUBLIC_VECTOR_TILE_URL, DEFAULT_VECTOR_TILE_URL);
  const glyphsUrl = pickUrl(options?.glyphsUrl, process.env.NEXT_PUBLIC_VECTOR_GLYPHS_URL, DEFAULT_VECTOR_GLYPHS_URL);

  const layers: LayerSpecification[] = [
    { id: "background", type: "background", paint: { "background-color": p.land } },
    fill(
      "landuse-urban",
      "landuse",
      p.landSubtle,
      0.7,
      inCls("residential", "commercial", "industrial", "retail", "hospital", "school"),
      10,
    ),
    fill("landcover-grass", "landcover", p.park, 0.6, inCls("grass", "farmland", "wetland")),
    fill("landcover-wood", "landcover", p.wood, 0.75, ["==", ["get", "class"], "wood"]),
    fill("park", "park", p.park, 0.75),
    fill("landuse-park", "landuse", p.park, 0.75, inCls("park", "cemetery", "pitch", "playground")),
    fill("water", "water", p.water),
    line(
      "waterway",
      "waterway",
      { "line-color": p.waterDeep, "line-width": interp(6, 0.7, 14, 2.5) },
      { layout: ROUND },
    ),
    line(
      "water-shoreline",
      "water",
      { "line-color": p.shoreline, "line-width": p.shorelineWidth },
      { filter: ["!=", ["get", "intermittent"], 1], layout: ROUND },
    ),
    fill("aeroway-area", "aeroway", p.aeroway, 0.85, ["==", ["geometry-type"], "Polygon"], 11),
    line(
      "aeroway-runway",
      "aeroway",
      { "line-color": p.aeroway, "line-width": interp(10, 2, 15, 10) },
      { minzoom: 10, filter: ["==", ["geometry-type"], "LineString"] },
    ),
    line(
      "boundary-country",
      "boundary",
      { "line-color": p.boundary, "line-width": interp(2, 0.8, 10, 1.8), "line-opacity": 0.8 },
      { filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]] },
    ),
    line(
      "boundary-state",
      "boundary",
      { "line-color": p.boundary, "line-width": 0.8, "line-dasharray": [3, 3], "line-opacity": 0.55 },
      { minzoom: 4, filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]] },
    ),
    {
      id: "building",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 14,
      paint: {
        "fill-color": p.building,
        "fill-outline-color": p.buildingOutline,
        "fill-opacity": interp(14, 0.45, 15.5, 0.92) as ExpressionSpecification,
      },
    },
    line(
      "road-path",
      "transportation",
      {
        "line-color": p.roadMinorCasing,
        "line-width": interp(14, 0.8, 17, 1.8),
        "line-dasharray": [2, 2],
        "line-opacity": 0.75,
      },
      { minzoom: 14, filter: inCls("path", "track"), layout: ROUND },
    ),
    road("road-minor-casing", p.roadMinorMinZoom, ["minor", "service"], p.roadMinorCasing, [12, 1.5, 16, 7.2]),
    road(
      "road-secondary-casing",
      p.roadSecondaryMinZoom,
      ["secondary", "tertiary"],
      p.roadMinorCasing,
      [9, 1.4, 16, 10],
    ),
    road(
      "road-major-casing",
      p.roadMajorMinZoom,
      ["motorway", "trunk", "primary"],
      p.roadMajorCasing,
      [6, 1.3, 16, 13],
    ),
    road("road-minor", p.roadMinorMinZoom, ["minor", "service"], p.roadMinor, [12, 0.9, 16, 5.5]),
    road("road-secondary", p.roadSecondaryMinZoom, ["secondary", "tertiary"], p.roadMinor, [9, 0.9, 16, 8]),
    road("road-major", p.roadMajorMinZoom, ["motorway", "trunk", "primary"], p.roadMajor, [6, 0.8, 16, 10.5]),
    line(
      "rail",
      "transportation",
      { "line-color": p.rail, "line-width": interp(10, 0.8, 15, 1.8), "line-dasharray": p.railDash },
      { minzoom: 10, filter: inCls("rail", "transit") },
    ),
    {
      id: "flight-arc-line",
      type: "line",
      source: "flight-arc",
      layout: ROUND,
      paint: { "line-color": p.flightArc, "line-width": 2, "line-dasharray": [5, 4], "line-opacity": 0.72 },
    },
    ...(p.routeCasing
      ? [
          {
            id: "route-casing",
            type: "line",
            source: "route",
            layout: ROUND,
            paint: {
              "line-color": p.routeCasing,
              "line-width": [
                "case",
                ["boolean", ["get", "highlighted"], false],
                (p.routeCasingWidth ?? p.routeWidth + 2) + 2.5,
                p.routeCasingWidth ?? p.routeWidth + 2,
              ],
              "line-opacity": routeOp(0.9, 0.35),
            },
          } satisfies LayerSpecification,
        ]
      : []),
    {
      id: "route-line",
      type: "line",
      source: "route",
      layout: ROUND,
      paint: {
        "line-color": p.routeLine,
        "line-width": ["case", ["boolean", ["get", "highlighted"], false], p.routeWidth + 2.2, p.routeWidth],
        ...(p.routeDash ? { "line-dasharray": p.routeDash } : {}),
        "line-opacity": routeOp(0.95),
      },
    },
    sym(
      "water-label",
      "water_name",
      {
        "text-field": NAME_EN,
        "text-font": ["Noto Sans Italic"],
        "text-size": interp(3, 10, 12, 13),
        "text-letter-spacing": 0.12,
      },
      p.waterLabel,
      p.water,
      1.4,
      { minzoom: 3 },
      { "text-opacity": 0.95 },
    ),
    sym(
      "road-label",
      "transportation_name",
      {
        "symbol-placement": "line",
        "text-field": NAME_EN,
        "text-font": ["Noto Sans Regular"],
        "text-size": interp(12, 10, 16, 12),
        "text-max-angle": 30,
      },
      p.labelSecondary,
      p.labelHalo,
      1.6,
      { minzoom: 12 },
    ),
    sym(
      "aerodrome-label",
      "aerodrome_label",
      {
        "text-field": ["coalesce", ["get", "iata"], ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 11,
      },
      p.labelSecondary,
      p.labelHalo,
      1.5,
      { minzoom: 10 },
    ),
    sym(
      "place-neighborhood",
      "place",
      {
        "text-field": NAME_EN,
        "text-font": ["Noto Sans Regular"],
        "text-size": interp(11, 10.5, 15, 12.5),
        "text-transform": "uppercase",
        "text-letter-spacing": 0.08,
      },
      p.labelSecondary,
      p.labelHalo,
      1.5,
      { minzoom: 11, filter: inCls("suburb", "neighbourhood", "quarter") },
    ),
    sym(
      "place-town",
      "place",
      { "text-field": NAME_EN, "text-font": ["Noto Sans Regular"], "text-size": interp(8, 11, 14, 14) },
      p.labelPrimary,
      p.labelHalo,
      1.6,
      { minzoom: 8, filter: inCls("town", "village", "hamlet", "island") },
    ),
    sym(
      "place-city",
      "place",
      { "text-field": NAME_EN, "text-font": ["Noto Sans Bold"], "text-size": interp(3, 11, 10, 15, 14, 18) },
      p.labelPrimary,
      p.labelHalo,
      1.8,
      { minzoom: 3, filter: ["==", ["get", "class"], "city"] },
    ),
    sym(
      "place-country",
      "place",
      {
        "text-field": NAME_EN,
        "text-font": ["Noto Sans Bold"],
        "text-size": interp(2, 10, 6, 13),
        "text-transform": "uppercase",
        "text-letter-spacing": 0.1,
      },
      p.labelSecondary,
      p.labelHalo,
      1.6,
      { maxzoom: 7, filter: inCls("country", "state") },
    ),
  ];

  return {
    version: 8,
    name: `field-notes-${theme}`,
    glyphs: glyphsUrl,
    sources: { openmaptiles: { type: "vector", url: tileJsonUrl }, route: emptyGeo(), "flight-arc": emptyGeo() },
    layers,
  };
}

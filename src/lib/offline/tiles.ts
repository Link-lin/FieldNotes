import type { LatLon } from "@/shared/dto";

/**
 * TRIP-13: which map tiles a saved trip keeps: a few from further out so the whole trip has a map, then street level
 * (10 to 14) around every stop, the tile under each stop before its neighbours, never more than the limit.
 */
export const TILE_ZOOMS = [6, 7, 8, 9, 10, 11, 12, 13, 14] as const;
export const TILE_LIMIT = 400;

export type Tile = { z: number; x: number; y: number };

const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);

export function tileAt({ latitude, longitude }: LatLon, z: number): Tile {
  const n = 2 ** z;
  const lat = (Math.min(Math.max(latitude, -85.05), 85.05) * Math.PI) / 180;
  return {
    z,
    x: clamp(Math.floor(((longitude + 180) / 360) * n), n - 1),
    y: clamp(Math.floor(((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n), n - 1),
  };
}

export function tilesAround(points: readonly LatLon[], limit = TILE_LIMIT): Tile[] {
  const found = new Map<string, Tile>();
  const take = (tile: Tile) => {
    const n = 2 ** tile.z;
    if (found.size >= limit || tile.y < 0 || tile.y >= n) return;
    const wrapped = { ...tile, x: (tile.x + n) % n };
    found.set(`${wrapped.z}/${wrapped.x}/${wrapped.y}`, wrapped);
  };
  for (const z of TILE_ZOOMS) for (const p of points) take(tileAt(p, z));
  for (const z of TILE_ZOOMS)
    for (const p of points) {
      const { x, y } = tileAt(p, z);
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) take({ z, x: x + dx, y: y + dy });
    }
  return [...found.values()];
}

/** The place a tile is kept under, whichever version of the map it came from. */
export const tileKey = ({ z, x, y }: Tile) => `/__tiles__/${z}/${x}/${y}`;

export function tileOfUrl(url: string): Tile | null {
  const m = /\/(\d+)\/(\d+)\/(\d+)\.(?:pbf|mvt)$/.exec(url.split("?")[0]!);
  return m ? { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) } : null;
}

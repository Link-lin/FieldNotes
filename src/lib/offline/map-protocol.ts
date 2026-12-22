import { addProtocol, type RequestParameters, type RequestTransformFunction } from "maplibre-gl";
import { CACHE } from "./caches";
import { tileKey, tileOfUrl } from "./tiles";

/**
 * TRIP-13: the map's requests to the tile host are answered on the main thread, from what was saved first. A service
 * worker is no use here: Safari's doesn't see what the map's own worker fetches.
 */
const SCHEME = "saved-map://";
const TILEJSON_PATIENCE = 5000;

async function answer({ url, type }: RequestParameters, abort: AbortController) {
  const target = url.slice(SCHEME.length);
  const cache = "caches" in window ? await caches.open(CACHE.tiles) : null;
  const tile = tileOfUrl(target);
  const saved = () => cache?.match(tile ? tileKey(tile) : target, { ignoreVary: true });
  // The list of tiles changes with the map's version, so the network is asked first; a tile or a font is used as saved.
  const described = type === "json";
  let response = described ? undefined : await saved();
  if (!response) {
    try {
      const signal = described ? AbortSignal.any([abort.signal, AbortSignal.timeout(TILEJSON_PATIENCE)]) : abort.signal;
      response = await fetch(target, { credentials: "omit", signal });
      if (!response.ok) throw new Error(`${response.status} from the map's host`);
    } catch (err) {
      response = described ? await saved() : undefined;
      if (!response) throw err;
    }
  }
  return { data: type === "json" ? await response.json() : await response.arrayBuffer() };
}

let added = false;

export function throughSavedTiles(transform: RequestTransformFunction): RequestTransformFunction {
  if (!added) {
    addProtocol(SCHEME.slice(0, -3), answer);
    added = true;
  }
  return (url, resourceType) => {
    const request = transform(url, resourceType) as RequestParameters | undefined;
    // Only what `transform` treats as another host's: the map's files.
    return request && "credentials" in request ? { ...request, url: SCHEME + request.url } : request;
  };
}

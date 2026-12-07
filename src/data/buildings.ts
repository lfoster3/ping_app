// Which building is someone in? Named campus buildings ship with the app
// (src/data/buildings.json, regenerate with `node scripts/fetch-buildings.mjs`);
// anywhere else we ask OpenStreetMap's Overpass API once and cache the answer.

import { distanceToPolygonM, pointInPolygon, type LatLng } from '@/devices/location';
import raw from './buildings.json';

export type Building = {
  id: string;
  /** null for unnamed buildings (most houses). */
  name: string | null;
  poly: [number, number][];
  center: LatLng;
};

/** The last fix outside has to be this close to a building's outline. */
const NEAR_BUILDING_M = 25;

function centerOf(poly: [number, number][]): LatLng {
  const lat = poly.reduce((a, p) => a + p[0], 0) / poly.length;
  const lng = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  return { lat, lng };
}

function toBuilding(id: string, name: string | null, poly: [number, number][]): Building {
  return { id, name, poly, center: centerOf(poly) };
}

const BUNDLED: Building[] = (raw as { id: string; name: string; poly: [number, number][] }[]).map((b) =>
  toBuilding(b.id, b.name, b.poly),
);

/** The building containing `p`, else the closest one within NEAR_BUILDING_M. */
function pick(p: LatLng, candidates: Building[]): Building | null {
  let best: { b: Building; d: number } | null = null;
  for (const b of candidates) {
    if (pointInPolygon(p, b.poly)) return b;
    const d = distanceToPolygonM(p, b.poly);
    if (d <= NEAR_BUILDING_M && (!best || d < best.d)) best = { b, d };
  }
  return best?.b ?? null;
}

export const bundledBuildingAt = (p: LatLng) => pick(p, BUNDLED);

/** The campus building `p` is strictly inside, if any. */
export const bundledBuildingContaining = (p: LatLng) => BUNDLED.find((b) => pointInPolygon(p, b.poly)) ?? null;

/** Public Overpass servers; the first one that answers wins. */
const OVERPASS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const cache = new Map<string, Building | null>();

async function overpassBuildingsNear(p: LatLng): Promise<Building[]> {
  const query = `[out:json][timeout:10];way["building"](around:${NEAR_BUILDING_M},${p.lat},${p.lng});out geom;`;
  for (const url of OVERPASS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: ctrl.signal,
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        elements: { id: number; tags?: { name?: string }; geometry?: { lat: number; lon: number }[] }[];
      };
      return json.elements
        .filter((e) => (e.geometry?.length ?? 0) >= 3)
        .map((e) => toBuilding(`osm-${e.id}`, e.tags?.name ?? null, e.geometry!.map((g) => [g.lat, g.lon])));
    } catch {
      // try the next server
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Building lookup unavailable');
}

/**
 * The building someone most likely walked into from `p` (their last fix
 * outside), or null if there's no building there — e.g. they lost signal
 * in a tunnel or under heavy tree cover.
 */
export async function lookupBuilding(p: LatLng): Promise<Building | null> {
  const local = bundledBuildingAt(p);
  if (local) return local;
  const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  if (cache.has(key)) return cache.get(key)!;
  try {
    const found = pick(p, await overpassBuildingsNear(p));
    cache.set(key, found);
    return found;
  } catch {
    return null; // offline: show "GPS signal lost" instead of a building
  }
}

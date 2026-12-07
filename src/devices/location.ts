// GPS feed contract. The simulated feed implements it today; the real band /
// backend feed will implement the same interface, so only FamilyProvider
// needs to change when it lands.

/** How often each member's position is refreshed. */
export const GPS_INTERVAL_MS = 10_000;

/** Accuracy we're aiming for from the band's GPS, in metres. Worse fixes are flagged in the UI. */
export const GPS_TARGET_ACCURACY_M = 3;

export type LatLng = { lat: number; lng: number };

export type LocationFix = {
  lat: number;
  lng: number;
  /** Radius of uncertainty in metres. */
  accuracyM: number;
  /** Metres per second; 0 when stationary. */
  speedMps: number;
  at: number;
};

export type LocationSource = 'gps' | 'simulated';

/**
 * One GPS reading attempt. `fix` is null when the receiver couldn't get a
 * position (indoors, no sky view) — those attempts matter: they're how we
 * notice someone walked into a building.
 */
export type GpsSample = {
  fix: LocationFix | null;
  /** Satellites in view, when the receiver reports it. */
  sats?: number;
  at: number;
};

export interface LocationFeed {
  readonly source: LocationSource;
  /** Calls onSample once per member every GPS_INTERVAL_MS until stop(). */
  start(onSample: (memberId: string, sample: GpsSample) => void): void;
  stop(): void;
  /**
   * The app tells the band when someone is indoors so it can stop reading
   * GPS every GPS_INTERVAL_MS and only check occasionally for sky again.
   */
  setIndoor?(memberId: string, indoor: boolean): void;
}

/** Great-circle distance in metres. */
export function distanceM(a: LatLng, b: LatLng) {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Shortest distance in metres from a point to a polygon's edge (0 when inside). */
export function distanceToPolygonM(p: LatLng, poly: [number, number][]) {
  if (pointInPolygon(p, poly)) return 0;
  // Local flat projection in metres — fine at building scale.
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110_574;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [aLat, aLng] = poly[i];
    const [bLat, bLng] = poly[(i + 1) % poly.length];
    const ax = (aLng - p.lng) * kx, ay = (aLat - p.lat) * ky;
    const bx = (bLng - p.lng) * kx, by = (bLat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** Ray casting; polygon is [lat, lng] pairs. */
export function pointInPolygon({ lat, lng }: LatLng, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

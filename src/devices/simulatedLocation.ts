import { bundledBuildingContaining } from '@/data/buildings';
import { places } from '@/data/mock';
import { INDOOR_POLL_MS } from './indoor';
import { distanceM, GPS_INTERVAL_MS, GPS_TARGET_ACCURACY_M, type GpsSample, type LatLng, type LocationFeed } from './location';

/**
 * Dummy GPS until the bands report real positions. Every GPS_INTERVAL_MS each
 * member gets a reading: some stay put with realistic GPS jitter, others move
 * along a route. Like a real receiver, there's no fix while someone is inside
 * a building (judged against real OpenStreetMap outlines). Shown as
 * "Simulated GPS" in the UI so it's never mistaken for real.
 */


type Script =
  | { kind: 'stay'; at: LatLng }
  /** Loops through the waypoints; `stops` maps a waypoint index to how many ticks to pause there. */
  | { kind: 'route'; waypoints: LatLng[]; speedMps: number; stops?: Record<number, number> };

const at = (id: string) => places.find((p) => p.id === id)!.coords;
const HOME = at('home');
const SCHOOL = at('school');
const PARK = at('park');
const WORK = at('work');

// Walking routes into real buildings, so indoor detection has something to find.
const CUSHING_DOOR = { lat: 41.70005, lng: -86.2367 };
const FITZPATRICK_DOOR = { lat: 41.69915, lng: -86.237 };
const INSIDE_FITZPATRICK = { lat: 41.69945, lng: -86.2371 };

const SCRIPTS: Record<string, Script> = {
  mom: { kind: 'stay', at: HOME },
  // Office is inside Cushing Hall: long stretches at his desk, a short walk outside.
  dad: { kind: 'route', speedMps: 1.3, waypoints: [CUSHING_DOOR, WORK], stops: { 0: 3, 1: 54 } },
  // Hangs out on the quad, then goes to class in Fitzpatrick Hall for a few minutes.
  luke: {
    kind: 'route',
    speedMps: 1.4,
    waypoints: [SCHOOL, FITZPATRICK_DOOR, INSIDE_FITZPATRICK, FITZPATRICK_DOOR],
    stops: { 0: 12, 2: 18 },
  },
  // Jogging laps beside Riverside Park.
  nico: {
    kind: 'route',
    speedMps: 3.2,
    waypoints: [
      { lat: 41.70336, lng: -86.23919 },
      { lat: 41.70426, lng: -86.2371 },
      { lat: 41.7039, lng: -86.23444 },
      { lat: 41.703, lng: -86.23216 },
      { lat: 41.70228, lng: -86.23444 },
      { lat: 41.70246, lng: -86.23748 },
    ],
  },
  // Cycling Home → School → Park → Home, stopping a minute at each.
  pedro: {
    kind: 'route',
    speedMps: 5,
    waypoints: [
      HOME,
      { lat: 41.69786, lng: -86.24395 },
      SCHOOL,
      { lat: 41.7048, lng: -86.23805 },
      PARK,
      { lat: 41.70255, lng: -86.23672 },
    ],
    stops: { 0: 6, 2: 6, 4: 6 },
  },
};

/** A fix within the target accuracy (1.5 m up to the target), to one decimal. */
function fakeAccuracy() {
  return +(1.5 + Math.random() * (GPS_TARGET_ACCURACY_M - 1.5)).toFixed(1);
}

/** Offsets a position by up to `metres` in a random direction. */
function jitter(p: LatLng, metres: number): LatLng {
  const angle = Math.random() * 2 * Math.PI;
  const r = Math.random() * metres;
  return {
    lat: p.lat + (r * Math.cos(angle)) / 111_320,
    lng: p.lng + (r * Math.sin(angle)) / (111_320 * Math.cos((p.lat * Math.PI) / 180)),
  };
}

function lerp(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** What the receiver reports from a true position: nothing usable inside a building. */
function read(truth: LatLng, speedMps: number, at: number): GpsSample {
  if (bundledBuildingContaining(truth)) {
    return { fix: null, sats: Math.floor(Math.random() * 3), at };
  }
  const accuracyM = fakeAccuracy();
  return { fix: { ...jitter(truth, accuracyM), accuracyM, speedMps, at }, sats: 8 + Math.floor(Math.random() * 4), at };
}

/** Returns a function that produces the next reading for one member. */
function walker(script: Script): (at: number) => GpsSample {
  if (script.kind === 'stay') {
    const home = script.at;
    return (at) => read(home, 0, at);
  }

  const pts = script.waypoints;
  const stops = script.stops ?? {};
  const step = script.speedMps * (GPS_INTERVAL_MS / 1000);
  let seg = 0; // moving from pts[seg] to pts[seg + 1]
  let along = 0; // metres travelled on that segment
  let pause = stops[0] ?? 0;
  let first = true;

  return (at) => {
    if (first) {
      first = false;
    } else if (pause > 0) {
      pause -= 1;
    } else {
      let left = step;
      while (left > 0) {
        const a = pts[seg];
        const b = pts[(seg + 1) % pts.length];
        const len = distanceM(a, b);
        if (along + left < len) {
          along += left;
          left = 0;
        } else {
          left -= len - along;
          seg = (seg + 1) % pts.length;
          along = 0;
          if (stops[seg]) {
            pause = stops[seg];
            break;
          }
        }
      }
    }
    const a = pts[seg];
    const b = pts[(seg + 1) % pts.length];
    const len = distanceM(a, b);
    const here = lerp(a, b, len ? along / len : 0);
    const moving = pause === 0;
    return read(here, moving ? +(script.speedMps * (0.85 + Math.random() * 0.3)).toFixed(1) : 0, at);
  };
}

export function createSimulatedLocationFeed(): LocationFeed {
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Members the app says are indoors: only check for sky every INDOOR_POLL_MS. */
  const paused = new Map<string, number>();

  return {
    source: 'simulated',
    start(onSample) {
      clearInterval(timer);
      const walkers = Object.entries(SCRIPTS).map(([id, script]) => [id, walker(script)] as const);
      const tick = () => {
        const at = Date.now();
        for (const [id, next] of walkers) {
          const sample = next(at); // people keep moving whether or not we read
          const lastRead = paused.get(id);
          if (lastRead !== undefined) {
            if (at - lastRead < INDOOR_POLL_MS) continue;
            paused.set(id, at);
          }
          onSample(id, sample);
        }
      };
      tick();
      timer = setInterval(tick, GPS_INTERVAL_MS);
    },
    stop() {
      clearInterval(timer);
    },
    setIndoor(id, indoor) {
      if (!indoor) paused.delete(id);
      else if (!paused.has(id)) paused.set(id, Date.now());
    },
  };
}

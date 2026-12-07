// Indoor detection from GPS reading attempts.
//
// GPS needs a view of the sky, so walking into a building looks the same on
// every receiver: fixes stop (the ESP32 reports `fix:0`) or get very
// inaccurate. We treat that as "went inside", park the person on the building
// they were last seen next to, and stop reading GPS until good fixes come
// back from outside that building.
//
// Pure functions only — the same rules run on the real ESP32 stream (1 Hz)
// and the simulated band (every 10 s), so thresholds are time-based.

import { distanceToPolygonM, type GpsSample, type LocationFix } from './location';

/** Worse than this counts as "no usable fix" (indoor GPS is typically ±20–50 m). */
export const GOOD_FIX_ACCURACY_M = 10;
/** No usable fix for this long after a good one means they went inside. */
export const ENTER_AFTER_MS = 15_000;
/** Usable fixes outside the building for this long means they came out. */
export const EXIT_AFTER_MS = 8_000;
/** How often the band checks for sky while paused indoors. */
export const INDOOR_POLL_MS = 60_000;

export type IndoorTrack = {
  mode: 'outdoor' | 'indoor';
  /** Last usable fix — where they were last seen outside. */
  lastGood: LocationFix | null;
  /** Outdoor: when fixes stopped being usable. */
  badSince: number | null;
  /** Indoor: time of the last usable fix before going in. */
  since: number | null;
  /** Indoor: first usable fix outside the building (confirming they left). */
  goodSince: number | null;
};

export const initialIndoorTrack = (): IndoorTrack => ({
  mode: 'outdoor',
  lastGood: null,
  badSince: null,
  since: null,
  goodSince: null,
});

export const isUsable = (fix: LocationFix | null): fix is LocationFix =>
  fix !== null && fix.accuracyM <= GOOD_FIX_ACCURACY_M;

/** Indoors and not yet seeing sky — the band can stop reading GPS. */
export const isPaused = (t: IndoorTrack) => t.mode === 'indoor' && t.goodSince === null;

/**
 * Advances one member's track by one reading attempt.
 * `building` is the outline they went into, once known: a fix that still
 * lands inside it (GPS through a window) doesn't count as leaving.
 */
export function stepIndoor(
  t: IndoorTrack,
  s: GpsSample,
  building?: [number, number][] | null,
): { track: IndoorTrack; event?: 'entered' | 'exited' } {
  const good = isUsable(s.fix) ? s.fix : null;

  if (t.mode === 'outdoor') {
    if (good) return { track: { ...t, lastGood: good, badSince: null } };
    // We can only say which building if we saw them outside first.
    if (!t.lastGood) return { track: t };
    const badSince = t.badSince ?? s.at;
    if (s.at - t.lastGood.at >= ENTER_AFTER_MS) {
      return {
        track: { ...t, mode: 'indoor', badSince: null, since: t.lastGood.at, goodSince: null },
        event: 'entered',
      };
    }
    return { track: { ...t, badSince } };
  }

  // Indoor.
  const outside = good && (!building || distanceToPolygonM(good, building) > good.accuracyM);
  if (!good || !outside) return { track: { ...t, goodSince: null } };
  const goodSince = t.goodSince ?? s.at;
  if (s.at - goodSince >= EXIT_AFTER_MS) {
    return { track: { ...initialIndoorTrack(), lastGood: good }, event: 'exited' };
  }
  return { track: { ...t, goodSince } };
}

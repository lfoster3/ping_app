import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { HeartRateMonitor, HeartRateReading, MonitorStatus } from '@/devices/heartRate';
import { initialIndoorTrack, isPaused, isUsable, stepIndoor, type IndoorTrack } from '@/devices/indoor';
import { distanceM, pointInPolygon, type GpsSample, type LocationFeed, type LocationFix, type LocationSource } from '@/devices/location';
import { createMonitor } from '@/devices/monitor';
import { createSimulatedLocationFeed } from '@/devices/simulatedLocation';
import { createSimulatedMonitor } from '@/devices/simulated';
import { createSimulatedEsp32Feed, createWebSocketEsp32Feed, type Esp32Feed } from '@/devices/esp32';
import { cloudUnavailableReason, createCloudEsp32Feed } from '@/devices/esp32Cloud';
import { emptyZoneCounts, minutesSince, zoneOf, type ZoneCounts } from './format';
import { DEFAULT_ME_ID, initialAlerts, initialMembers, LOADED_AT, NOW_MIN, nicoProfile, pedroProfile, places } from './mock';
import { lookupBuilding, type Building } from './buildings';
import { baseline, overnightHeart, RESTING_ALERT_BPM } from './pedroHistory';
import type { AlertItem, GpsInfo, LiveSource, Member, Place, SentPing, Visit } from './types';

/** Day chart uses 5-minute buckets so a demo shows a real line quickly. */
const LIVE_SLOT_MIN = 5;
/** How much raw signal the live trace keeps. */
const RECENT_MS = 90_000;
/** No reading for this long while "connected" means the sensor lost contact. */
const STALE_MS = 15_000;

type LiveState = {
  source: LiveSource | null;
  status: MonitorStatus;
  deviceName?: string;
  error?: string;
  latest: HeartRateReading | null;
  recent: { at: number; bpm: number }[];
  /** Today's readings per LIVE_SLOT_MIN bucket. */
  buckets: Record<number, { sum: number; count: number }>;
  zoneCounts: ZoneCounts;
  day: string;
};

const dayKey = (t = Date.now()) => new Date(t).toDateString();
const slotOf = (t: number) => {
  const d = new Date(t);
  return Math.floor((d.getHours() * 60 + d.getMinutes()) / LIVE_SLOT_MIN);
};

const initialLive = (): LiveState => ({
  source: null,
  status: 'idle',
  latest: null,
  recent: [],
  buckets: {},
  zoneCounts: emptyZoneCounts(),
  day: dayKey(),
});

function addReading(prev: LiveState, r: HeartRateReading): LiveState {
  // Start a fresh day of history at midnight.
  const base = prev.day === dayKey(r.at) ? prev : { ...prev, buckets: {}, zoneCounts: emptyZoneCounts(), day: dayKey(r.at) };
  const slot = slotOf(r.at);
  const b = base.buckets[slot] ?? { sum: 0, count: 0 };
  const zone = zoneOf(r.bpm).id;
  return {
    ...base,
    latest: r,
    recent: [...base.recent.filter((s) => r.at - s.at <= RECENT_MS), { at: r.at, bpm: r.bpm }],
    buckets: { ...base.buckets, [slot]: { sum: b.sum + r.bpm, count: b.count + 1 } },
    zoneCounts: { ...base.zoneCounts, [zone]: base.zoneCounts[zone] + 1 },
  };
}

/** Build a history array from live buckets. */
function historyFromBuckets(buckets: LiveState['buckets']): { history: (number | null)[]; first: number } {
  const slots = Object.keys(buckets).map(Number);
  const first = slots.length ? Math.min(...slots) : 0;
  const last = slots.length ? Math.max(...slots) : -1;
  const history: (number | null)[] = [];
  for (let s = first; s <= last; s++) {
    const b = buckets[s];
    history.push(b ? Math.round(b.sum / b.count) : null);
  }
  return { history, first };
}

/** Turns Pedro's BLE stream into a Member the screens can render. */
function buildPedro(live: LiveState, now: number): Member {
  const { latest } = live;
  const stale = !latest || now - latest.at > STALE_MS;
  const label = live.source === 'simulated' ? 'Simulated signal' : live.deviceName ?? 'WHOOP';

  let state: Member['state'] = 'offline';
  let activity = 'WHOOP not connected';
  if (live.status === 'connecting') activity = 'Connecting to WHOOP…';
  else if (live.status === 'reconnecting') activity = 'Reconnecting to WHOOP…';
  else if (live.status === 'error') activity = 'WHOOP connection failed';
  else if (live.status === 'connected' && stale) activity = 'Waiting for heart rate…';
  else if (live.status === 'connected' && latest) {
    activity = `Live · ${label}`;
    state = latest.bpm >= 151 ? 'attention' : latest.bpm > 100 ? 'active' : 'ok';
  } else if (latest) activity = 'WHOOP disconnected';

  // When the watch isn't streaming, fall back to the real overnight trend.
  const resting = baseline(overnightHeart, (r) => r.resting);
  if (state === 'offline' && live.status === 'idle' && resting.delta >= RESTING_ALERT_BPM) {
    state = 'attention';
    activity = `Resting heart rate above usual (${resting.value} vs ${resting.usual})`;
  }

  const { history, first } = historyFromBuckets(live.buckets);

  return {
    ...pedroProfile,
    state,
    activity,
    lastSyncMin: latest ? Math.floor((now - latest.at) / 60000) : Number.POSITIVE_INFINITY,
    heartRate: latest?.bpm ?? null,
    heartRateHistory: history,
    historySlotMin: LIVE_SLOT_MIN,
    historyStartSlot: first,
    battery: null,
    location: null,
    visits: [],
    realHistory: true,
    live: {
      source: live.source,
      status: live.status,
      deviceName: live.deviceName,
      error: live.error,
      recent: live.recent,
      zoneCounts: live.zoneCounts,
    },
  };
}

/** Turns Nico's ESP32 stream into a Member the screens can render. */
function buildNico(live: LiveState, now: number): Member {
  const { latest } = live;
  const stale = !latest || now - latest.at > STALE_MS;
  const label = live.source === 'simulated' ? 'Simulated signal' : live.deviceName ?? 'ESP32';

  let state: Member['state'] = 'offline';
  let activity = 'Sensor not connected';
  if (live.status === 'connecting') activity = 'Connecting to sensor…';
  else if (live.status === 'reconnecting') activity = 'Reconnecting to sensor…';
  else if (live.status === 'error') activity = 'Sensor connection failed';
  else if (live.status === 'connected' && stale) activity = 'Waiting for heart rate…';
  else if (live.status === 'connected' && latest) {
    activity = `Live · ${label}`;
    state = latest.bpm >= 151 ? 'attention' : latest.bpm > 100 ? 'active' : 'ok';
  } else if (latest) activity = 'Sensor disconnected';

  const { history, first } = historyFromBuckets(live.buckets);

  return {
    ...nicoProfile,
    state,
    activity,
    lastSyncMin: latest ? Math.floor((now - latest.at) / 60000) : Number.POSITIVE_INFINITY,
    heartRate: latest?.bpm ?? null,
    heartRateHistory: history,
    historySlotMin: LIVE_SLOT_MIN,
    historyStartSlot: first,
    battery: null,
    location: null,
    visits: [],
    live: {
      source: live.source,
      status: live.status,
      deviceName: live.deviceName,
      error: live.error,
      recent: live.recent,
      zoneCounts: live.zoneCounts,
    },
  };
}

const ME_KEY = 'ping.meId';

/** Within this distance of a saved place counts as being there. */
const AT_PLACE_M = 75;

function nearestPlace(fix: LocationFix) {
  let nearest: { place: Place; d: number } | null = null;
  for (const place of places) {
    const d = distanceM(fix, place.coords);
    if (!nearest || d < nearest.d) nearest = { place, d };
  }
  return nearest;
}

/** "At home", "Near Riverside Park" or "On the move" from the nearest saved place. */
function placeLabel(fix: LocationFix): string {
  const nearest = nearestPlace(fix);
  if (nearest && nearest.d <= AT_PLACE_M) return nearest.place.name === 'Home' ? 'At home' : `At ${nearest.place.name}`;
  if (nearest && nearest.d <= 250) return `Near ${nearest.place.name}`;
  return fix.speedMps > 0.5 ? 'On the move' : 'Out';
}

/** Same timeline as the mock visits: minutes since midnight of the day the app opened. */
const minuteOf = (at: number) => NOW_MIN + Math.floor((at - LOADED_AT) / 60_000);

/** Closes the open visit when they leave, and opens one when they arrive somewhere. */
function trackVisits(visits: Visit[], fix: LocationFix): Visit[] {
  const nearest = nearestPlace(fix);
  const placeId = nearest && nearest.d <= AT_PLACE_M ? nearest.place.id : null;
  const open = visits.find((v) => v.to === null);
  if (open?.placeId === placeId) return visits;
  const min = minuteOf(fix.at);
  let next = open ? visits.map((v) => (v === open ? { ...v, to: min } : v)) : visits;
  if (placeId) next = [...next, { placeId, from: min, to: null }];
  return next;
}

type IndoorBuilding = NonNullable<NonNullable<GpsInfo['indoor']>['building']>;

/**
 * Names the building someone went into. A saved place inside it wins the
 * visit (Dad's Office is in Cushing Hall); unnamed buildings (houses) borrow
 * the nearest saved place's name, so Mom shows "Inside Home".
 */
function describeBuilding(b: Building, lastFix: LocationFix): IndoorBuilding {
  const inside = places.find((p) => pointInPolygon(p.coords, b.poly));
  const nearby = nearestPlace(lastFix);
  const place = inside ?? (!b.name && nearby && nearby.d <= AT_PLACE_M ? nearby.place : undefined);
  return {
    name: b.name ?? place?.name ?? 'a building',
    poly: b.poly,
    // Park the pin in the building; a concave outline's centroid can fall outside it.
    center: pointInPolygon(b.center, b.poly) ? b.center : { lat: lastFix.lat, lng: lastFix.lng },
    placeId: place?.id,
  };
}

/** Closes whatever visit is open and starts one for the building, unless they're already "at" that place. */
function openIndoorVisit(visits: Visit[], b: IndoorBuilding, min: number): Visit[] {
  const open = visits.find((v) => v.to === null);
  if (open && b.placeId && open.placeId === b.placeId) return visits;
  const closed = open ? visits.map((v) => (v === open ? { ...v, to: min } : v)) : visits;
  return [...closed, b.placeId ? { placeId: b.placeId, from: min, to: null } : { building: b.name, from: min, to: null }];
}

const closeOpenVisit = (visits: Visit[], min: number) => visits.map((v) => (v.to === null ? { ...v, to: min } : v));

function withGps(m: Member, gps: GpsInfo | undefined, visits: Visit[] | undefined): Member {
  if (!gps) return m;
  let label = placeLabel(gps.fix);
  let coords = { lat: gps.fix.lat, lng: gps.fix.lng };
  let activity = m.activity;
  if (gps.indoor) {
    const b = gps.indoor.building;
    label = b ? `Inside ${b.name}` : b === null ? 'GPS signal lost' : 'Gone indoors';
    if (b) coords = b.center;
    // Mock members' status line follows them in; live sensors keep their own.
    if (!m.live && m.state !== 'attention') activity = label;
  }
  return {
    ...m,
    gps,
    activity,
    visits: visits ?? m.visits,
    // Each reading attempt is the band checking in.
    lastSyncMin: Math.min(m.lastSyncMin, minutesSince(gps.sampleAt)),
    location: { label, coords },
  };
}

type FamilyContextValue = {
  members: Member[];
  places: Place[];
  alerts: AlertItem[];
  pings: SentPing[];
  /** The member the Map and Trends tabs are focused on. */
  focusedId: string;
  focused: Member;
  focus: (id: string) => void;
  memberById: (id: string) => Member | undefined;
  placeById: (id: string) => Place | undefined;
  sendPing: (to: string[], message: string, withVitals: boolean) => SentPing;
  markAlertsRead: () => void;
  unreadAlerts: number;
  /** Who this phone is signed in as. There are no accounts yet, so it's picked in Settings. */
  meId: string;
  me: Member;
  setMeId: (id: string) => void;
  /** Why real Bluetooth can't work here (e.g. Safari, Expo Go), or null. */
  bleUnsupported: string | null;
  /** Connect Pedro's WHOOP over BLE (or simulated signal). */
  connectBle: (source: 'ble' | 'simulated') => void;
  disconnectBle: () => void;
  /**
   * Connect Nico's ESP32 band. No arg = the real band over the cloud (Wi-Fi) when Supabase is
   * configured, otherwise via the USB serial bridge. 'bridge' forces the USB bridge;
   * 'simulated' is fake data.
   */
  connectEsp32: (mode?: 'simulated' | 'bridge') => void;
  disconnectEsp32: () => void;
};

const FamilyContext = createContext<FamilyContextValue | null>(null);

export function FamilyProvider({ children }: { children: ReactNode }) {
  const [members] = useState(initialMembers);
  const [alerts] = useState(initialAlerts);
  const [readAlertIds, setReadAlertIds] = useState<Set<string>>(new Set());
  const [pings, setPings] = useState<SentPing[]>([]);
  const [meId, setMeIdState] = useState(DEFAULT_ME_ID);
  const [focusedId, setFocusedId] = useState('nico');

  const [gps, setGps] = useState<Record<string, GpsInfo>>({});
  const [visits, setVisits] = useState<Record<string, Visit[]>>(() =>
    Object.fromEntries(initialMembers.map((m) => [m.id, m.visits])),
  );
  /** Per-member indoor/outdoor state and the outline of the building they're in. */
  const indoorTracks = useRef(new Map<string, IndoorTrack>());
  const indoorPolys = useRef(new Map<string, [number, number][]>());

  /**
   * Every GPS reading attempt, from any feed, goes through here: it decides
   * indoor/outdoor, freezes the position while indoors, and keeps visits.
   */
  const handleGpsSample = useCallback(
    (id: string, sample: GpsSample, source: LocationSource, feed?: LocationFeed) => {
      const before = indoorTracks.current.get(id) ?? initialIndoorTrack();
      const { track, event } = stepIndoor(before, sample, indoorPolys.current.get(id));
      indoorTracks.current.set(id, track);
      // Tell the band to stop reading GPS every interval while indoors.
      if (isPaused(before) !== isPaused(track)) feed?.setIndoor?.(id, isPaused(track));

      const fix = track.lastGood;
      if (!fix) return; // nothing to show until the first usable fix

      setGps((prev) => {
        const old = prev[id]?.indoor;
        const indoor =
          track.mode === 'indoor'
            ? { since: track.since!, building: event === 'entered' ? undefined : old?.building, leaving: track.goodSince !== null }
            : undefined;
        return { ...prev, [id]: { source, fix, sampleAt: sample.at, sats: sample.sats, indoor } };
      });

      if (event === 'entered') {
        const since = track.since!;
        lookupBuilding(fix).then((found) => {
          const now = indoorTracks.current.get(id);
          if (now?.mode !== 'indoor' || now.since !== since) return; // already left
          const building = found ? describeBuilding(found, fix) : null;
          if (building) indoorPolys.current.set(id, building.poly);
          setGps((prev) => {
            const cur = prev[id];
            if (cur?.indoor?.since !== since) return prev;
            return { ...prev, [id]: { ...cur, indoor: { ...cur.indoor, building } } };
          });
          if (building) setVisits((prev) => ({ ...prev, [id]: openIndoorVisit(prev[id] ?? [], building, minuteOf(since)) }));
        });
      } else if (event === 'exited') {
        indoorPolys.current.delete(id);
        setVisits((prev) => ({ ...prev, [id]: trackVisits(closeOpenVisit(prev[id] ?? [], minuteOf(sample.at)), fix) }));
      } else if (track.mode === 'outdoor' && isUsable(sample.fix)) {
        const next = sample.fix;
        setVisits((prev) => {
          const v = prev[id] ?? [];
          const after = trackVisits(v, next);
          return after === v ? prev : { ...prev, [id]: after };
        });
      }
    },
    [],
  );

  // ── Pedro: BLE heart rate (WHOOP) ──────────────────────────────
  const [pedroLive, setPedroLive] = useState(initialLive);
  const [bleMonitor] = useState(createMonitor);
  const bleRef = useRef<HeartRateMonitor | null>(null);
  const [bleUnsupported] = useState(() => bleMonitor.unsupportedReason());

  // ── Nico: ESP32 over Wi-Fi (HR + GPS) ─────────────────────────
  const [nicoLive, setNicoLive] = useState(initialLive);
  const esp32Ref = useRef<Esp32Feed | null>(null);

  const [now, setNow] = useState(() => Date.now());

  // Re-evaluate "stale" and "x min ago" even when no readings arrive.
  useEffect(() => {
    if (pedroLive.status === 'idle' && nicoLive.status === 'idle') return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [pedroLive.status, nicoLive.status]);

  // Clean up monitors on unmount.
  useEffect(() => () => {
    bleRef.current?.disconnect();
    esp32Ref.current?.disconnect();
  }, []);

  // Simulated GPS for mock members (mom, dad, luke) + fallback for pedro/nico.
  useEffect(() => {
    const feed = createSimulatedLocationFeed();
    feed.start((memberId, sample) => {
      // Nico's ESP32 owns his location once it's connected.
      if (memberId === 'nico' && esp32Ref.current) return;
      handleGpsSample(memberId, sample, feed.source, feed);
    });
    return () => feed.stop();
  }, [handleGpsSample]);

  // ── Pedro BLE connection ──────────────────────────────────────
  const connectBle = useCallback(
    (source: 'ble' | 'simulated') => {
      bleRef.current?.disconnect();
      const monitor = source === 'ble' ? bleMonitor : createSimulatedMonitor();
      bleRef.current = monitor;
      setPedroLive((prev) => ({ ...prev, source, status: 'connecting', error: undefined }));
      const isCurrent = () => bleRef.current === monitor;
      monitor
        .connect({
          onReading: (r) => {
            if (!isCurrent()) return;
            setNow(r.at);
            setPedroLive((prev) => addReading(prev, r));
          },
          onStatus: (status, detail) => {
            if (!isCurrent()) return;
            setPedroLive((prev) => ({ ...prev, status, deviceName: status === 'connected' && detail ? detail : prev.deviceName }));
          },
        })
        .then(({ name }) => isCurrent() && setPedroLive((prev) => ({ ...prev, deviceName: name })))
        .catch((e: unknown) => {
          if (!isCurrent()) return;
          const err = e as { name?: string; message?: string };
          const cancelled = err?.name === 'NotFoundError';
          setPedroLive((prev) => ({
            ...prev,
            status: cancelled ? 'idle' : 'error',
            error: cancelled ? undefined : err?.message ?? 'Couldn\u2019t connect.',
          }));
        });
    },
    [bleMonitor],
  );

  const disconnectBle = useCallback(() => {
    bleRef.current?.disconnect();
    bleRef.current = null;
    setPedroLive((prev) => ({ ...prev, status: 'idle', error: undefined }));
  }, []);

  // ── Nico ESP32 connection ─────────────────────────────────────
  const connectEsp32 = useCallback((mode?: 'simulated' | 'bridge') => {
    esp32Ref.current?.disconnect();
    const feed =
      mode === 'simulated'
        ? createSimulatedEsp32Feed()
        : mode === 'bridge' || cloudUnavailableReason()
          ? createWebSocketEsp32Feed()
          : createCloudEsp32Feed();
    esp32Ref.current = feed;
    // Start Nico's indoor tracking fresh from the sensor's own readings.
    indoorTracks.current.delete('nico');
    indoorPolys.current.delete('nico');
    setNicoLive((prev) => ({ ...prev, source: 'esp32', status: 'connecting', error: undefined }));
    const isCurrent = () => esp32Ref.current === feed;
    feed
      .connect({
        onHr: (r) => {
          if (!isCurrent()) return;
          setNow(r.at);
          setNicoLive((prev) => addReading(prev, r));
        },
        onGps: (sample) => {
          if (!isCurrent()) return;
          // The board has no command channel yet, so it keeps reading at 1 Hz;
          // the app just stops using positions until it sees sky again.
          handleGpsSample('nico', sample, 'gps');
        },
        onStatus: (status, detail) => {
          if (!isCurrent()) return;
          setNicoLive((prev) => ({ ...prev, status, deviceName: status === 'connected' && detail ? detail : prev.deviceName }));
        },
      })
      .then(({ name }) => isCurrent() && setNicoLive((prev) => ({ ...prev, deviceName: name })))
      .catch((e: unknown) => {
        if (!isCurrent()) return;
        const err = e as { message?: string };
        setNicoLive((prev) => ({
          ...prev,
          status: 'error',
          error: err?.message ?? 'Couldn\u2019t connect to ESP32.',
        }));
      });
  }, [handleGpsSample]);

  const disconnectEsp32 = useCallback(() => {
    esp32Ref.current?.disconnect();
    esp32Ref.current = null;
    setNicoLive((prev) => ({ ...prev, status: 'idle', error: undefined }));
  }, []);

  // ── Build live members ────────────────────────────────────────
  const pedro = useMemo(() => buildPedro(pedroLive, now), [pedroLive, now]);
  const nico = useMemo(() => buildNico(nicoLive, now), [nicoLive, now]);
  const allMembers = useMemo(
    () => [...members, pedro, nico].map((m) => withGps(m, gps[m.id], visits[m.id])),
    [members, pedro, nico, gps, visits],
  );

  const memberById = useCallback((id: string) => allMembers.find((m) => m.id === id), [allMembers]);
  const placeById = useCallback((id: string) => places.find((p) => p.id === id), []);

  const sendPing = useCallback((to: string[], message: string, withVitals: boolean) => {
    const ping: SentPing = { id: String(Date.now()), to, message, withVitals, sentAt: Date.now() };
    setPings((prev) => [ping, ...prev]);
    return ping;
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(ME_KEY)
      .then((id) => id && setMeIdState(id))
      .catch(() => {});
  }, []);

  const setMeId = useCallback((id: string) => {
    setMeIdState(id);
    AsyncStorage.setItem(ME_KEY, id).catch(() => {});
  }, []);

  const markAlertsRead = useCallback(() => {
    setReadAlertIds(new Set(alerts.map((a) => a.id)));
  }, [alerts]);

  const value = useMemo<FamilyContextValue>(
    () => ({
      members: allMembers,
      places,
      alerts,
      pings,
      focusedId,
      focused: allMembers.find((m) => m.id === focusedId) ?? allMembers[0],
      focus: setFocusedId,
      memberById,
      placeById,
      sendPing,
      markAlertsRead,
      unreadAlerts: alerts.filter((a) => !readAlertIds.has(a.id)).length,
      meId,
      me: allMembers.find((m) => m.id === meId) ?? allMembers[0],
      setMeId,
      bleUnsupported,
      connectBle,
      disconnectBle,
      connectEsp32,
      disconnectEsp32,
    }),
    [
      allMembers, alerts, pings, focusedId, memberById, placeById, sendPing, markAlertsRead, readAlertIds,
      meId, setMeId,
      bleUnsupported, connectBle, disconnectBle, connectEsp32, disconnectEsp32,
    ],
  );

  return <FamilyContext.Provider value={value}>{children}</FamilyContext.Provider>;
}

export function useFamily() {
  const ctx = useContext(FamilyContext);
  if (!ctx) throw new Error('useFamily must be used inside <FamilyProvider>');
  return ctx;
}

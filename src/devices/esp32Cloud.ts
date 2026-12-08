// ESP32 sensor feed over the cloud — the wireless path.
//
// The band joins Wi-Fi and uploads its GPS + heart-rate readings straight to
// Supabase (ping_firmware/ → supabase/functions/band-telemetry → public.band_telemetry).
// This feed listens to that table in real time and turns each stored reading into
// the same callbacks the USB bridge feed (esp32.ts) makes, so everything downstream
// — heart-rate history, indoor detection, the map — behaves identically.
//
// No laptop, no localhost: it works anywhere the phone has internet.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import type { Esp32Feed, Esp32Handlers } from './esp32';

/** Whose band this is. Matches BAND_MEMBER_ID_STR in the firmware's secrets.h. */
export const BAND_MEMBER_ID = 'nico';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** One row of public.band_telemetry (supabase/migrations/20261109000000_band_telemetry.sql). */
export type BandRow = {
  id: number;
  member_id: string;
  /** When the band took the reading (the server's clock minus the reading's age). */
  recorded_at: string;
  hr_bpm: number | null;
  hr_finger: boolean;
  gps_fix: boolean;
  lat: number | null;
  lng: number | null;
  alt_m: number | null;
  speed_mps: number | null;
  sats: number | null;
  hdop: number | null;
};

/** Null when the cloud feed can run; otherwise why it can't (Supabase keys missing). */
export const cloudUnavailableReason = (): string | null =>
  SUPABASE_URL && SUPABASE_KEY ? null : 'The wireless band needs the Supabase keys in .env.local.';

/**
 * One stored reading → the callbacks the app already understands. Pure, so it can be tested
 * without a network. Uses the reading's own timestamp: after a Wi-Fi dropout the band sends its
 * backlog in one batch, and indoor detection needs those readings at their original times.
 */
export function applyBandRow(row: BandRow, handlers: Pick<Esp32Handlers, 'onHr' | 'onGps'>): void {
  const at = Date.parse(row.recorded_at);
  if (!Number.isFinite(at)) return;

  if (row.hr_bpm !== null && row.hr_bpm > 0) {
    handlers.onHr({ bpm: row.hr_bpm, contact: row.hr_finger, rrMs: [], at });
  }

  // A lost fix is data too: it's how indoor detection notices someone walked into a building.
  const sats = row.sats ?? undefined;
  if (row.gps_fix && row.lat !== null && row.lng !== null) {
    const hdop = row.hdop ?? 1;
    handlers.onGps({
      fix: {
        lat: row.lat,
        lng: row.lng,
        accuracyM: +(hdop * 2.5).toFixed(1), // same HDOP→metres rule as the bridge feed
        speedMps: row.speed_mps !== null ? +row.speed_mps.toFixed(2) : 0,
        at,
      },
      sats,
      at,
    });
  } else {
    handlers.onGps({ fix: null, sats, at });
  }
}

let client: SupabaseClient | null = null;

function getClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  client ??= createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}

export function createCloudEsp32Feed(): Esp32Feed {
  let stopped = true;
  let unsubscribe: (() => void) | null = null;

  return {
    async connect(handlers) {
      const supabase = getClient();
      if (!supabase) throw new Error(cloudUnavailableReason() ?? 'Supabase isn’t configured.');

      stopped = false;
      handlers.onStatus('connecting');
      const channel = supabase
        .channel(`esp32:${BAND_MEMBER_ID}:${Math.random().toString(36).slice(2, 8)}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'band_telemetry', filter: `member_id=eq.${BAND_MEMBER_ID}` },
          (payload) => {
            if (!stopped) applyBandRow(payload.new as BandRow, handlers);
          },
        )
        .subscribe((status) => {
          if (stopped) return;
          if (status === 'SUBSCRIBED') handlers.onStatus('connected', 'Ping band');
          else if (status === 'CHANNEL_ERROR') handlers.onStatus('error', 'Couldn’t reach the live feed.');
          else handlers.onStatus('reconnecting'); // TIMED_OUT / CLOSED: supabase-js rejoins on its own
        });
      unsubscribe = () => {
        supabase.removeChannel(channel);
      };
      // Status updates arrive through onStatus, as with the bridge feed.
      return { name: 'Ping band' };
    },

    disconnect() {
      stopped = true;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

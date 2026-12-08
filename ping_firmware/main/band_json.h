#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Portable helpers for talking to the Supabase functions. No ESP-IDF dependencies. */

typedef struct {
    uint32_t ts_ms;        /* band uptime when the reading was taken */
    bool     fix;
    double   lat, lon;
    float    alt_m, spd_kmh, hdop;
    int      sats;
    int      bpm;          /* 0 unless hr_valid */
    bool     hr_valid;
    bool     finger;
} band_packet_t;

/* Body for POST /functions/v1/band-telemetry. Each packet carries age_ms (how long ago it was
 * taken relative to now_ms) so the band needs no real-time clock. Returns the length written,
 * or 0 if it didn't fit. */
size_t band_json_build(char *dst, size_t cap, const char *member,
                       const band_packet_t *pk, size_t n, uint32_t now_ms);

/* 44-byte RIFF/WAVE header for 16-bit mono PCM. */
void wav_header(uint8_t out[44], uint32_t rate_hz, uint32_t pcm_bytes);

/* RFC 4122 version-4 UUID text from 16 random bytes (dst needs 37 bytes). */
void uuid_from_random(char dst[37], const uint8_t rnd[16]);

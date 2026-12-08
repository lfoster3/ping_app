#include "band_json.h"
#include <stdio.h>
#include <string.h>

size_t band_json_build(char *dst, size_t cap, const char *member,
                       const band_packet_t *pk, size_t n, uint32_t now_ms)
{
    size_t pos = 0;
    int w = snprintf(dst, cap, "{\"member\":\"%s\",\"packets\":[", member);
    if (w < 0 || (size_t)w >= cap) return 0;
    pos = (size_t)w;

    for (size_t i = 0; i < n; i++) {
        const band_packet_t *p = &pk[i];
        uint32_t age = now_ms - p->ts_ms;               /* unsigned maths survives wrap-around */
        char gps[160];
        if (p->fix)
            snprintf(gps, sizeof gps,
                     "{\"fix\":1,\"lat\":%.6f,\"lon\":%.6f,\"alt\":%.1f,\"spd_kmh\":%.1f,\"sats\":%d,\"hdop\":%.1f}",
                     p->lat, p->lon, p->alt_m, p->spd_kmh, p->sats, p->hdop);
        else
            snprintf(gps, sizeof gps, "{\"fix\":0,\"sats\":%d}", p->sats);

        w = snprintf(dst + pos, cap - pos, "%s{\"age_ms\":%lu,\"gps\":%s,\"hr\":{\"bpm\":%d,\"valid\":%d,\"finger\":%d}}",
                     i ? "," : "", (unsigned long)age, gps, p->hr_valid ? p->bpm : 0, p->hr_valid, p->finger);
        if (w < 0 || (size_t)w >= cap - pos) return 0;
        pos += (size_t)w;
    }
    if (pos + 3 > cap) return 0;
    dst[pos++] = ']'; dst[pos++] = '}'; dst[pos] = '\0';
    return pos;
}

static void put32(uint8_t *p, uint32_t v) { p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24; }
static void put16(uint8_t *p, uint16_t v) { p[0] = v; p[1] = v >> 8; }

void wav_header(uint8_t o[44], uint32_t rate, uint32_t pcm)
{
    memcpy(o, "RIFF", 4);          put32(o + 4, 36 + pcm);
    memcpy(o + 8, "WAVEfmt ", 8);  put32(o + 16, 16);
    put16(o + 20, 1);              put16(o + 22, 1);            /* PCM, mono */
    put32(o + 24, rate);           put32(o + 28, rate * 2);
    put16(o + 32, 2);              put16(o + 34, 16);
    memcpy(o + 36, "data", 4);     put32(o + 40, pcm);
}

void uuid_from_random(char dst[37], const uint8_t r[16])
{
    uint8_t b[16];
    memcpy(b, r, 16);
    b[6] = (b[6] & 0x0F) | 0x40;                                  /* version 4 */
    b[8] = (b[8] & 0x3F) | 0x80;                                  /* RFC 4122 variant */
    snprintf(dst, 37, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
             b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
}

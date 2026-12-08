#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

/* Holds one voice message in flash until it has been uploaded, so a message recorded
 * while the band is out of Wi-Fi range (or across a reboot) is not lost. */

typedef struct {
    char     id[37];          /* UUID, reused on every retry so the server never double-delivers */
    uint32_t rate_hz;
    uint32_t pcm_bytes;
} voice_meta_t;

esp_err_t vs_init(void);
/* Starts a new message (discards any message still waiting). Interrupts a running upload. */
esp_err_t vs_begin(uint32_t rate_hz);
/* Queue PCM from the recording task; never blocks long. Data that doesn't fit is dropped and counted. */
void      vs_write(const void *pcm, size_t bytes);
/* Flushes to flash and marks the message ready. Returns ESP_OK if there is something to upload. */
esp_err_t vs_end(void);
bool      vs_pending(voice_meta_t *m);
esp_err_t vs_read(uint32_t pcm_offset, void *buf, size_t len);
void      vs_clear(void);
uint32_t  vs_dropped_bytes(void);

/* Uploader side: hold the lock while reading; give up when a new recording asks for it. */
bool      vs_lock_for_read(void);
void      vs_unlock(void);
bool      vs_cancel_requested(void);

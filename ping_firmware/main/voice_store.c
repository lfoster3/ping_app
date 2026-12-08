#include "voice_store.h"
#include <string.h>

#include "band_json.h"
#include "config.h"
#include "esp_partition.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/stream_buffer.h"
#include "freertos/task.h"

#define SECTOR        4096
#define META_SIZE     SECTOR
#define META_MAGIC    0x50494E47u            /* "PING" */
#define SB_BYTES      (24 * 1024)            /* ~0.75 s of audio: rides out a slow flash erase */

typedef struct {
    uint32_t magic;
    uint32_t pcm_bytes;
    uint32_t rate_hz;
    char     id[37];
    uint8_t  pad[64 - 4 - 4 - 4 - 37];
} meta_flash_t;

static const esp_partition_t *s_part;
static StreamBufferHandle_t s_sb;
static SemaphoreHandle_t s_done, s_flash_lock;
static volatile bool s_closing, s_cancel;
static uint8_t s_page[SECTOR];
static size_t s_fill;
static uint32_t s_pages, s_total, s_dropped, s_rate;
static char s_id[37];

static void flush_page(void)
{
    if (!s_fill) return;
    uint32_t off = META_SIZE + s_pages * SECTOR;
    if (off + SECTOR > s_part->size) {            /* store full: drop the rest */
        s_dropped += s_fill;
        s_fill = 0;
        return;
    }
    if (s_fill < SECTOR) memset(s_page + s_fill, 0xFF, SECTOR - s_fill);
    esp_partition_erase_range(s_part, off, SECTOR);
    esp_partition_write(s_part, off, s_page, SECTOR);
    s_total += s_fill;
    s_pages++;
    s_fill = 0;
}

static void writer_task(void *arg)
{
    uint8_t tmp[512];
    for (;;) {
        size_t n = xStreamBufferReceive(s_sb, tmp, sizeof tmp, pdMS_TO_TICKS(50));
        for (size_t i = 0; i < n;) {
            size_t take = SECTOR - s_fill;
            if (take > n - i) take = n - i;
            memcpy(s_page + s_fill, tmp + i, take);
            s_fill += take;
            i += take;
            if (s_fill == SECTOR) flush_page();
        }
        if (s_closing && xStreamBufferIsEmpty(s_sb)) {
            flush_page();
            s_closing = false;
            xSemaphoreGive(s_done);
        }
    }
}

esp_err_t vs_init(void)
{
    s_part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, (esp_partition_subtype_t)0x40, AUDIO_PARTITION_NAME);
    if (!s_part) return ESP_ERR_NOT_FOUND;
    s_sb = xStreamBufferCreate(SB_BYTES, 1);
    s_done = xSemaphoreCreateBinary();
    s_flash_lock = xSemaphoreCreateMutex();
    if (!s_sb || !s_done || !s_flash_lock) return ESP_ERR_NO_MEM;
    xTaskCreate(writer_task, "vs_writer", 4096, NULL, 4, NULL);
    return ESP_OK;
}

esp_err_t vs_begin(uint32_t rate_hz)
{
    if (!s_part) return ESP_ERR_INVALID_STATE;
    s_cancel = true;                               /* stop any upload still reading the old message */
    if (xSemaphoreTake(s_flash_lock, pdMS_TO_TICKS(5000)) != pdTRUE) {
        s_cancel = false;
        return ESP_ERR_TIMEOUT;
    }
    s_cancel = false;

    esp_err_t e = esp_partition_erase_range(s_part, 0, META_SIZE);   /* old message is now gone */
    if (e == ESP_OK) {
        xStreamBufferReset(s_sb);
        s_fill = s_pages = s_total = s_dropped = 0;
        s_rate = rate_hz;
        uint8_t rnd[16];
        esp_fill_random(rnd, sizeof rnd);
        uuid_from_random(s_id, rnd);
    } else {
        xSemaphoreGive(s_flash_lock);
    }
    return e;                                      /* lock stays held until vs_end() */
}

void vs_write(const void *pcm, size_t bytes)
{
    size_t sent = xStreamBufferSend(s_sb, pcm, bytes, 0);
    if (sent < bytes) s_dropped += bytes - sent;
}

esp_err_t vs_end(void)
{
    s_closing = true;
    esp_err_t e = ESP_OK;
    if (xSemaphoreTake(s_done, pdMS_TO_TICKS(10000)) != pdTRUE) e = ESP_ERR_TIMEOUT;

    if (e == ESP_OK && s_total > 0) {
        meta_flash_t m;
        memset(&m, 0xFF, sizeof m);
        m.magic = META_MAGIC;
        m.pcm_bytes = s_total;
        m.rate_hz = s_rate;
        memcpy(m.id, s_id, sizeof m.id);
        e = esp_partition_write(s_part, 0, &m, sizeof m);
    } else if (e == ESP_OK) {
        e = ESP_ERR_NOT_FOUND;                     /* nothing recorded */
    }
    xSemaphoreGive(s_flash_lock);
    return e;
}

bool vs_pending(voice_meta_t *out)
{
    if (!s_part) return false;
    meta_flash_t m;
    if (esp_partition_read(s_part, 0, &m, sizeof m) != ESP_OK) return false;
    if (m.magic != META_MAGIC || m.pcm_bytes == 0 || m.pcm_bytes > s_part->size - META_SIZE) return false;
    if (m.id[36] != '\0' || strlen(m.id) != 36) return false;
    if (out) {
        memcpy(out->id, m.id, sizeof out->id);
        out->rate_hz = m.rate_hz;
        out->pcm_bytes = m.pcm_bytes;
    }
    return true;
}

esp_err_t vs_read(uint32_t off, void *buf, size_t len) { return esp_partition_read(s_part, META_SIZE + off, buf, len); }

void vs_clear(void)
{
    if (s_part && xSemaphoreTake(s_flash_lock, pdMS_TO_TICKS(2000)) == pdTRUE) {
        esp_partition_erase_range(s_part, 0, META_SIZE);
        xSemaphoreGive(s_flash_lock);
    }
}

uint32_t vs_dropped_bytes(void) { return s_dropped; }
bool vs_lock_for_read(void) { return s_flash_lock && xSemaphoreTake(s_flash_lock, 0) == pdTRUE; }
void vs_unlock(void) { xSemaphoreGive(s_flash_lock); }
bool vs_cancel_requested(void) { return s_cancel; }

#include "cloud.h"
#include <stdio.h>
#include <string.h>

#include "config.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "output.h"
#include "voice_store.h"
#include "wifi.h"

#if CLOUD_ENABLED

static band_packet_t s_q[CLOUD_QUEUE_LEN];
static size_t s_head, s_count;
static SemaphoreHandle_t s_lock;
static TaskHandle_t s_task;
static esp_http_client_handle_t s_tele;            /* kept open between batches: a TLS handshake is expensive */

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

void cloud_enqueue(const band_packet_t *p)
{
    if (!s_lock) return;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_count == CLOUD_QUEUE_LEN) {
        s_head = (s_head + 1) % CLOUD_QUEUE_LEN;
        s_count--;
    }
    s_q[(s_head + s_count) % CLOUD_QUEUE_LEN] = *p;
    s_count++;
    xSemaphoreGive(s_lock);
}

void cloud_kick(void)
{
    if (s_task) xTaskNotifyGive(s_task);
}

static void close_telemetry_client(void)
{
    if (s_tele) {
        esp_http_client_cleanup(s_tele);
        s_tele = NULL;
    }
}

/* 2xx = stored, 4xx = the server will never accept it (don't retry forever), 5xx/none = try again. */
static bool final_status(int status) { return (status >= 200 && status < 300) || (status >= 400 && status < 500); }

static bool send_telemetry(void)
{
    band_packet_t batch[CLOUD_BATCH_MAX];
    size_t n;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    n = s_count < CLOUD_BATCH_MAX ? s_count : CLOUD_BATCH_MAX;
    for (size_t i = 0; i < n; i++) batch[i] = s_q[(s_head + i) % CLOUD_QUEUE_LEN];
    xSemaphoreGive(s_lock);
    if (n == 0) return true;

    static char body[CLOUD_BATCH_MAX * 190 + 64];
    size_t len = band_json_build(body, sizeof body, BAND_MEMBER_ID_STR, batch, n, now_ms());
    if (len == 0) return false;

    if (!s_tele) {
        esp_http_client_config_t cfg = {
            .url = SUPABASE_URL "/functions/v1/band-telemetry",
            .method = HTTP_METHOD_POST,
            .crt_bundle_attach = esp_crt_bundle_attach,
            .timeout_ms = 15000,
            .keep_alive_enable = true,
        };
        s_tele = esp_http_client_init(&cfg);
        if (!s_tele) return false;
        esp_http_client_set_header(s_tele, "apikey", SUPABASE_KEY);
        esp_http_client_set_header(s_tele, "Content-Type", "application/json");
    }
    esp_http_client_set_post_field(s_tele, body, (int)len);
    esp_err_t e = esp_http_client_perform(s_tele);
    int status = (e == ESP_OK) ? esp_http_client_get_status_code(s_tele) : 0;
    if (e != ESP_OK || status >= 500) close_telemetry_client();

    if (!final_status(status)) return false;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_head = (s_head + n) % CLOUD_QUEUE_LEN;
    s_count -= n;
    xSemaphoreGive(s_lock);
    if (status >= 400) ping_printf("{\"t\":\"error\",\"msg\":\"telemetry rejected (%d)\"}", status);
    return true;
}

static bool send_voice(void)
{
    voice_meta_t m;
    if (!vs_pending(&m)) return true;
    if (!vs_lock_for_read()) return false;          /* a new recording is in progress */

    bool done = false;
    close_telemetry_client();                       /* never hold two TLS sessions at once: RAM is tight */

    char url[320];
    snprintf(url, sizeof url, SUPABASE_URL "/functions/v1/voice-note?id=%s&from=%s&to=%s&duration=%.2f",
             m.id, BAND_MEMBER_ID_STR, VOICE_TO_STR, (double)m.pcm_bytes / (m.rate_hz * 2.0));
    esp_http_client_config_t cfg = {
        .url = url,
        .method = HTTP_METHOD_POST,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .timeout_ms = 30000,
    };
    esp_http_client_handle_t c = esp_http_client_init(&cfg);
    if (c) {
        esp_http_client_set_header(c, "apikey", SUPABASE_KEY);
        esp_http_client_set_header(c, "Content-Type", "audio/wav");

        uint8_t hdr[44];
        wav_header(hdr, m.rate_hz, m.pcm_bytes);
        bool ok = esp_http_client_open(c, 44 + (int)m.pcm_bytes) == ESP_OK
                  && esp_http_client_write(c, (const char *)hdr, 44) == 44;

        static uint8_t buf[2048];
        for (uint32_t off = 0; ok && off < m.pcm_bytes;) {
            if (vs_cancel_requested()) { ok = false; break; }
            size_t n = m.pcm_bytes - off < sizeof buf ? m.pcm_bytes - off : sizeof buf;
            ok = vs_read(off, buf, n) == ESP_OK && esp_http_client_write(c, (const char *)buf, (int)n) == (int)n;
            off += n;
        }
        if (ok) {
            esp_http_client_fetch_headers(c);
            int status = esp_http_client_get_status_code(c);
            if (status == 201 || status == 409) {            /* delivered (409 = an earlier try got through) */
                done = true;
                ping_printf("{\"t\":\"voice_uploaded\",\"id\":\"%s\",\"bytes\":%lu}", m.id, (unsigned long)m.pcm_bytes);
            } else if (status >= 400 && status < 500) {
                done = true;                                   /* a retry can't fix this; don't loop forever */
                ping_printf("{\"t\":\"error\",\"msg\":\"voice rejected (%d)\"}", status);
            }
        }
        esp_http_client_close(c);
        esp_http_client_cleanup(c);
    }
    vs_unlock();
    if (done) vs_clear();
    return done;
}

static void cloud_task(void *arg)
{
    uint32_t next_voice_try = 0;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(CLOUD_UPLOAD_PERIOD_MS));
        if (!wifi_mgr_connected()) continue;

        if (vs_pending(NULL) && (int32_t)(now_ms() - next_voice_try) >= 0) {
            if (!send_voice()) next_voice_try = now_ms() + 15000;     /* back off after a failure */
        }
        send_telemetry();
    }
}

void cloud_start(void)
{
    s_lock = xSemaphoreCreateMutex();
    xTaskCreate(cloud_task, "cloud", 8192, NULL, 3, &s_task);
}

#else
void cloud_enqueue(const band_packet_t *p) { (void)p; }
void cloud_start(void) {}
void cloud_kick(void) {}
#endif

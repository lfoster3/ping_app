#include "wifi.h"
#include <string.h>

#include "config.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "output.h"

#if CLOUD_ENABLED

static volatile bool s_up;
static volatile int s_backoff_s = 2;
static volatile int s_last_reason;
static int s_scans;
static SemaphoreHandle_t s_kick;

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *d = (const wifi_event_sta_disconnected_t *)data;
        s_up = false;
        s_last_reason = d ? (int)d->reason : -1;
        /* Common reasons: 201 = network not found (wrong name, 5 GHz only, or out of range);
         * 202 / 15 / 204 = password or security mismatch; 2 / 8 = dropped by the router. */
        ping_printf("{\"t\":\"wifi\",\"state\":\"disconnected\",\"reason\":%d,\"retry_s\":%d,\"ssid\":\"%s\"}",
                    d ? (int)d->reason : -1, (int)s_backoff_s, WIFI_SSID);
        xSemaphoreGive(s_kick);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        s_up = true;
        s_backoff_s = 2;
        ping_printf("{\"t\":\"wifi\",\"state\":\"connected\"}");
    }
}

/* When the network can't be found, list what the radio does see (name, channel, signal), so a typo,
 * a 5 GHz-only network or an undiscoverable hotspot is obvious. Only the first few failures: scanning costs power. */
static void scan_and_report(void)
{
    wifi_scan_config_t sc = { 0 };
    if (esp_wifi_scan_start(&sc, true) != ESP_OK) return;
    uint16_t total = 0;
    esp_wifi_scan_get_ap_num(&total);
    static wifi_ap_record_t recs[12];
    uint16_t n = 12;
    if (esp_wifi_scan_get_ap_records(&n, recs) != ESP_OK) return;
    ping_printf("{\"t\":\"wifi\",\"state\":\"scan\",\"networks_seen\":%u,\"looking_for\":\"%s\"}", (unsigned)total, WIFI_SSID);
    for (uint16_t i = 0; i < n; i++)
        ping_printf("{\"t\":\"wifi\",\"state\":\"ap\",\"ssid\":\"%s\",\"ch\":%d,\"rssi\":%d}",
                    (const char *)recs[i].ssid, recs[i].primary, recs[i].rssi);
}

/* Retries with growing pauses so a band that is out of range doesn't scan constantly and flatten the battery. */
static void retry_task(void *arg)
{
    for (;;) {
        xSemaphoreTake(s_kick, portMAX_DELAY);
        vTaskDelay(pdMS_TO_TICKS(s_backoff_s * 1000));
        if (!s_up && s_last_reason == WIFI_REASON_NO_AP_FOUND && s_scans < 2) {
            s_scans++;
            scan_and_report();
        }
        if (!s_up) esp_wifi_connect();
        if (s_backoff_s < 60) s_backoff_s *= 2;
    }
}

void wifi_mgr_start(void)
{
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    esp_netif_init();
    esp_event_loop_create_default();
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_wifi_init(&cfg);

    s_kick = xSemaphoreCreateBinary();
    esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL);
    esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL);
    xTaskCreate(retry_task, "wifi_retry", 4096, NULL, 3, NULL);

    wifi_config_t wc = { 0 };
    strlcpy((char *)wc.sta.ssid, WIFI_SSID, sizeof wc.sta.ssid);
    strlcpy((char *)wc.sta.password, WIFI_PASS, sizeof wc.sta.password);
    wc.sta.threshold.authmode = WIFI_PASS[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    wc.sta.pmf_cfg.capable = true;
    wc.sta.pmf_cfg.required = false;

    esp_wifi_set_mode(WIFI_MODE_STA);
    esp_wifi_set_config(WIFI_IF_STA, &wc);
    esp_wifi_start();
    esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    /* Shows exactly which network name the firmware has (catches typos and curly apostrophes). */
    ping_printf("{\"t\":\"wifi\",\"state\":\"connecting\",\"ssid\":\"%s\",\"pass_len\":%d}",
                WIFI_SSID, (int)strlen(WIFI_PASS));          /* radio naps between beacons: big battery saver */
}

bool wifi_mgr_connected(void) { return s_up; }

#else
void wifi_mgr_start(void) {}
bool wifi_mgr_connected(void) { return false; }
#endif

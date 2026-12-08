#pragma once
#include <stdbool.h>

/* Joins the Wi-Fi network from secrets.h and keeps trying (with backoff) if it drops. */
void wifi_mgr_start(void);
bool wifi_mgr_connected(void);

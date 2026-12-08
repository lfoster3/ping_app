#pragma once
#include "band_json.h"

/* Queues one reading for upload. Cheap; safe from any task. Oldest readings are dropped if the queue is full. */
void cloud_enqueue(const band_packet_t *p);
/* Starts the upload task (needs wifi_mgr_start() and vs_init() first). */
void cloud_start(void);
/* Tells the uploader a new voice message is ready so it goes out now, not at the next 5 s tick. */
void cloud_kick(void);

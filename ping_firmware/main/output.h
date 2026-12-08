#pragma once
/* Thread-safe JSON-line output on the USB serial port (defined in main.c). */
void ping_printf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

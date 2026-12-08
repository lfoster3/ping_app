# Ping firmware (ESP32-WROOM-32, ESP-IDF v6.x, C)

Version 0.2. Reads GPS, heart rate and the voice button, and delivers them to the app in one of two ways:

| Mode | When | How it reaches the app |
|---|---|---|
| **Wi-Fi** (battery-powered, wireless) | `main/secrets.h` exists | The band posts straight to Supabase over HTTPS |
| **USB only** (bench/debug) | no `secrets.h` | JSON lines on USB serial; `tools/ping_bridge.py` forwards them |

Use one or the other, not both: running the bridge while the band uploads over Wi-Fi sends everything twice.
The USB serial port always prints the JSON lines too, which is handy for debugging.

## Wi-Fi setup
1. `copy main\secrets.example.h main\secrets.h` and fill in the network, the Supabase URL/key, who wears the band and who gets its voice messages. `secrets.h` is git-ignored.
2. **Delete the `sdkconfig` file** (and `build/`) once: the project now needs a 4 MB flash layout (`partitions.csv`, with a 1 MB `audio` store) and those settings only apply to a fresh sdkconfig.
3. `idf.py set-target esp32`, `idf.py build`, `idf.py -p COMx flash monitor`.
4. In the telemetry lines, `"wifi":1` means the band has joined the network. Voice uploads print `{"t":"voice_uploaded",...}`.
5. Deploy the updated Supabase function: `supabase functions deploy band-telemetry` (it now understands `age_ms`).

The ESP32 can only join **2.4 GHz** networks. For a phone hotspot, turn on iPhone's "Maximize Compatibility" (Android: choose the 2.4 GHz band).

## What happens on the way
* **Telemetry** (GPS + heart rate) is sampled once a second and uploaded every 5 s in batches. Each reading carries its age, so the band needs no clock. If Wi-Fi drops, the last ~2 minutes are kept and sent on reconnect.
* **Voice messages** are recorded (16 kHz, up to 30 s) into the flash `audio` partition, then uploaded as a WAV. If the band is out of range the message waits, survives a reboot, and is retried with the same ID so it can never be delivered twice. One message waits at a time: recording a new one replaces an unsent one.
* While recording or uploading a voice message, telemetry pauses briefly.
* If Wi-Fi is down the band retries with growing pauses (up to 60 s) so it doesn't drain the battery scanning.

## Serial protocol (921600 8N1, one JSON object per line)
`boot`, `telemetry` (`gps`, `hr`, `wifi`), `btn`, `audio_start` / `audio_end` (and `audio` chunks in USB-only mode), `voice_uploaded`, `error`, and `ppg` if `STREAM_RAW_PPG` is 1.

## Tests (no hardware)
    cd test && gcc -I../main host_tests.c ../main/nmea.c ../main/hr_algo.c ../main/band_json.c -lm -o t && ./t

## Tuning (main/config.h)
`HR_LED_CURRENT`, `AUDIO_SHIFT` (mic gain), `MIC_SLOT_INDEX`, `TELEMETRY_PERIOD_MS`, `CLOUD_UPLOAD_PERIOD_MS`, `MAX_RECORD_MS`.

## Power (battery) notes
The ESP32 board cannot run from a bare LiPo (4.2 V full is out of its 3.3 V rail's range, and the board's regulator wants ~5 V at VIN). You need a charger plus boost/regulator module between the battery and the board. Wi-Fi transmit bursts draw up to roughly 500 mA, so pick a module rated for at least 1 A and put a 100-470 uF capacitor across the board's 3V3 and GND. The BOM's batteries use JST-SH connectors; most charger modules use JST-PH, so plan an adapter.

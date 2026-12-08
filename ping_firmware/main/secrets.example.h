#pragma once
/* Copy this file to secrets.h (git-ignored) and fill it in.
 * Without secrets.h the firmware still builds and works over USB serial only. */

#define WIFI_SSID          "your-2.4GHz-network"     /* the ESP32 cannot join 5 GHz networks */
#define WIFI_PASS          "your-wifi-password"      /* "" for an open network */

#define SUPABASE_URL       "https://YOURPROJECT.supabase.co"   /* no trailing slash */
#define SUPABASE_KEY       "your-publishable-key"              /* EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY */

#define BAND_MEMBER_ID_STR "nico"                    /* who wears the band (the app's live ESP32 member) */
#define VOICE_TO_STR       "mom"                     /* who receives its voice messages */

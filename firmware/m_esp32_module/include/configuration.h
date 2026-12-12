#pragma once

#include <cstdint>

namespace config {

// Copy these declarations to configuration.local.h when using real credentials.
#if __has_include("configuration.local.h")
#include "configuration.local.h"
#else
constexpr char WIFI_NAME[] = "";
constexpr char WIFI_PASSWORD[] = "";
constexpr char DEVICE_ID[] = "";  // 32 hexadecimal digits, enrolled through the server CSV.
constexpr char SERVER_KEY[] = ""; // Used only in SharedKey mode.
constexpr char SERVER_URL[] = "https://192.168.41.133:8443";
constexpr char SNTP_SERVER[] = "pool.ntp.org";
#endif

enum class ServerAuth { DeviceId, SharedKey };
constexpr ServerAuth SERVER_AUTH = ServerAuth::DeviceId;
constexpr int BANK_ID = 1;
constexpr int SENSOR_NUMBER = 1;
constexpr bool REPORT_PING = true; // The desktop package provides /api/device/ping.

// One measurement and HTTPS exchange per cycle. For bench tests use a shorter interval.
constexpr uint32_t UPLOAD_MS = 4U * 60 * 60 * 1000;
constexpr uint32_t PIR_READ_MS = 100;
constexpr uint32_t PIR_OBSERVATION_MS = 5000;
constexpr uint32_t WIFI_WAIT_MS = 12000;
constexpr uint32_t HTTP_TIMEOUT_MS = 6000;

// Select the PCB wiring and fitted sensors for this firmware image.
constexpr bool SWITCHED_BOARD = true; // December 9 schematic: GPIO25 for LDR, GPIO23 for PIR.
constexpr bool HAS_AHT20 = true;
constexpr bool HAS_SR602 = true;
constexpr uint32_t PIR_WARMUP_MS = 30000;
constexpr uint32_t LDR_SETTLE_MS = 50;
constexpr int CPU_MIN_MHZ = 40;
constexpr int CPU_MAX_MHZ = 160;
constexpr bool LIGHT_SLEEP = true; // Allow automatic light sleep while awake and idle.
constexpr bool DEEP_SLEEP = false; // Set true to turn Wi-Fi off between cycles and wake on the RTC timer.

// Enter the fixed sensor position or leave location disabled.
constexpr bool SEND_LOCATION = false;
constexpr double LATITUDE = 0.0;
constexpr double LONGITUDE = 0.0;

// Calibrate using two pairs of average ADC readings and measured lux.
// These placeholders assume the LDR is between supply and ADC input.
constexpr int LDR_ADC_DIM = 500;
constexpr int LDR_ADC_BRIGHT = 3000;
constexpr double LDR_LUX_DIM = 10.0;
constexpr double LDR_LUX_BRIGHT = 500.0;

} // namespace config

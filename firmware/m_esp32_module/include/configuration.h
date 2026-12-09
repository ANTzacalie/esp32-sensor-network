#pragma once

#include <cstdint>

namespace config {

// Copiaza aceste setari in configuration.local.h cand folosesti parole reale.
#if __has_include("configuration.local.h")
#include "configuration.local.h"
#else
constexpr char WIFI_NAME[] = "";
constexpr char WIFI_PASSWORD[] = "";
constexpr char DEVICE_ID[] = "";  // 32 de cifre hexazecimale, inscris in CSV pe server.
constexpr char SERVER_KEY[] = ""; // Folosita numai in modul SharedKey.
constexpr char SERVER_URL[] = "https://192.168.41.133:8443";
constexpr char SNTP_SERVER[] = "pool.ntp.org";
#endif

enum class ServerAuth { DeviceId, SharedKey };
constexpr ServerAuth SERVER_AUTH = ServerAuth::DeviceId;
constexpr int BANK_ID = 1;
constexpr int SENSOR_NUMBER = 1;
constexpr bool REPORT_PING = true; // Ruta /api/device/ping exista in pachetul de pe desktop.

// Intervalele sunt in milisecunde. Lasa timp pentru cele 16 conversii I2C.
constexpr uint32_t BMP_READ_MS = 5000;
constexpr uint32_t AHT_READ_MS = 5000;
constexpr uint32_t LDR_READ_MS = 5000;
constexpr uint32_t PIR_READ_MS = 100;
constexpr uint32_t UPLOAD_MS = 15000;
constexpr uint32_t WIFI_WAIT_MS = 12000;
constexpr uint32_t HTTP_TIMEOUT_MS = 6000;

constexpr bool HAS_SR602 = true;
constexpr uint32_t PIR_WARMUP_MS = 30000;
constexpr uint32_t LDR_SETTLE_MS = 50;
constexpr int CPU_MIN_MHZ = 40;
constexpr int CPU_MAX_MHZ = 160;
constexpr bool LIGHT_SLEEP = true;

// Completeaza cu pozitia fixa a modulului sau lasa optiunea dezactivata.
constexpr bool SEND_LOCATION = false;
constexpr double LATITUDE = 0.0;
constexpr double LONGITUDE = 0.0;

// Calibrare din doua masuratori: ADC mediat si lux masurat cu un luxmetru.
// Valorile de mai jos sunt orientative pentru LDR intre alimentare si intrarea ADC.
constexpr int LDR_ADC_DIM = 500;
constexpr int LDR_ADC_BRIGHT = 3000;
constexpr double LDR_LUX_DIM = 10.0;
constexpr double LDR_LUX_BRIGHT = 500.0;

} // namespace config

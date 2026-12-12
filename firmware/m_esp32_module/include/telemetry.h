#pragma once

#include <cstdio>
#include <cstring>
#include <ctime>
#include <optional>

#include "esp_crt_bundle.h"
#include "esp_event.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_sntp.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "nvs_flash.h"

#include "configuration.h"

#ifdef SENSORMON_HAS_LOCAL_CA
#include "server_ca.h"
#endif

namespace telemetry {

struct Sample {
    float temperature;
    float pressure;
    std::optional<float> humidity;
    double light;
    std::optional<unsigned> movement;
    int64_t measured_us;
};

inline EventGroupHandle_t wifi_events;
inline constexpr EventBits_t HAS_IP = BIT0;
inline constexpr char TAG[] = "TELEMETRIE";
inline bool sntp_started = false;
inline bool clock_synced = false;

inline void wifi_event(void *, esp_event_base_t base, int32_t id, void *)
{
    if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP)
        xEventGroupSetBits(wifi_events, HAS_IP);
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED)
        xEventGroupClearBits(wifi_events, HAS_IP);
}

inline bool init()
{
    const bool device_auth = config::SERVER_AUTH == config::ServerAuth::DeviceId;
    const bool valid_id = std::strlen(config::DEVICE_ID) == 32 &&
        std::strspn(config::DEVICE_ID, "0123456789abcdefABCDEF") == 32;
    if (!config::WIFI_NAME[0] || (device_auth ? !valid_id : !config::SERVER_KEY[0]) ||
        std::strncmp(config::SERVER_URL, "https://", 8) != 0) {
        ESP_LOGE(TAG, "Completeaza Wi-Fi, autentificarea nodului si adresa HTTPS in configuration.h");
        return false;
    }

    wifi_config_t station{};
    if (sizeof(config::WIFI_NAME) - 1 > sizeof(station.sta.ssid) ||
        sizeof(config::WIFI_PASSWORD) - 1 > sizeof(station.sta.password)) {
        ESP_LOGE(TAG, "Numele retelei sau parola este prea lunga");
        return false;
    }
    std::memcpy(station.sta.ssid, config::WIFI_NAME, sizeof(config::WIFI_NAME) - 1);
    std::memcpy(station.sta.password, config::WIFI_PASSWORD, sizeof(config::WIFI_PASSWORD) - 1);

    ESP_ERROR_CHECK(nvs_flash_init());
    wifi_events = xEventGroupCreate();
    ESP_ERROR_CHECK(wifi_events ? ESP_OK : ESP_ERR_NO_MEM);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    ESP_ERROR_CHECK(esp_netif_create_default_wifi_sta() ? ESP_OK : ESP_ERR_NO_MEM);
    const wifi_init_config_t wifi = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wifi));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event, nullptr));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event, nullptr));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &station));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_MIN_MODEM));
    return true;
}

inline bool ready()
{
    if (!(xEventGroupGetBits(wifi_events) & HAS_IP)) {
        // Retry on the next network cycle if the hotspot is unavailable.
        esp_wifi_connect();
        if (!(xEventGroupWaitBits(wifi_events, HAS_IP, pdFALSE, pdTRUE,
                                  pdMS_TO_TICKS(config::WIFI_WAIT_MS)) & HAS_IP))
            return false;
    }
    if (!sntp_started) {
        esp_sntp_config_t time_config = ESP_NETIF_SNTP_DEFAULT_CONFIG(config::SNTP_SERVER);
        const esp_err_t result = esp_netif_sntp_init(&time_config);
        if (result != ESP_OK) {
            ESP_LOGW(TAG, "Pornirea SNTP: %s", esp_err_to_name(result));
            return false;
        }
        sntp_started = true;
    }
    // TLS validates certificate dates. Wait for the clock to synchronize.
    if (!clock_synced) {
        clock_synced = esp_netif_sntp_sync_wait(pdMS_TO_TICKS(config::WIFI_WAIT_MS)) == ESP_OK &&
                       std::time(nullptr) >= 1704067200;
        if (!clock_synced)
            ESP_LOGW(TAG, "Astept ora de la SNTP (%s)", config::SNTP_SERVER);
    }
    return clock_synced;
}

inline void stop()
{
    if (sntp_started)
        esp_netif_sntp_deinit();
    ESP_ERROR_CHECK(esp_wifi_stop());
}

struct ResponseBody {
    // At most 20 commands are returned by SensorMon. Reject oversized responses.
    char data[4096]{};
    size_t size = 0;
    bool overflow = false;
};

inline esp_err_t collect_body(esp_http_client_event_t *event)
{
    if (event->event_id != HTTP_EVENT_ON_DATA || event->data_len <= 0)
        return ESP_OK;

    auto &body = *static_cast<ResponseBody *>(event->user_data);
    const auto size = static_cast<size_t>(event->data_len);
    if (size >= sizeof(body.data) - body.size) {
        body.overflow = true;
        return ESP_OK;
    }
    if (!body.overflow) {
        std::memcpy(body.data + body.size, event->data, size);
        body.size += size;
        body.data[body.size] = '\0';
    }
    return ESP_OK;
}

inline int request(esp_http_client_method_t method, const char *path,
                   const char *body = nullptr, ResponseBody *response = nullptr)
{
    char url[sizeof(config::SERVER_URL) + 64];
    const int count = std::snprintf(url, sizeof(url), "%s%s", config::SERVER_URL, path);
    if (count < 0 || count >= static_cast<int>(sizeof(url)))
        return 0;

    esp_http_client_config_t options{};
    options.url = url;
    options.method = method;
    if (response) {
        response->data[0] = '\0';
        response->size = 0;
        response->overflow = false;
        options.event_handler = collect_body;
        options.user_data = response;
    }
    options.timeout_ms = config::HTTP_TIMEOUT_MS;
    options.disable_auto_redirect = true;
#ifdef SENSORMON_HAS_LOCAL_CA
    options.cert_pem = server_ca_pem;
#else
    options.crt_bundle_attach = esp_crt_bundle_attach;
#endif
    const auto client = esp_http_client_init(&options);
    if (!client)
        return 0;

    const bool device_auth = config::SERVER_AUTH == config::ServerAuth::DeviceId;
    esp_err_t result = body ? esp_http_client_set_header(client, "Content-Type", "application/json") : ESP_OK;
    if (result == ESP_OK)
        result = esp_http_client_set_header(client, device_auth ? "X-Sensor-ID" : "X-Sensor-Key",
                                            device_auth ? config::DEVICE_ID : config::SERVER_KEY);
    if (result == ESP_OK && body)
        result = esp_http_client_set_post_field(client, body, std::strlen(body));
    if (result == ESP_OK)
        result = esp_http_client_perform(client);
    const bool complete = !response ||
        (!response->overflow && esp_http_client_is_complete_data_received(client));
    const int status = result == ESP_OK && complete ? esp_http_client_get_status_code(client) : 0;
    if (result != ESP_OK)
        ESP_LOGW(TAG, "Cererea HTTPS a esuat: %s", esp_err_to_name(result));
    esp_http_client_cleanup(client);
    return status;
}

inline int post(const char *path, const char *body)
{
    return request(HTTP_METHOD_POST, path, body);
}

inline bool upload(const Sample &sample)
{
    wifi_ap_record_t ap{};
    const bool has_rssi = esp_wifi_sta_get_ap_info(&ap) == ESP_OK;
    char rssi[12] = "null";
    if (has_rssi)
        std::snprintf(rssi, sizeof(rssi), "%d", ap.rssi);

    char gps[64] = "null,null";
    if (config::SEND_LOCATION)
        std::snprintf(gps, sizeof(gps), "%.6f,%.6f", config::LATITUDE, config::LONGITUDE);

    // Keep the capture time even after a delayed Wi-Fi reconnection.
    const std::time_t epoch = std::time(nullptr) - (esp_timer_get_time() - sample.measured_us) / 1000000;
    std::tm utc{};
    char timestamp[24];
    if (!gmtime_r(&epoch, &utc) || !std::strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &utc))
        return false;
    // Send JSON null for unfitted sensors or a failed optional measurement.
    char humidity[24] = "null";
    char movement[24] = "null";
    if (sample.humidity)
        std::snprintf(humidity, sizeof(humidity), "%.2f", *sample.humidity);
    if (sample.movement)
        std::snprintf(movement, sizeof(movement), "%u", *sample.movement);
    char measure[160];
    const int size = std::snprintf(measure, sizeof(measure), "%.2f,%.2f,%s,%s,%.2f",
                                   sample.temperature, sample.pressure, humidity,
                                   movement, sample.light);
    if (size < 0 || size >= static_cast<int>(sizeof(measure)))
        return false;
    const bool device_auth = config::SERVER_AUTH == config::ServerAuth::DeviceId;
    char identity[48] = "null";
    if (device_auth)
        std::snprintf(identity, sizeof(identity), "\"%.32s\"", config::DEVICE_ID);
    char body[512];
    const int length = std::snprintf(body, sizeof(body),
        "{\"matrix\":[[\"sensor_uuid\",\"bank_id\",\"sensor_number\",\"timestamp\","
        "\"temperature_c\",\"pressure_hpa\",\"humidity_pct\",\"movement\",\"light_lux\","
        "\"latitude\",\"longitude\",\"rssi\",\"size\"],"
        "[%s,%d,%d,\"%s\",%s,%s,%s,%d]]}",
        identity, config::BANK_ID, config::SENSOR_NUMBER, timestamp,
        measure, gps, rssi, size);
    if (length < 0 || length >= static_cast<int>(sizeof(body)))
        return false;

    const int64_t started = esp_timer_get_time();
    const int status = post("/api/ingest/matrix", body);
    if (status < 200 || status >= 300) {
        ESP_LOGW(TAG, "Serverul nu a confirmat citirea (HTTP %d)", status);
        return false;
    }
    ESP_LOGI(TAG, "Citire trimisa (banca %d, modul %d)", config::BANK_ID, config::SENSOR_NUMBER);
    if (device_auth && config::REPORT_PING) {
        const double elapsed = (esp_timer_get_time() - started) / 1000.0;
        char ping[48];
        std::snprintf(ping, sizeof(ping), "{\"pingMs\":%.1f}", elapsed);
        const int reply = post("/api/device/ping", ping);
        if (reply < 200 || reply >= 300)
            ESP_LOGW(TAG, "Ping neconfirmat (HTTP %d)", reply);
    }
    return true;
}

} // namespace telemetry

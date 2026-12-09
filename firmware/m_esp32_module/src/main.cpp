#include <algorithm>
#include <atomic>
#include <cmath>

#include "configuration.h"
#include "sensors.h"
#include "startup.h"
#include "freertos/semphr.h"
#include "telemetry.h"

namespace {

constexpr char TAG[] = "MODUL";
std::atomic<unsigned> motion_events{0};
std::atomic<bool> pir_ready{!config::HAS_SR602};
SemaphoreHandle_t sample_lock;
telemetry::Sample latest{};
bool sample_available = false;

void motion_task(void *)
{
    vTaskDelay(pdMS_TO_TICKS(config::PIR_WARMUP_MS));
    int previous = 0;
    TickType_t last_poll = xTaskGetTickCount();

    while (true) {
        const int current = sensors::SR602_Read();
        if (current && !previous)
            motion_events.fetch_add(1, std::memory_order_relaxed);
        previous = current;
        pir_ready.store(true, std::memory_order_release);
        xTaskDelayUntil(&last_poll, pdMS_TO_TICKS(config::PIR_READ_MS));
    }
}

double estimate_lux(int adc)
{
    // Interpolare logaritmica intre cele doua puncte ale calibrarii locale.
    const double position = static_cast<double>(adc - config::LDR_ADC_DIM) /
                            (config::LDR_ADC_BRIGHT - config::LDR_ADC_DIM);
    return config::LDR_LUX_DIM * std::pow(config::LDR_LUX_BRIGHT / config::LDR_LUX_DIM,
                                          std::clamp(position, 0.0, 1.0));
}

esp_err_t read_humidity(float &humidity)
{
    if (!startup::USE_AHT20_MOS) {
        if (!sensors::aht_dev) {
            const esp_err_t initialized = sensors::AHT20_Init();
            if (initialized != ESP_OK)
                return initialized;
        }
        return sensors::AHT20_ReadAverage(&humidity);
    }

    startup::power(startup::MOS_AHT20_GPIO, true);
    vTaskDelay(pdMS_TO_TICKS(150)); // Asteptam alimentarea inainte de proba pe I2C.
    esp_err_t result = sensors::AHT20_Init();
    if (result == ESP_OK)
        result = sensors::AHT20_ReadAverage(&humidity);
    if (sensors::aht_dev) {
        ESP_ERROR_CHECK(i2c_master_bus_rm_device(sensors::aht_dev));
        sensors::aht_dev = nullptr;
    }
    startup::power(startup::MOS_AHT20_GPIO, false);
    return result;
}

void upload_task(void *)
{
    const TickType_t period = pdMS_TO_TICKS(config::UPLOAD_MS);
    int64_t last_sent_us = -1;
    while (true) {
        const TickType_t started = xTaskGetTickCount();
        xSemaphoreTake(sample_lock, portMAX_DELAY);
        telemetry::Sample sample = latest;
        const bool available = sample_available;
        xSemaphoreGive(sample_lock);

        if (available && sample.measured_us != last_sent_us &&
            pir_ready.load(std::memory_order_acquire) && telemetry::ready()) {
            // Wi-Fi si SNTP pot dura. Luam cea mai recenta citire dupa reconectare.
            xSemaphoreTake(sample_lock, portMAX_DELAY);
            sample = latest;
            const bool fresh = sample_available && sample.measured_us != last_sent_us;
            xSemaphoreGive(sample_lock);

            if (fresh) {
                sample.movement = motion_events.load(std::memory_order_relaxed);
                if (telemetry::upload(sample)) {
                    motion_events.fetch_sub(sample.movement, std::memory_order_relaxed);
                    last_sent_us = sample.measured_us;
                }
            }
        }
        // Daca hotspotul cade, pastram citirea cea mai recenta si numarul de miscari.
        const TickType_t elapsed = xTaskGetTickCount() - started;
        vTaskDelay(elapsed < period ? period - elapsed : period);
    }
}

} // namespace

extern "C" void app_main()
{
    static_assert(config::BANK_ID >= 1 && config::BANK_ID <= 12);
    static_assert(config::SENSOR_NUMBER >= 1 && config::SENSOR_NUMBER <= 25);
    static_assert(config::LDR_ADC_BRIGHT != config::LDR_ADC_DIM);
    static_assert(config::LDR_LUX_DIM > 0 && config::LDR_LUX_BRIGHT > config::LDR_LUX_DIM);
    static_assert(pdMS_TO_TICKS(config::PIR_READ_MS) > 0 && pdMS_TO_TICKS(config::UPLOAD_MS) > 0);
    static_assert(config::BMP_READ_MS > 0 && config::AHT_READ_MS > 0 && config::LDR_READ_MS > 0);
    static_assert(!config::SEND_LOCATION ||
                  (config::LATITUDE >= -90 && config::LATITUDE <= 90 &&
                   config::LONGITUDE >= -180 && config::LONGITUDE <= 180));

    startup::init();
    sensors::LDR_Init();
    sensors::BMP280_Init();
    sample_lock = xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(sample_lock ? ESP_OK : ESP_ERR_NO_MEM);

    if (config::HAS_SR602) {
        sensors::SR602_Init();
        ESP_ERROR_CHECK(xTaskCreate(motion_task, "SR602", 2048, nullptr, 5, nullptr) ==
                        pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
    }
    if (telemetry::init())
        ESP_ERROR_CHECK(xTaskCreate(upload_task, "HTTPS", 8192, nullptr, 4, nullptr) ==
                        pdPASS ? ESP_OK : ESP_ERR_NO_MEM);

    telemetry::Sample sample{};
    bool bmp_ok = false, aht_ok = false, ldr_ok = false;
    int64_t next_bmp = 0, next_aht = 0, next_ldr = 0;
    while (true) {
        bool updated = false;
        if (esp_timer_get_time() >= next_bmp) {
            next_bmp = esp_timer_get_time() + config::BMP_READ_MS * 1000LL;
            bmp_ok = sensors::BMP280_ReadAverage(&sample.temperature, &sample.pressure) == ESP_OK;
            updated = true;
            if (!bmp_ok)
                ESP_LOGW(TAG, "Citirea BMP280 a esuat");
        }
        if (esp_timer_get_time() >= next_aht) {
            next_aht = esp_timer_get_time() + config::AHT_READ_MS * 1000LL;
            aht_ok = read_humidity(sample.humidity) == ESP_OK;
            updated = true;
            if (!aht_ok)
                ESP_LOGW(TAG, "Citirea AHT20 a esuat");
        }
        if (esp_timer_get_time() >= next_ldr) {
            next_ldr = esp_timer_get_time() + config::LDR_READ_MS * 1000LL;
            if (startup::USE_LDR_MOS) {
                startup::power(startup::MOS_LDR_GPIO, true);
                vTaskDelay(pdMS_TO_TICKS(config::LDR_SETTLE_MS));
            }
            sample.light = estimate_lux(sensors::LDR_Read());
            if (startup::USE_LDR_MOS)
                startup::power(startup::MOS_LDR_GPIO, false);
            ldr_ok = true;
            updated = true;
        }

        if (updated) {
            xSemaphoreTake(sample_lock, portMAX_DELAY);
            sample_available = bmp_ok && aht_ok && ldr_ok;
            if (sample_available) {
                sample.measured_us = esp_timer_get_time();
                latest = sample;
            }
            xSemaphoreGive(sample_lock);
            if (sample_available)
                ESP_LOGI(TAG, "Temperatura %.2f C | Presiune %.2f hPa | Umiditate %.2f %% | Lumina %.2f lux",
                         sample.temperature, sample.pressure, sample.humidity, sample.light);
        }
        // Dormim pana la urmatoarea citire. PIR si Wi-Fi ruleaza separat.
        const int64_t remaining = std::min({next_bmp, next_aht, next_ldr}) - esp_timer_get_time();
        vTaskDelay(remaining > 0 ? std::max<TickType_t>(1, pdMS_TO_TICKS(remaining / 1000)) : 1);
    }
}

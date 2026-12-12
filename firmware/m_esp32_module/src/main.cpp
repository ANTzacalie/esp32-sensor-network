#include <algorithm>
#include <cinttypes>
#include <cmath>

#include "commands.h"
#include "configuration.h"
#include "esp_attr.h"
#include "sensors.h"
#include "startup.h"
#include "telemetry.h"

namespace {

constexpr char TAG[] = "MODULE";
constexpr int64_t CYCLE_US = config::UPLOAD_MS * 1000LL;
constexpr bool USE_COMMANDS = config::SERVER_AUTH == config::ServerAuth::DeviceId;
constexpr uint32_t CYCLE_MARKER = 0x534D4F4E;
struct CycleSchedule {
    uint32_t marker;
    std::time_t next_upload;
};
// Keep the next upload time across a command-triggered software reset.
RTC_NOINIT_ATTR CycleSchedule schedule;

double estimate_lux(int adc)
{
    // Interpolate logarithmically between the two calibration points.
    const double position = static_cast<double>(adc - config::LDR_ADC_DIM) /
                            (config::LDR_ADC_BRIGHT - config::LDR_ADC_DIM);
    return config::LDR_LUX_DIM * std::pow(config::LDR_LUX_BRIGHT / config::LDR_LUX_DIM,
                                          std::clamp(position, 0.0, 1.0));
}

esp_err_t read_humidity(float &humidity)
{
    if (!sensors::aht_dev) {
        const esp_err_t initialized = sensors::AHT20_Init();
        if (initialized != ESP_OK)
            return initialized;
    }
    return sensors::AHT20_ReadAverage(&humidity);
}

unsigned observe_motion()
{
    if (startup::SWITCH_PIR)
        startup::power(startup::PIR_SWITCH_GPIO, true);
    // Warm up after every power-on. Ignore changes during stabilization.
    vTaskDelay(pdMS_TO_TICKS(config::PIR_WARMUP_MS));
    unsigned events = 0;
    int previous = 0;
    TickType_t last_poll = xTaskGetTickCount();
    const TickType_t start = last_poll;
    while (xTaskGetTickCount() - start < pdMS_TO_TICKS(config::PIR_OBSERVATION_MS)) {
        const int current = sensors::SR602_Read();
        if (current && !previous)
            ++events;
        previous = current;
        xTaskDelayUntil(&last_poll, pdMS_TO_TICKS(config::PIR_READ_MS));
    }

    if (startup::SWITCH_PIR)
        startup::power(startup::PIR_SWITCH_GPIO, false);
    return events;
}

bool sample_sensors(telemetry::Sample &sample)
{
    // Retry initialization next cycle after a wiring or bus error.
    static bool bmp_ready = false;
    if (!bmp_ready) {
        const esp_err_t result = sensors::BMP280_Init();
        if (result != ESP_OK) {
            ESP_LOGW(TAG, "Unable to initialize the BMP280: %s", esp_err_to_name(result));
            return false;
        }
        bmp_ready = true;
    }

    if (config::HAS_SR602)
        sample.movement = observe_motion();

    if (sensors::BMP280_ReadAverage(&sample.temperature, &sample.pressure) != ESP_OK) {
        ESP_LOGW(TAG, "BMP280 reading failed");
        return false;
    }

    if (config::HAS_AHT20) {
        float humidity;
        if (read_humidity(humidity) == ESP_OK)
            sample.humidity = humidity;
        else
            ESP_LOGW(TAG, "AHT20 reading failed; humidity is unavailable");
    }

    if (startup::SWITCH_LDR) {
        startup::power(startup::LDR_SWITCH_GPIO, true);
        vTaskDelay(pdMS_TO_TICKS(config::LDR_SETTLE_MS));
    }
    sample.light = estimate_lux(sensors::LDR_Read());
    if (startup::SWITCH_LDR)
        startup::power(startup::LDR_SWITCH_GPIO, false);
    sample.measured_us = esp_timer_get_time();
    ESP_LOGI(TAG, "Temperature %.2f C | Pressure %.2f hPa | Light %.2f lux",
             sample.temperature, sample.pressure, sample.light);
    return true;
}

void sleep_until(int64_t deadline)
{
    // Blocking here lets idle/tickless enter automatic light sleep. Wi-Fi can still handle DTIM.
    for (int64_t remaining = deadline - esp_timer_get_time(); remaining > 0;
         remaining = deadline - esp_timer_get_time()) {
        vTaskDelay(std::max<TickType_t>(1, pdMS_TO_TICKS(remaining / 1000)));
    }
}

void sample_task(void *)
{
    const bool wifi = telemetry::init();
    if constexpr (config::DEEP_SLEEP) {
        // Poll first. If a reset command reboots the chip, the receipt is acknowledged
        // on the next boot and that boot continues with this cycle's one sample.
        const bool connected = wifi && telemetry::ready();
        if (connected && USE_COMMANDS)
            commands::poll();

        telemetry::Sample sample{};
        if (sample_sensors(sample) && connected && telemetry::ready())
            telemetry::upload(sample);
        if (wifi)
            telemetry::stop();

        // The four-hour period includes time spent awake. Leave a small positive sleep
        // interval if this cycle overruns, for example during a shortened bench test.
        const auto remaining = std::max<int64_t>(100000, CYCLE_US - esp_timer_get_time());
        ESP_LOGI(TAG, "Wi-Fi off. Entering deep sleep for %" PRId64 " ms", remaining / 1000);
        startup::deep_sleep(static_cast<uint64_t>(remaining));
    }

    if (wifi && USE_COMMANDS && esp_reset_reason() == ESP_RST_SW && schedule.marker == CYCLE_MARKER) {
        // Confirm the reset as soon as the connection is back, even though no upload is due.
        if (telemetry::ready()) {
            commands::poll();
            const auto remaining = (schedule.next_upload - std::time(nullptr)) * 1000000LL;
            if (remaining > 0 && remaining <= CYCLE_US)
                sleep_until(esp_timer_get_time() + remaining);
        }
    }

    while (true) {
        const int64_t started = esp_timer_get_time();
        telemetry::Sample sample{};
        const bool measured = sample_sensors(sample);
        if (wifi && telemetry::ready()) {
            if (measured)
                telemetry::upload(sample);
            if (USE_COMMANDS) {
                // Commit our cadence before the command handler can restart the chip.
                const int64_t remaining = std::max<int64_t>(0, started + CYCLE_US - esp_timer_get_time());
                schedule = {CYCLE_MARKER, std::time(nullptr) + (remaining + 999999) / 1000000};
                commands::poll();
            }
        }
        sleep_until(started + CYCLE_US);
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
    static_assert(config::PIR_WARMUP_MS > 0 && config::PIR_OBSERVATION_MS >= config::PIR_READ_MS);
    static_assert(!config::SEND_LOCATION ||
                  (config::LATITUDE >= -90 && config::LATITUDE <= 90 &&
                   config::LONGITUDE >= -180 && config::LONGITUDE <= 180));

    startup::init();
    sensors::LDR_Init();
    if (config::HAS_SR602)
        sensors::SR602_Init();
    ESP_ERROR_CHECK(xTaskCreate(sample_task, "SensorMon", 8192, nullptr, 4, nullptr) ==
                    pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
}

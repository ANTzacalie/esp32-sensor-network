#pragma once

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_pm.h"
#include "esp_sleep.h"
#include "configuration.h"

namespace startup {

// The updated board uses active-high low-side NPN switches.
constexpr gpio_num_t LDR_SWITCH_GPIO = GPIO_NUM_25;
constexpr gpio_num_t PIR_SWITCH_GPIO = GPIO_NUM_23;
constexpr bool SWITCH_ACTIVE_HIGH = true;
constexpr bool SWITCH_LDR = config::SWITCHED_BOARD;
constexpr bool SWITCH_PIR = config::SWITCHED_BOARD;

inline void power(gpio_num_t pin, bool enabled)
{
    ESP_ERROR_CHECK(gpio_set_level(pin, enabled == SWITCH_ACTIVE_HIGH ? 1 : 0));
}

inline void init_output(gpio_num_t pin, bool enabled)
{
    // Set the output latch before enabling the pin to avoid a power-on pulse.
    power(pin, enabled);
    ESP_ERROR_CHECK(gpio_set_direction(pin, GPIO_MODE_OUTPUT));
}

inline void init()
{
    if (SWITCH_LDR)
        init_output(LDR_SWITCH_GPIO, false);
    if (SWITCH_PIR)
        init_output(PIR_SWITCH_GPIO, false);
    // Load the off level and output direction before releasing any retained pads.
    gpio_deep_sleep_hold_dis();
    if (SWITCH_LDR)
        ESP_ERROR_CHECK(gpio_hold_dis(LDR_SWITCH_GPIO));
    if (SWITCH_PIR)
        ESP_ERROR_CHECK(gpio_hold_dis(PIR_SWITCH_GPIO));

    // Scale the CPU down during idle. FreeRTOS wakes for the next scheduled task.
    // Wi-Fi wakes at the hotspot's DTIM; switched sensors stay off between cycles.
    const esp_pm_config_t pm = {
        .max_freq_mhz = config::CPU_MAX_MHZ,
        .min_freq_mhz = config::CPU_MIN_MHZ,
        .light_sleep_enable = config::LIGHT_SLEEP,
    };
    const esp_err_t result = esp_pm_configure(&pm);
    if (result != ESP_OK)
        ESP_LOGW("STARTUP", "Unable to configure power management: %s", esp_err_to_name(result));
}

[[noreturn]] inline void deep_sleep(uint64_t duration_us)
{
    // Keep both switched sensor rails off when the digital peripheral domain loses power.
    if (SWITCH_LDR) {
        power(LDR_SWITCH_GPIO, false);
        ESP_ERROR_CHECK(gpio_hold_en(LDR_SWITCH_GPIO));
    }
    if (SWITCH_PIR) {
        power(PIR_SWITCH_GPIO, false);
        ESP_ERROR_CHECK(gpio_hold_en(PIR_SWITCH_GPIO));
    }
    if (SWITCH_LDR || SWITCH_PIR)
        gpio_deep_sleep_hold_en();

    ESP_ERROR_CHECK(esp_sleep_enable_timer_wakeup(duration_us));
    esp_deep_sleep_start();
}

} // namespace startup

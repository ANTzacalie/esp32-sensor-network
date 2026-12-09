#pragma once

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_pm.h"
#include "configuration.h"

namespace startup {

// Verifica schema placii inainte de activare. Polaritatea depinde de driverul MOS.
constexpr gpio_num_t MOS_LDR_GPIO = GPIO_NUM_25;
constexpr gpio_num_t MOS_AHT20_GPIO = GPIO_NUM_26;
constexpr gpio_num_t MOS_SR602_GPIO = GPIO_NUM_32;
constexpr bool MOS_ACTIVE_HIGH = true;
constexpr bool USE_LDR_MOS = false;
constexpr bool USE_AHT20_MOS = false;
constexpr bool USE_SR602_MOS = false;

inline void power(gpio_num_t pin, bool enabled)
{
    ESP_ERROR_CHECK(gpio_set_level(pin, enabled == MOS_ACTIVE_HIGH ? 1 : 0));
}

inline void init_output(gpio_num_t pin, bool enabled)
{
    // Setam nivelul inainte de a activa iesirea pentru a evita un impuls la pornire.
    power(pin, enabled);
    ESP_ERROR_CHECK(gpio_set_direction(pin, GPIO_MODE_OUTPUT));
}

inline void init()
{
    if (USE_LDR_MOS)
        init_output(MOS_LDR_GPIO, false);
    if (USE_AHT20_MOS)
        init_output(MOS_AHT20_GPIO, false);
    if (USE_SR602_MOS)
        init_output(MOS_SR602_GPIO, config::HAS_SR602);

    // CPU coboara la minim in repaus. FreeRTOS trezeste placa pentru urmatorul task.
    // Nu folosim deep sleep: ar opri legatura Wi-Fi si supravegherea PIR.
    const esp_pm_config_t pm = {
        .max_freq_mhz = config::CPU_MAX_MHZ,
        .min_freq_mhz = config::CPU_MIN_MHZ,
        .light_sleep_enable = config::LIGHT_SLEEP,
    };
    const esp_err_t result = esp_pm_configure(&pm);
    if (result != ESP_OK)
        ESP_LOGW("STARTUP", "Configurarea consumului: %s", esp_err_to_name(result));
}

} // namespace startup

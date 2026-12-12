#pragma once

#include <cinttypes>
#include <cmath>
#include <memory>
#include <new>

#include "cJSON.h"
#include "esp_system.h"
#include "nvs.h"

#include "telemetry.h"

namespace commands {

inline constexpr char TAG[] = "COMMANDS";
inline constexpr char QUEUE_PATH[] = "/api/device/commands";

// The receipt is bound to this installation and device, even after a firmware update.
struct Receipt {
    uint64_t id;
    char server[192];
    char device[33];
};

inline esp_err_t read_receipt(Receipt &receipt)
{
    nvs_handle_t nvs;
    esp_err_t result = nvs_open("commands", NVS_READONLY, &nvs);
    if (result != ESP_OK)
        return result;
    size_t size = sizeof(receipt);
    result = nvs_get_blob(nvs, "reset", &receipt, &size);
    nvs_close(nvs);
    return result == ESP_OK && size != sizeof(receipt) ? ESP_ERR_INVALID_SIZE : result;
}

inline esp_err_t write_receipt(const Receipt *receipt)
{
    nvs_handle_t nvs;
    esp_err_t result = nvs_open("commands", NVS_READWRITE, &nvs);
    if (result != ESP_OK)
        return result;

    result = receipt ? nvs_set_blob(nvs, "reset", receipt, sizeof(*receipt)) : nvs_erase_key(nvs, "reset");
    if (result == ESP_OK)
        result = nvs_commit(nvs);
    nvs_close(nvs);
    return result;
}

using Queue = std::unique_ptr<cJSON, decltype(&cJSON_Delete)>;

inline Queue fetch_queue()
{
    auto response = std::unique_ptr<telemetry::ResponseBody>(new (std::nothrow) telemetry::ResponseBody);
    if (!response)
        return Queue(nullptr, cJSON_Delete);

    const int status = telemetry::request(HTTP_METHOD_GET, QUEUE_PATH, nullptr, response.get());
    if (status != 200) {
        ESP_LOGW(TAG, "Command poll failed (HTTP %d)", status);
        return Queue(nullptr, cJSON_Delete);
    }
    Queue queue(cJSON_ParseWithLengthOpts(response->data, response->size + 1, nullptr, true), cJSON_Delete);
    if (!cJSON_IsArray(queue.get())) {
        ESP_LOGW(TAG, "Invalid command response");
        queue.reset();
    }
    return queue;
}

inline uint64_t command_id(const cJSON *item)
{
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(item, "id");
    // cJSON represents numbers as doubles. Accept only integers it can represent exactly.
    if (!cJSON_IsNumber(id) || !(id->valuedouble >= 1 && id->valuedouble <= 9007199254740991.0) ||
        std::trunc(id->valuedouble) != id->valuedouble)
        return 0;
    return static_cast<uint64_t>(id->valuedouble);
}

inline bool is_local_reset(const char *command)
{
    char expected[64];
    std::snprintf(expected, sizeof(expected), "RESET BANK[%d]", config::BANK_ID);
    if (!std::strcmp(command, expected))
        return true;
    std::snprintf(expected, sizeof(expected), "RESTART BANK[%d]", config::BANK_ID);
    if (!std::strcmp(command, expected))
        return true;
    std::snprintf(expected, sizeof(expected), "RESET SENSOR[%d] FROM BANK[%d]",
                  config::SENSOR_NUMBER, config::BANK_ID);
    return std::strcmp(command, expected) == 0;
}

inline bool acknowledge(const Receipt &receipt)
{
    char path[64];
    std::snprintf(path, sizeof(path), "%s/%" PRIu64 "/ack", QUEUE_PATH, receipt.id);
    const int status = telemetry::request(HTTP_METHOD_POST, path);
    if (status >= 200 && status < 300)
        return true;

    // Older servers return 404 on an ACK replay. Check the queue before dropping the receipt.
    if (status == 404) {
        const auto queue = fetch_queue();
        if (queue) {
            const cJSON *item;
            cJSON_ArrayForEach(item, queue.get()) {
                const uint64_t id = command_id(item);
                if (!id || id == receipt.id)
                    return false;
            }
            return true;
        }
    }
    ESP_LOGW(TAG, "Reset receipt %" PRIu64 " is pending (HTTP %d)", receipt.id, status);
    return false;
}

inline void poll()
{
    Receipt receipt{};
    const esp_err_t stored = read_receipt(receipt);
    if (stored == ESP_OK &&
        receipt.id != 0 &&
        std::strncmp(receipt.server, config::SERVER_URL, sizeof(receipt.server)) == 0 &&
        std::strncmp(receipt.device, config::DEVICE_ID, sizeof(receipt.device)) == 0) {
        // Only a subsequent boot reaches the ACK. A failed ACK never reboots the module again.
        if (acknowledge(receipt)) {
            const esp_err_t erased = write_receipt(nullptr);
            if (erased == ESP_OK)
                ESP_LOGI(TAG, "Reset confirmed: %" PRIu64, receipt.id);
            else
                ESP_LOGW(TAG, "Unable to clear reset receipt: %s", esp_err_to_name(erased));
        }
        return;
    }
    if (stored != ESP_ERR_NVS_NOT_FOUND) {
        if (stored != ESP_OK && stored != ESP_ERR_INVALID_SIZE &&
            stored != ESP_ERR_NVS_INVALID_LENGTH && stored != ESP_ERR_NVS_TYPE_MISMATCH) {
            ESP_LOGW(TAG, "Unable to read reset receipt: %s", esp_err_to_name(stored));
            return;
        }
        const esp_err_t cleared = write_receipt(nullptr);
        if (cleared != ESP_OK) {
            ESP_LOGW(TAG, "Unable to clear outdated reset receipt: %s", esp_err_to_name(cleared));
            return;
        }
    }

    const auto queue = fetch_queue();
    if (!queue)
        return;
    const cJSON *item;
    cJSON_ArrayForEach(item, queue.get()) {
        const uint64_t id = command_id(item);
        const cJSON *text = cJSON_GetObjectItemCaseSensitive(item, "command");
        if (!id || !cJSON_IsString(text) || !is_local_reset(text->valuestring))
            continue;

        receipt = {};
        receipt.id = id;
        static_assert(sizeof(config::SERVER_URL) <= sizeof(receipt.server));
        static_assert(sizeof(config::DEVICE_ID) <= sizeof(receipt.device));
        std::memcpy(receipt.server, config::SERVER_URL, sizeof(config::SERVER_URL));
        std::memcpy(receipt.device, config::DEVICE_ID, sizeof(config::DEVICE_ID));
        // Commit first so the next boot can confirm completion even if Wi-Fi is down.
        const esp_err_t saved = write_receipt(&receipt);
        if (saved != ESP_OK) {
            ESP_LOGE(TAG, "Reset not executed: unable to persist receipt (%s)", esp_err_to_name(saved));
            return;
        }
        ESP_LOGI(TAG, "Rebooting for command %" PRIu64, id);
        esp_restart();
    }
}

} // namespace commands

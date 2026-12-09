idf_component_register(
    SRCS "main.cpp"
    INCLUDE_DIRS "../include"
    PRIV_REQUIRES esp_adc esp_driver_gpio esp_driver_i2c esp_event esp_http_client
                  esp_netif esp_pm esp_timer esp_wifi mbedtls nvs_flash
)

# Pentru un server local se include certificatul public al CA, fara cheia privata.
set(server_ca "${CMAKE_CURRENT_LIST_DIR}/../certificates/server-ca.pem")
if(EXISTS "${server_ca}")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${server_ca}")
    file(READ "${server_ca}" server_ca_pem)
    file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/server_ca.h"
         CONTENT [=[inline constexpr char server_ca_pem[] = R"PEM(@server_ca_pem@)PEM";]=] @ONLY)
    target_include_directories(${COMPONENT_LIB} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE SENSORMON_HAS_LOCAL_CA=1)
endif()

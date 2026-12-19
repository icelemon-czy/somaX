idf_component_register(
    SRCS
        "app_main.c"
        "bringup_audio.c"
        "bringup_input.c"
        "bringup_ui.c"
        "somax_config.c"
        "somax_net.c"
        "somax_proto.c"
        "somax_ws.c"
        "somax_audio.c"
        "somax_ui.c"
    INCLUDE_DIRS "."
    REQUIRES
        esp_psram
        spi_flash
        esp_adc
        esp_timer
        driver
        nvs_flash
        esp_wifi
        esp_event
        esp_netif
        freertos
        esp_ringbuf
)

# LVGL 9.6 deprecates lv_obj_add/clear_flag; keep Stage 0 code compiling cleanly.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-deprecated-declarations -Wno-format-truncation)

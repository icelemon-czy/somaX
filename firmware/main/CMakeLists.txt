idf_component_register(
    SRCS
        "app_main.c"
        "bringup_audio.c"
        "bringup_input.c"
        "bringup_ui.c"
        "lulu_config.c"
        "lulu_provisioning.c"
        "lulu_net.c"
        "lulu_proto.c"
        "lulu_ws.c"
        "lulu_audio.c"
        "lulu_aec.c"
        "lulu_ui.c"
        "floorplan_map_img.c"
        "lulu_cam.c"
        "lulu_csi.c"
        "fonts/lulu_fonts.c"
        "fonts/lulu_font_serif_14.c"
        "fonts/lulu_font_serif_18.c"
        "fonts/lulu_font_serif_24.c"
    INCLUDE_DIRS "." "fonts" "ui"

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
        esp-sr
        esp_http_client
        esp_http_server
)

# LVGL 9.6 deprecates lv_obj_add/clear_flag; keep Stage 0 code compiling cleanly.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-deprecated-declarations -Wno-format-truncation)

# Compile-time character selection (Kconfig choice LULU_UI_CHARACTER):
# only the chosen character's sprites are compiled and linked into the app.
if(CONFIG_LULU_UI_CHARACTER_LULU_CHRISTMAS)
    target_sources(${COMPONENT_LIB} PRIVATE
        "ui/characters/lulu/lulu_player.c"
        "ui/characters/lulu_christmas/xmas_clip_statics.c"
        "ui/characters/lulu_christmas/xmas_clip_01_gift_hug.c"
        "ui/characters/lulu_christmas/xmas_clip_02_hat_adjust.c"
        "ui/characters/lulu_christmas/xmas_clip_03_look_around.c"
        "ui/characters/lulu_christmas/xmas_clip_04_happy_wave.c"
        "ui/characters/lulu_christmas/xmas_tree_img.c")
elseif(CONFIG_LULU_UI_CHARACTER_SHIBA)
    target_sources(${COMPONENT_LIB} PRIVATE
        "ui/characters/lulu/lulu_player.c"
        "ui/characters/shiba/shiba_clip_statics.c"
        "ui/characters/shiba/shiba_clip_01_scratch_head.c"
        "ui/characters/shiba/shiba_clip_02_yawn_stretch.c"
        "ui/characters/shiba/shiba_clip_03_look_around.c"
        "ui/characters/shiba/shiba_clip_04_happy_speak.c"
        "ui/characters/shiba/shiba_clip_05_comfort.c"
        "ui/characters/shiba/shiba_clip_06_pleased.c"
        "ui/characters/shiba/shiba_clip_07_think.c"
        "ui/characters/shiba/shiba_mouth_overlays.c")
    target_add_binary_data(${COMPONENT_LIB} "ui/characters/shiba/shiba_clip_05_comfort.bin" BINARY)
    target_add_binary_data(${COMPONENT_LIB} "ui/characters/shiba/shiba_clip_06_pleased.bin" BINARY)
    target_add_binary_data(${COMPONENT_LIB} "ui/characters/shiba/shiba_clip_07_think.bin" BINARY)
elseif(NOT CONFIG_LULU_UI_CHARACTER_XIAOBAN)
    target_sources(${COMPONENT_LIB} PRIVATE
        "ui/characters/lulu/lulu_player.c"
        "ui/characters/lulu/lulu_clip_statics.c"
        "ui/characters/lulu/lulu_clip_01_scratch_head.c"
        "ui/characters/lulu/lulu_clip_02_yawn_stretch.c"
        "ui/characters/lulu/lulu_clip_03_look_around.c"
        "ui/characters/lulu/lulu_clip_04_happy_speak.c")
endif()

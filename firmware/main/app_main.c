#include <stdio.h>
#include <string.h>
#include "esp_chip_info.h"
#include "esp_flash.h"
#include "esp_heap_caps.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include "freertos/task.h"
#include "sdkconfig.h"

#include "bringup_state.h"
#include "bringup_audio.h"
#include "bringup_input.h"
#include "bringup_ui.h"

#if !CONFIG_SOMAX_BRINGUP_ONLY
#include "somax_config.h"
#include "somax_net.h"
#include "somax_ws.h"
#include "somax_audio.h"
#include "somax_ui.h"
#include "somax_proto.h"
#endif

static const char *TAG = "somax";

static bringup_state_t s_state;
static portMUX_TYPE s_state_mux = portMUX_INITIALIZER_UNLOCKED;

void bringup_state_init(void)
{
    portENTER_CRITICAL(&s_state_mux);
    memset(&s_state, 0, sizeof(s_state));
    snprintf(s_state.last_btn_name, sizeof(s_state.last_btn_name), "(none)");
    snprintf(s_state.last_btn_event, sizeof(s_state.last_btn_event), "-");
    snprintf(s_state.last_btn_d5, sizeof(s_state.last_btn_d5), "Press SET/MODE/VOL-/VOL+");
    snprintf(s_state.led_state, sizeof(s_state.led_state), "Pending");
    s_state.mic_left_db = -96.0f;
    s_state.mic_right_db = -96.0f;
    s_state.pa_muted = true;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_get(bringup_state_t *out)
{
    portENTER_CRITICAL(&s_state_mux);
    *out = s_state;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_sys(const char *chip, uint32_t flash_mb, uint32_t psram_mb, const char *idf_ver)
{
    portENTER_CRITICAL(&s_state_mux);
    snprintf(s_state.chip_name, sizeof(s_state.chip_name), "%s", chip);
    s_state.flash_size_mb = flash_mb;
    s_state.psram_size_mb = psram_mb;
    snprintf(s_state.idf_ver, sizeof(s_state.idf_ver), "%s", idf_ver);
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_backlight(int gpio_num, esp_err_t probe_err)
{
    portENTER_CRITICAL(&s_state_mux);
    s_state.backlight_gpio = gpio_num;
    s_state.backlight_probe_err = probe_err;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_touch(bool pressed, int32_t x, int32_t y, bool inc_count)
{
    portENTER_CRITICAL(&s_state_mux);
    s_state.touch_pressed = pressed;
    s_state.touch_x = x;
    s_state.touch_y = y;
    if (inc_count) s_state.touch_count++;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_adc(int raw, int mv, bool calibrated)
{
    portENTER_CRITICAL(&s_state_mux);
    s_state.adc_raw = raw;
    s_state.adc_mv = mv;
    s_state.adc_calibrated = calibrated;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_button(const char *btn_name, const char *event_name, const char *d5_action, int raw, int mv)
{
    portENTER_CRITICAL(&s_state_mux);
    snprintf(s_state.last_btn_name, sizeof(s_state.last_btn_name), "%s", btn_name);
    snprintf(s_state.last_btn_event, sizeof(s_state.last_btn_event), "%s", event_name);
    snprintf(s_state.last_btn_d5, sizeof(s_state.last_btn_d5), "%s", d5_action);
    s_state.last_btn_adc_raw = raw;
    s_state.last_btn_adc_mv = mv;
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_led(bool ok, const char *state_str)
{
    portENTER_CRITICAL(&s_state_mux);
    s_state.led_ok = ok;
    snprintf(s_state.led_state, sizeof(s_state.led_state), "%s", state_str);
    portEXIT_CRITICAL(&s_state_mux);
}

void bringup_state_set_audio(bool ok, bool pa_muted, float l_rms, float r_rms, float l_db, float r_db, uint32_t frames)
{
    portENTER_CRITICAL(&s_state_mux);
    s_state.audio_ok = ok;
    s_state.pa_muted = pa_muted;
    s_state.mic_left_rms = l_rms;
    s_state.mic_right_rms = r_rms;
    s_state.mic_left_db = l_db;
    s_state.mic_right_db = r_db;
    s_state.audio_frames = frames;
    portEXIT_CRITICAL(&s_state_mux);
}

static void log_system_info(void)
{
    esp_chip_info_t chip_info;
    esp_chip_info(&chip_info);
    uint32_t flash_bytes = 0;
    esp_flash_get_size(NULL, &flash_bytes);
    uint32_t flash_mb = flash_bytes / (1024 * 1024);
    size_t psram_bytes = esp_psram_is_initialized() ? esp_psram_get_size() : 0;
    uint32_t psram_mb = (uint32_t)(psram_bytes / (1024 * 1024));
    char chip[32];
    snprintf(chip, sizeof(chip), "ESP32-S31 (%d cores)", chip_info.cores);
    bringup_state_set_sys(chip, flash_mb, psram_mb, esp_get_idf_version());
    ESP_LOGI(TAG, "Chip=%s Flash=%luMB PSRAM=%luMB IDF=%s free_heap=%lu",
             chip, (unsigned long)flash_mb, (unsigned long)psram_mb,
             esp_get_idf_version(), (unsigned long)esp_get_free_heap_size());
}

#if !CONFIG_SOMAX_BRINGUP_ONLY
static void on_net(const somax_net_info_t *info, void *ctx)
{
    (void)ctx;
    somax_ui_on_net(info);
}

static void on_ws_state(const somax_ws_info_t *info, void *ctx)
{
    (void)ctx;
    somax_ui_on_ws(info);
}

static void on_ws_msg(const somax_msg_t *msg, void *ctx)
{
    (void)ctx;
    somax_ui_on_msg(msg);
}

static void on_ws_bin(const uint8_t *data, size_t len, void *ctx)
{
    (void)ctx;
    somax_audio_on_downlink(data, len);
}

static void on_button(int btn_id, bool long_press, void *ctx)
{
    (void)ctx;
    somax_ui_on_button(btn_id, long_press);
}
#endif

void app_main(void)
{
    bringup_state_init();
    log_system_info();

#if CONFIG_SOMAX_BRINGUP_ONLY
    ESP_LOGW(TAG, "CONFIG_SOMAX_BRINGUP_ONLY=y — Stage 0 dashboard mode");
    bringup_ui_start();
    bringup_input_start();
    bringup_audio_start();
    ESP_LOGI(TAG, "Stage 0 bring-up complete");
#else
    ESP_LOGI(TAG, "Stage 3 boot: companion UI + Wi-Fi + WebSocket + mic uplink");
    ESP_ERROR_CHECK(somax_config_init());

    /* Display + companion UI first so pairing/status is visible while networking */
    ESP_ERROR_CHECK(somax_ui_start());

    /* Buttons/ADC continue to update bringup_state for diag page; also drive UI actions */
    bringup_input_set_ui_cb(on_button, NULL);
    bringup_input_start();

    /* Dual-mic capture with uplink (PA stays muted) */
    ESP_ERROR_CHECK(somax_audio_start());

    /* Wi-Fi + mDNS + WebSocket */
    ESP_ERROR_CHECK(somax_net_start(on_net, NULL));
    ESP_ERROR_CHECK(somax_ws_start(on_ws_msg, on_ws_bin, on_ws_state, NULL));

    ESP_LOGI(TAG, "Stage 3 initialization complete");
#endif
}

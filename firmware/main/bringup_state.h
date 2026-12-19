#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    // System info
    char chip_name[32];
    uint32_t flash_size_mb;
    uint32_t psram_size_mb;
    char idf_ver[32];

    // Backlight info
    int backlight_gpio;
    esp_err_t backlight_probe_err;

    // Touch (GT1151)
    bool touch_pressed;
    int32_t touch_x;
    int32_t touch_y;
    uint32_t touch_count;

    // Buttons & ADC (GPIO42 / ADC1_CH0)
    int adc_raw;
    int adc_mv;
    bool adc_calibrated;
    char last_btn_name[32];
    char last_btn_event[24];
    char last_btn_d5[48];
    int last_btn_adc_raw;
    int last_btn_adc_mv;

    // RGB LED (GPIO37)
    bool led_ok;
    char led_state[32];

    // Dual Mic (ES8389 16 kHz stereo)
    bool audio_ok;
    bool pa_muted;
    float mic_left_rms;
    float mic_right_rms;
    float mic_left_db;
    float mic_right_db;
    uint32_t audio_frames;
} bringup_state_t;

void bringup_state_init(void);
void bringup_state_get(bringup_state_t *out);
void bringup_state_set_sys(const char *chip, uint32_t flash_mb, uint32_t psram_mb, const char *idf_ver);
void bringup_state_set_backlight(int gpio_num, esp_err_t probe_err);
void bringup_state_set_touch(bool pressed, int32_t x, int32_t y, bool inc_count);
void bringup_state_set_adc(int raw, int mv, bool calibrated);
void bringup_state_set_button(const char *btn_name, const char *event_name, const char *d5_action, int raw, int mv);
void bringup_state_set_led(bool ok, const char *state_str);
void bringup_state_set_audio(bool ok, bool pa_muted, float l_rms, float r_rms, float l_db, float r_db, uint32_t frames);

#ifdef __cplusplus
}
#endif

#include "bringup_ui.h"
#include "bringup_state.h"

#include <stdio.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "bsp/esp32_s31_korvo_1.h"

static const char *TAG = "bringup_ui";

static lv_indev_t *s_touch_indev = NULL;
static lv_obj_t *s_lbl_sys = NULL;
static lv_obj_t *s_lbl_touch = NULL;
static lv_obj_t *s_lbl_btn = NULL;
static lv_obj_t *s_lbl_adc = NULL;
static lv_obj_t *s_lbl_mic = NULL;
static lv_obj_t *s_bar_mic_l = NULL;
static lv_obj_t *s_bar_mic_r = NULL;
static lv_obj_t *s_lbl_bl_led = NULL;
static lv_obj_t *s_touch_dot = NULL;

static bool s_prev_pressed = false;
static int32_t s_prev_x = -1;
static int32_t s_prev_y = -1;
static int64_t s_last_touch_log_us = 0;

static lv_obj_t *create_card(lv_obj_t *parent, const char *title, int32_t x, int32_t y, int32_t w, int32_t h)
{
    lv_obj_t *card = lv_obj_create(parent);
    lv_obj_set_pos(card, x, y);
    lv_obj_set_size(card, w, h);
    lv_obj_set_style_bg_color(card, lv_color_hex(0x161B26), 0);
    lv_obj_set_style_border_color(card, lv_color_hex(0x2A3548), 0);
    lv_obj_set_style_border_width(card, 2, 0);
    lv_obj_set_style_radius(card, 14, 0);
    lv_obj_set_style_pad_all(card, 14, 0);
    lv_obj_clear_flag(card, LV_OBJ_FLAG_SCROLLABLE);

    lv_obj_t *hdr = lv_label_create(card);
    lv_label_set_text(hdr, title);
    lv_obj_set_style_text_font(hdr, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(hdr, lv_color_hex(0x63B3ED), 0);
    lv_obj_align(hdr, LV_ALIGN_TOP_LEFT, 0, 0);
    return card;
}

static int32_t db_to_bar(float db)
{
    // Map -70 dBFS .. 0 dBFS to 0 .. 100
    if (db <= -70.0f) return 0;
    if (db >= 0.0f) return 100;
    return (int32_t)((db + 70.0f) * (100.0f / 70.0f));
}

static void ui_refresh_timer_cb(lv_timer_t *timer)
{
    (void)timer;

    // Poll GT1151 touch state via LVGL input device
    if (s_touch_indev) {
        lv_indev_state_t st = lv_indev_get_state(s_touch_indev);
        bool pressed = (st == LV_INDEV_STATE_PRESSED);
        lv_point_t pt = {0, 0};
        lv_indev_get_point(s_touch_indev, &pt);

        bool new_press = (pressed && !s_prev_pressed);
        if (pressed || s_prev_pressed) {
            bringup_state_set_touch(pressed, pt.x, pt.y, new_press);

            int64_t now_us = esp_timer_get_time();
            if (new_press) {
                ESP_LOGI(TAG, "TOUCH PRESS   x=%ld, y=%ld", (long)pt.x, (long)pt.y);
                s_last_touch_log_us = now_us;
            } else if (!pressed && s_prev_pressed) {
                ESP_LOGI(TAG, "TOUCH RELEASE x=%ld, y=%ld", (long)pt.x, (long)pt.y);
                s_last_touch_log_us = now_us;
            } else if (pressed && (pt.x != s_prev_x || pt.y != s_prev_y) && (now_us - s_last_touch_log_us > 150000)) {
                ESP_LOGI(TAG, "TOUCH MOVE    x=%ld, y=%ld", (long)pt.x, (long)pt.y);
                s_last_touch_log_us = now_us;
            }

            if (s_touch_dot) {
                if (pressed) {
                    lv_obj_clear_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);
                    lv_obj_set_pos(s_touch_dot, pt.x - 10, pt.y - 10);
                } else {
                    lv_obj_add_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);
                }
            }
        }
        s_prev_pressed = pressed;
        s_prev_x = pt.x;
        s_prev_y = pt.y;
    }

    bringup_state_t st;
    bringup_state_get(&st);

    char buf[256];
    uint32_t up_s = (uint32_t)(esp_timer_get_time() / 1000000ULL);
    snprintf(buf, sizeof(buf), "%s | Flash %luMB | PSRAM %luMB | IDF %s | Up %lus",
             st.chip_name, (unsigned long)st.flash_size_mb, (unsigned long)st.psram_size_mb,
             st.idf_ver, (unsigned long)up_s);
    lv_label_set_text(s_lbl_sys, buf);

    snprintf(buf, sizeof(buf), "State: %s\nCoord: (%ld, %ld)\nPresses: %lu\n(Touch anywhere to test)",
             st.touch_pressed ? "PRESSED" : "IDLE",
             (long)st.touch_x, (long)st.touch_y, (unsigned long)st.touch_count);
    lv_label_set_text(s_lbl_touch, buf);

    snprintf(buf, sizeof(buf), "Last: %s [%s]\n%s\nKey ADC: raw=%d, %d mV",
             st.last_btn_name, st.last_btn_event, st.last_btn_d5,
             st.last_btn_adc_raw, st.last_btn_adc_mv);
    lv_label_set_text(s_lbl_btn, buf);

    snprintf(buf, sizeof(buf), "Live GPIO42 ADC1_CH0: raw=%d | %d mV (%s)",
             st.adc_raw, st.adc_mv, st.adc_calibrated ? "cal" : "uncal");
    lv_label_set_text(s_lbl_adc, buf);

    snprintf(buf, sizeof(buf), "ES8389 16kHz: %s | PA(GPIO7): %s\nL(MIC2): %.0f (%.1f dBFS)\nR(MIC1): %.0f (%.1f dBFS)",
             st.audio_ok ? "OK" : "ERR", st.pa_muted ? "MUTED" : "ON",
             st.mic_left_rms, st.mic_left_db, st.mic_right_rms, st.mic_right_db);
    lv_label_set_text(s_lbl_mic, buf);

    lv_bar_set_value(s_bar_mic_l, db_to_bar(st.mic_left_db), LV_ANIM_OFF);
    lv_bar_set_value(s_bar_mic_r, db_to_bar(st.mic_right_db), LV_ANIM_OFF);

    snprintf(buf, sizeof(buf), "BSP_LCD_BACKLIGHT: GPIO=%d (%s)\nbacklight_on(): %s\nRGB LED (GPIO37): %s (%s)",
             st.backlight_gpio, (st.backlight_gpio < 0) ? "GPIO_NUM_NC" : "PIN",
             esp_err_to_name(st.backlight_probe_err),
             st.led_ok ? "OK" : "ERR", st.led_state);
    lv_label_set_text(s_lbl_bl_led, buf);
}

esp_err_t bringup_ui_start(void)
{
    bsp_display_cfg_t disp_cfg = {
        .lvgl_port_cfg = ESP_LVGL_PORT_INIT_CONFIG(),
        .buffer_size = BSP_LCD_H_RES * 80,
        .double_buffer = true,
        .flags = {
            .buff_dma = false,
            .buff_spiram = true,
            .sw_rotate = false,
        },
    };
    lv_display_t *disp = bsp_display_start_with_config(&disp_cfg);
    if (!disp) {
        ESP_LOGE(TAG, "bsp_display_start() failed");
        return ESP_FAIL;
    }

    s_touch_indev = bsp_display_get_input_dev();
    ESP_LOGI(TAG, "RGB LCD 800x480 + LVGL 9 initialized; GT1151 indev=%p", (void *)s_touch_indev);

    // Probe backlight macro & BSP API as required by Stage 0 checklist
    esp_err_t bl_ret = bsp_display_backlight_on();
    ESP_LOGI(TAG, "Backlight probe: BSP_LCD_BACKLIGHT=%d (GPIO_NUM_NC=%d), bsp_display_backlight_on() -> %s",
             (int)BSP_LCD_BACKLIGHT, (int)GPIO_NUM_NC, esp_err_to_name(bl_ret));
    bringup_state_set_backlight((int)BSP_LCD_BACKLIGHT, bl_ret);

    if (!bsp_display_lock(1000)) {
        ESP_LOGE(TAG, "Failed to lock LVGL display");
        return ESP_ERR_TIMEOUT;
    }

    lv_obj_t *scr = lv_scr_act();
    lv_obj_set_style_bg_color(scr, lv_color_hex(0x0D1117), 0);
    lv_obj_clear_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    // Top Header Bar
    lv_obj_t *title = lv_label_create(scr);
    lv_label_set_text(title, "somaX  Stage 0 Hardware Bring-Up");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(0xF0F6FC), 0);
    lv_obj_set_pos(title, 20, 12);

    s_lbl_sys = lv_label_create(scr);
    lv_label_set_text(s_lbl_sys, "Initializing...");
    lv_obj_set_style_text_font(s_lbl_sys, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_sys, lv_color_hex(0x8B949E), 0);
    lv_obj_set_pos(s_lbl_sys, 20, 44);

    // Card 1: Touch (GT1151)
    lv_obj_t *c_touch = create_card(scr, "1. Touch (GT1151)", 20, 74, 370, 185);
    s_lbl_touch = lv_label_create(c_touch);
    lv_obj_set_style_text_font(s_lbl_touch, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_touch, lv_color_hex(0xE6EDF3), 0);
    lv_obj_set_pos(s_lbl_touch, 0, 32);

    // Card 2: Buttons & ADC (GPIO42)
    lv_obj_t *c_btn = create_card(scr, "2. Buttons & ADC (GPIO42)", 410, 74, 370, 185);
    s_lbl_btn = lv_label_create(c_btn);
    lv_obj_set_style_text_font(s_lbl_btn, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_btn, lv_color_hex(0xE6EDF3), 0);
    lv_obj_set_pos(s_lbl_btn, 0, 32);

    s_lbl_adc = lv_label_create(c_btn);
    lv_obj_set_style_text_font(s_lbl_adc, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_adc, lv_color_hex(0x7EE787), 0);
    lv_obj_align(s_lbl_adc, LV_ALIGN_BOTTOM_LEFT, 0, 0);

    // Card 3: Dual Mic (ES8389 16 kHz)
    lv_obj_t *c_mic = create_card(scr, "3. Dual Mic (ES8389 16kHz)", 20, 275, 370, 185);
    s_lbl_mic = lv_label_create(c_mic);
    lv_obj_set_style_text_font(s_lbl_mic, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_mic, lv_color_hex(0xE6EDF3), 0);
    lv_obj_set_pos(s_lbl_mic, 0, 30);

    s_bar_mic_l = lv_bar_create(c_mic);
    lv_obj_set_size(s_bar_mic_l, 336, 14);
    lv_obj_set_pos(s_bar_mic_l, 0, 108);
    lv_bar_set_range(s_bar_mic_l, 0, 100);
    lv_obj_set_style_bg_color(s_bar_mic_l, lv_color_hex(0x21262D), LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_bar_mic_l, lv_color_hex(0x3FB950), LV_PART_INDICATOR);

    s_bar_mic_r = lv_bar_create(c_mic);
    lv_obj_set_size(s_bar_mic_r, 336, 14);
    lv_obj_set_pos(s_bar_mic_r, 0, 132);
    lv_bar_set_range(s_bar_mic_r, 0, 100);
    lv_obj_set_style_bg_color(s_bar_mic_r, lv_color_hex(0x21262D), LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_bar_mic_r, lv_color_hex(0x58A6FF), LV_PART_INDICATOR);

    // Card 4: Backlight & RGB LED
    lv_obj_t *c_bl = create_card(scr, "4. Backlight & RGB LED", 410, 275, 370, 185);
    s_lbl_bl_led = lv_label_create(c_bl);
    lv_obj_set_style_text_font(s_lbl_bl_led, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_lbl_bl_led, lv_color_hex(0xE6EDF3), 0);
    lv_obj_set_pos(s_lbl_bl_led, 0, 32);

    // Live Touch Indicator Dot (floating overlay)
    s_touch_dot = lv_obj_create(scr);
    lv_obj_set_size(s_touch_dot, 20, 20);
    lv_obj_set_style_radius(s_touch_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_touch_dot, lv_color_hex(0xF78166), 0);
    lv_obj_set_style_border_width(s_touch_dot, 0, 0);
    lv_obj_clear_flag(s_touch_dot, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);

    lv_timer_create(ui_refresh_timer_cb, 50, NULL);
    bsp_display_unlock();

    return ESP_OK;
}

#include "bringup_input.h"
#include "bringup_state.h"

#include <stdio.h>
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "bsp/esp32_s31_korvo_1.h"

static const char *TAG = "bringup_input";

static bringup_input_ui_cb_t s_ui_cb;
static void *s_ui_ctx;

void bringup_input_set_ui_cb(bringup_input_ui_cb_t cb, void *ctx)
{
    s_ui_cb = cb;
    s_ui_ctx = ctx;
}


static button_handle_t s_btns[BSP_BUTTON_NUM] = {0};
static led_indicator_handle_t s_leds[BSP_LED_NUM] = {0};
static adc_cali_handle_t s_adc_cali = NULL;
static bool s_adc_calibrated = false;

static const char *btn_enum_name(bsp_button_t id)
{
    switch (id) {
        case BSP_BUTTON_SET:  return "BSP_BUTTON_SET";
        case BSP_BUTTON_MODE: return "BSP_BUTTON_MODE";
        case BSP_BUTTON_VOLP: return "BSP_BUTTON_VOLP";
        case BSP_BUTTON_VOLM: return "BSP_BUTTON_VOLM";
        default:              return "UNKNOWN";
    }
}

static const char *btn_d5_action(bsp_button_t id, button_event_t ev)
{
    bool is_long = (ev == BUTTON_LONG_PRESS_START);
    switch (id) {
        case BSP_BUTTON_MODE:
            return is_long ? "D5: End Chat (Long)" : "D5: Start Chat / Mute";
        case BSP_BUTTON_SET:
            return is_long ? "D5: Open Settings (Long)" : "D5: Switch Page";
        case BSP_BUTTON_VOLM:
            return is_long ? "D5: Vol- Repeat (Long)" : "D5: Volume Down";
        case BSP_BUTTON_VOLP:
            return is_long ? "D5: Vol+ Repeat (Long)" : "D5: Volume Up";
        default:
            return "D5: Unknown";
    }
}

static const char *btn_event_str(button_event_t ev)
{
    switch (ev) {
        case BUTTON_PRESS_DOWN:       return "PRESS_DOWN";
        case BUTTON_SINGLE_CLICK:     return "SINGLE_CLICK";
        case BUTTON_LONG_PRESS_START: return "LONG_PRESS";
        default:                      return "EVENT";
    }
}

static uint32_t s_led_rgb = 0x001824;
static char s_led_label[48] = "Cyan (Idle/Ready)";

void bringup_input_set_led_rgb(uint32_t rgb, const char *label)
{
    s_led_rgb = rgb;
    if (label && label[0]) {
        snprintf(s_led_label, sizeof(s_led_label), "%s", label);
    }
    if (s_leds[0]) {
        led_indicator_set_rgb(s_leds[0], s_led_rgb);
        bringup_state_set_led(true, s_led_label);
    }
}

static void init_adc_calibration(void)
{
#if CONFIG_IDF_TARGET_ESP32S31
    /* ESP32-S31 curve-fitting calibration only supports ADC_ATTEN_DB_0 while
     * the Korvo-1 resistor ladder uses DB_12; BSP button driver handles key
     * decoding directly, so skip DB_12 calibration to avoid driver error logs. */
    s_adc_calibrated = false;
    ESP_LOGI(TAG, "ADC1_CH0 diagnostics using raw counts (ESP32-S31 DB_12)");
    return;
#elif ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_curve_fitting_config_t cali_cfg = {
        .unit_id = BSP_ADC_UNIT,
        .chan = ADC_CHANNEL_0,
        .atten = ADC_ATTEN_DB_12,
        .bitwidth = ADC_BITWIDTH_DEFAULT,
    };
    if (adc_cali_create_scheme_curve_fitting(&cali_cfg, &s_adc_cali) == ESP_OK) {
        s_adc_calibrated = true;
        ESP_LOGI(TAG, "ADC1_CH0 calibration enabled (curve fitting)");
        return;
    }
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    adc_cali_line_fitting_config_t cali_cfg = {
        .unit_id = BSP_ADC_UNIT,
        .atten = ADC_ATTEN_DB_12,
        .bitwidth = ADC_BITWIDTH_DEFAULT,
    };
    if (adc_cali_create_scheme_line_fitting(&cali_cfg, &s_adc_cali) == ESP_OK) {
        s_adc_calibrated = true;
        ESP_LOGI(TAG, "ADC1_CH0 calibration enabled (line fitting)");
        return;
    }
#endif
    ESP_LOGW(TAG, "ADC1_CH0 calibration unavailable; reporting raw ADC counts only");
}

static void read_adc_sample(int *out_raw, int *out_mv)
{
    int raw = -1;
    int mv = -1;
    adc_oneshot_unit_handle_t h = bsp_adc_get_handle();
    if (h && adc_oneshot_read(h, ADC_CHANNEL_0, &raw) == ESP_OK) {
        if (s_adc_calibrated && s_adc_cali) {
            adc_cali_raw_to_voltage(s_adc_cali, raw, &mv);
        }
    }
    if (out_raw) *out_raw = raw;
    if (out_mv) *out_mv = mv;
}

static void button_cb(void *button_handle, void *usr_data)
{
    bsp_button_t id = (bsp_button_t)(uintptr_t)usr_data;
    button_event_t ev = iot_button_get_event((button_handle_t)button_handle);

    int raw = -1, mv = -1;
    read_adc_sample(&raw, &mv);

    const char *bname = btn_enum_name(id);
    const char *ename = btn_event_str(ev);
    const char *d5 = btn_d5_action(id, ev);

    ESP_LOGI(TAG, "BUTTON %s [%s] -> %s | GPIO42 ADC1_CH0 raw=%d, voltage=%d mV",
             bname, ename, d5, raw, mv);

    bringup_state_set_button(bname, ename, d5, raw, mv);
    if (s_ui_cb && (ev == BUTTON_SINGLE_CLICK || ev == BUTTON_LONG_PRESS_START)) {
        bool long_press = (ev == BUTTON_LONG_PRESS_START);
        s_ui_cb((int)id, long_press, s_ui_ctx);
    }
}

static void adc_and_led_task(void *arg)
{
    int last_logged_raw = -1;
    uint32_t tick = 0;

    // Gentle startup color cycle on GPIO37 WS2812B LED (low brightness RGB)
    const struct {
        uint32_t rgb;
        const char *label;
    } palette[] = {
        { 0x001824, "Cyan (Idle/Ready)" },
        { 0x002410, "Green (Mic Active)" },
        { 0x241C00, "Amber (Mic Muted)" },
        { 0x081028, "Blue (Gateway Link)" },
    };
    size_t color_idx = 0;

    while (1) {
        int raw = -1, mv = -1;
        read_adc_sample(&raw, &mv);
        bringup_state_set_adc(raw, mv, s_adc_calibrated);

        // Log ADC change when a button is held or value shifts significantly (> 80 counts)
        if (raw >= 0 && (last_logged_raw < 0 || abs(raw - last_logged_raw) > 80)) {
            ESP_LOGI(TAG, "GPIO42 ADC1_CH0 change: raw=%d, voltage=%d mV (BSP mV windows: SET 244-444, MODE 643-843, VOL- 1118-1318, VOL+ 1600-1800)",
                     raw, mv);
            last_logged_raw = raw;
        }

        // Stage 0 cycles RGB; Stage 3 leaves LED ownership to somax_ui.
        if (!s_ui_cb && s_leds[0] && (tick % 30) == 0) {
            led_indicator_set_rgb(s_leds[0], palette[color_idx].rgb);
            bringup_state_set_led(true, palette[color_idx].label);
            color_idx = (color_idx + 1) % (sizeof(palette) / sizeof(palette[0]));
        }

        tick++;
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

esp_err_t bringup_input_start(void)
{
    int btn_cnt = 0;
    esp_err_t ret = bsp_iot_button_create(s_btns, &btn_cnt, BSP_BUTTON_NUM);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "bsp_iot_button_create failed: %s", esp_err_to_name(ret));
    } else {
        ESP_LOGI(TAG, "Initialized %d ADC buttons on GPIO42 (ADC1_CH0)", btn_cnt);
        for (int i = 0; i < btn_cnt; i++) {
            iot_button_register_cb(s_btns[i], BUTTON_PRESS_DOWN, NULL, button_cb, (void *)(uintptr_t)i);
            iot_button_register_cb(s_btns[i], BUTTON_SINGLE_CLICK, NULL, button_cb, (void *)(uintptr_t)i);
            iot_button_register_cb(s_btns[i], BUTTON_LONG_PRESS_START, NULL, button_cb, (void *)(uintptr_t)i);
        }
    }

    init_adc_calibration();

    int led_cnt = 0;
    esp_err_t led_ret = bsp_led_indicator_create(s_leds, &led_cnt, BSP_LED_NUM);
    if (led_ret != ESP_OK || led_cnt < 1) {
        ESP_LOGE(TAG, "bsp_led_indicator_create (GPIO%d) failed: %s", BSP_LED_RGB_IO, esp_err_to_name(led_ret));
        bringup_state_set_led(false, "Init Failed");
    } else {
        ESP_LOGI(TAG, "WS2812B RGB LED initialized on GPIO%d (RMT backend, single owner)", BSP_LED_RGB_IO);
        led_indicator_set_rgb(s_leds[0], s_led_rgb);
        bringup_state_set_led(true, s_led_label);
    }

    xTaskCreate(adc_and_led_task, "input_bringup", 4096, NULL, 4, NULL);
    return (ret == ESP_OK && led_ret == ESP_OK) ? ESP_OK : ESP_FAIL;
}

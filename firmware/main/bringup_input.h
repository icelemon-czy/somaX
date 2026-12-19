#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*bringup_input_ui_cb_t)(int bsp_btn_id, bool long_press, void *ctx);

/**
 * @brief Initialize GPIO42 ADC buttons (D5 mapping + raw/mV) and GPIO37 WS2812B LED.
 */
esp_err_t bringup_input_start(void);

/** Optional Stage 3 UI hook for D5 button actions. */
void bringup_input_set_ui_cb(bringup_input_ui_cb_t cb, void *ctx);

/** Drive the single GPIO37 WS2812B LED owner from Stage 3 UI. */
void bringup_input_set_led_rgb(uint32_t rgb, const char *label);

#ifdef __cplusplus
}
#endif

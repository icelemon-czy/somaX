#pragma once

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize 800x480 RGB LCD, LVGL 9.6, GT1151 touch, and Stage 0 self-test dashboard.
 */
esp_err_t bringup_ui_start(void);

#ifdef __cplusplus
}
#endif

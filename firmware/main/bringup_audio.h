#pragma once

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize ES8389 dual-mic 16 kHz stereo capture safely (PA_CTRL muted).
 */
esp_err_t bringup_audio_start(void);

#ifdef __cplusplus
}
#endif

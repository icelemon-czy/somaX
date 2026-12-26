#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "lvgl.h"
#include "lulu_clips.h"

#ifdef __cplusplus
extern "C" {
#endif

esp_err_t lulu_player_init(void);
const lv_image_dsc_t *lulu_player_current_dsc(void);
void lulu_player_request(const lulu_clip_t *clip, uint16_t frame_idx);
const lv_image_dsc_t *lulu_player_poll_ready(void);
uint32_t lulu_player_avg_decode_us(void);

#ifdef __cplusplus
}
#endif

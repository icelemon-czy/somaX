#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define LULU_CAM_PREVIEW_W 200
#define LULU_CAM_PREVIEW_H 150

typedef struct {
    bool enabled;
    bool running;
    bool error;
    uint32_t frames;
    uint32_t sensor_w;
    uint32_t sensor_h;
    uint32_t nonzero_pixels;
    char status[64];
} lulu_cam_stats_t;

esp_err_t lulu_cam_set_enabled(bool enabled);
bool lulu_cam_is_enabled(void);
/* True while a one-shot snapshot temporarily runs the camera that the user had off.
 * The UI uses this to keep showing the character without the camera preview box. */
bool lulu_cam_is_silent_capture(void);
/* Mark that the user explicitly opened the camera (ends silent-capture hiding). */
void lulu_cam_claim_preview(void);

/* Copy latest preview RGB565 (little-endian) frame into dst (must be
 * LULU_CAM_PREVIEW_W * LULU_CAM_PREVIEW_H * 2 bytes).
 * Returns true if a new frame (seq != *io_seq) was copied. */
bool lulu_cam_copy_latest(uint16_t *dst, uint32_t *io_seq);

void lulu_cam_get_stats(lulu_cam_stats_t *out);

/* Capture the latest full-resolution frame as RGB565 big-endian bytes.
 * If the camera is off, it is started temporarily, ~3 frames are waited for
 * (auto-exposure), then it is stopped again unless keep_on is true.
 * If it is already on, the preview keeps running.
 * On success *out_rgb565_be is a PSRAM buffer (caller frees with free()). */
esp_err_t lulu_cam_snapshot(uint8_t **out_rgb565_be, uint16_t *out_w, uint16_t *out_h, bool keep_on);

#ifdef __cplusplus
}
#endif

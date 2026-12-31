#pragma once
#include <stdint.h>

#define LULU_CLIP_W 200
#define LULU_CLIP_H 200
#define LULU_CLIP_FPS 24

typedef struct {
    uint32_t offset;
    uint32_t size;
} lulu_jpeg_frame_t;

typedef struct {
    const uint8_t *blob;
    const lulu_jpeg_frame_t *frames;
    uint16_t frame_count;
    uint8_t fps;
} lulu_clip_t;

extern const lulu_clip_t lulu_clip_01_scratch_head;
extern const lulu_clip_t lulu_clip_02_yawn_stretch;
extern const lulu_clip_t lulu_clip_03_look_around;
extern const lulu_clip_t lulu_clip_04_happy_speak;
extern const lulu_clip_t lulu_clip_05_comfort;
extern const lulu_clip_t lulu_clip_06_pleased;
extern const lulu_clip_t lulu_clip_07_think;
extern const lulu_clip_t lulu_clip_statics;

#define LULU_STATIC_IDLE_NEUTRAL 0
#define LULU_STATIC_IDLE_BLINK 1
#define LULU_STATIC_LISTEN_SMILE 2
#define LULU_STATIC_LISTEN_NOD 3
#define LULU_STATIC_THINK_CHIN 4
#define LULU_STATIC_THINK_PONDER 5

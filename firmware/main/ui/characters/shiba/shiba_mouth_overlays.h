#pragma once
#include "lvgl.h"

#define SHIBA_MOUTH_COUNT 4
#define SHIBA_MOUTH_CLOSED 0
#define SHIBA_MOUTH_SLIGHT 1
#define SHIBA_MOUTH_OPEN 2
#define SHIBA_MOUTH_WIDE 3

extern const lv_image_dsc_t *const shiba_mouth_overlays[SHIBA_MOUTH_COUNT];
extern const int SHIBA_MOUTH_ROI_X;
extern const int SHIBA_MOUTH_ROI_Y;
extern const int SHIBA_MOUTH_ROI_W;
extern const int SHIBA_MOUTH_ROI_H;

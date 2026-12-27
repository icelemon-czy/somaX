/* Detailed home floor plan for the Map page (800x480, RGB565 LE, zlib). */
#pragma once
#include <stdint.h>

#define FLOORPLAN_MAP_W 800
#define FLOORPLAN_MAP_H 480
#define FLOORPLAN_MAP_BYTES (FLOORPLAN_MAP_W * FLOORPLAN_MAP_H * 2)
/* Korvo-1 device centre on the study desk, in floor-plan pixels. */
#define FLOORPLAN_MAP_KORVO_X 300
#define FLOORPLAN_MAP_KORVO_Y 235

extern const uint8_t floorplan_map_zlib[];
extern const uint32_t floorplan_map_zlib_len;

#include "lulu_clips.h"

extern const uint8_t shiba_clip_07_think_bin_start[] asm("_binary_shiba_clip_07_think_bin_start");
extern const uint8_t shiba_clip_07_think_bin_end[] asm("_binary_shiba_clip_07_think_bin_end");

static const lulu_jpeg_frame_t shiba_clip_07_think_frames[18] = {
    { 0u, 6634u },
    { 6634u, 6634u },
    { 13268u, 6634u },
    { 19902u, 6747u },
    { 26649u, 6747u },
    { 33396u, 6748u },
    { 40144u, 6748u },
    { 46892u, 6748u },
    { 53640u, 6748u },
    { 60388u, 6748u },
    { 67136u, 6748u },
    { 73884u, 6748u },
    { 80632u, 6748u },
    { 87380u, 6747u },
    { 94127u, 6747u },
    { 100874u, 6634u },
    { 107508u, 6634u },
    { 114142u, 6634u }
};

const lulu_clip_t lulu_clip_07_think = {
    .blob = shiba_clip_07_think_bin_start,
    .frames = shiba_clip_07_think_frames,
    .frame_count = 18u,
    .fps = 14u,
};

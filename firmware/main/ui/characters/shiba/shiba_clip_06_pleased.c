#include "lulu_clips.h"

extern const uint8_t shiba_clip_06_pleased_bin_start[] asm("_binary_shiba_clip_06_pleased_bin_start");
extern const uint8_t shiba_clip_06_pleased_bin_end[] asm("_binary_shiba_clip_06_pleased_bin_end");

static const lulu_jpeg_frame_t shiba_clip_06_pleased_frames[15] = {
    { 0u, 6634u },
    { 6634u, 6634u },
    { 13268u, 6634u },
    { 19902u, 6696u },
    { 26598u, 6696u },
    { 33294u, 6696u },
    { 39990u, 6696u },
    { 46686u, 6696u },
    { 53382u, 6696u },
    { 60078u, 6696u },
    { 66774u, 6696u },
    { 73470u, 6696u },
    { 80166u, 6634u },
    { 86800u, 6634u },
    { 93434u, 6634u }
};

const lulu_clip_t lulu_clip_06_pleased = {
    .blob = shiba_clip_06_pleased_bin_start,
    .frames = shiba_clip_06_pleased_frames,
    .frame_count = 15u,
    .fps = 14u,
};

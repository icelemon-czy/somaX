#include "lulu_clips.h"

extern const uint8_t shiba_clip_05_comfort_bin_start[] asm("_binary_shiba_clip_05_comfort_bin_start");
extern const uint8_t shiba_clip_05_comfort_bin_end[] asm("_binary_shiba_clip_05_comfort_bin_end");

static const lulu_jpeg_frame_t shiba_clip_05_comfort_frames[19] = {
    { 0u, 6634u },
    { 6634u, 6634u },
    { 13268u, 6634u },
    { 19902u, 6763u },
    { 26665u, 6763u },
    { 33428u, 6763u },
    { 40191u, 6758u },
    { 46949u, 6758u },
    { 53707u, 6758u },
    { 60465u, 6758u },
    { 67223u, 6758u },
    { 73981u, 6758u },
    { 80739u, 6758u },
    { 87497u, 6763u },
    { 94260u, 6763u },
    { 101023u, 6763u },
    { 107786u, 6634u },
    { 114420u, 6634u },
    { 121054u, 6634u }
};

const lulu_clip_t lulu_clip_05_comfort = {
    .blob = shiba_clip_05_comfort_bin_start,
    .frames = shiba_clip_05_comfort_frames,
    .frame_count = 19u,
    .fps = 14u,
};

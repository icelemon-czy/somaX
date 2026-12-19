#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool ok;
    bool pa_muted;
    bool uplink_active;
    bool muted;
    bool vad_active;
    float mic_left_rms;
    float mic_right_rms;
    float mic_left_db;
    float mic_right_db;
    uint32_t uplink_frames;
    uint32_t downlink_frames;
    uint32_t downlink_dropped;
    uint32_t barge_in_count;
} somax_audio_stats_t;

esp_err_t somax_audio_start(void);
void somax_audio_set_call_active(bool active);
void somax_audio_set_muted(bool muted);
void somax_audio_set_playing(bool playing);
void somax_audio_on_downlink(const uint8_t *frame, size_t len);
void somax_audio_flush(uint32_t response_id_hash);
void somax_audio_get_stats(somax_audio_stats_t *out);
int somax_audio_level_0_100(void);
esp_err_t somax_audio_set_speaker_enabled(bool enabled);
bool somax_audio_get_speaker_enabled(void);
void somax_audio_set_volume(uint8_t volume);

#ifdef __cplusplus
}
#endif

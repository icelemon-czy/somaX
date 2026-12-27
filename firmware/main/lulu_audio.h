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
} lulu_audio_stats_t;

esp_err_t lulu_audio_start(void);
void lulu_audio_set_call_active(bool active);
void lulu_audio_set_muted(bool muted);
void lulu_audio_set_playing(bool playing);
void lulu_audio_on_downlink(const uint8_t *frame, size_t len);
void lulu_audio_flush(uint32_t response_id_hash);
void lulu_audio_get_stats(lulu_audio_stats_t *out);
int lulu_audio_level_0_100(void);
esp_err_t lulu_audio_set_speaker_enabled(bool enabled);
bool lulu_audio_get_speaker_enabled(void);
bool lulu_audio_is_playing(void);
bool lulu_audio_is_speaking(void);
uint8_t lulu_audio_get_play_level(void);
void lulu_audio_set_volume(uint8_t volume);
bool lulu_audio_aec_active(void);
/** True while an idle (no call) downlink speech announcement is playing on the speaker. */
bool lulu_audio_idle_speech_active(void);
/** Tap-to-stop: drop queued idle announcement audio locally (no-op during a call). */
void lulu_audio_stop_idle_playback(void);

#ifdef __cplusplus
}
#endif

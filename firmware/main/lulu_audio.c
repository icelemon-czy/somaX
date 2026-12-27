#include "lulu_audio.h"
#include "lulu_aec.h"
#include "lulu_aec.h"
#include "lulu_proto.h"
#include "lulu_ws.h"
#include "lulu_config.h"
#include "bringup_state.h"
#include "sdkconfig.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "driver/gpio.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "bsp/esp32_s31_korvo_1.h"

static const char *TAG = "lulu_audio";

#define MIC_SAMPLE_RATE     16000
#define MIC_CHANNELS        2
#define MIC_BITS            16
#define MIC_FRAME_MS        20
#define MIC_SAMPLES_PER_CH  (MIC_SAMPLE_RATE * MIC_FRAME_MS / 1000)
#define MIC_FRAME_BYTES     (MIC_SAMPLES_PER_CH * MIC_CHANNELS * (MIC_BITS / 8))
#define DOWNLINK_RING_BYTES (LULU_DOWNLINK_FRAME_BYTES * 800) /* 16 s of 24 kHz mono, in PSRAM */
#define PLAYBACK_TAIL_US           (150 * 1000)
#define PLAYBACK_PREBUF_BYTES      (LULU_DOWNLINK_FRAME_BYTES * 10) /* 200 ms at 24 kHz mono */
#define PLAYBACK_PREBUF_MAX_WAIT_US (100 * 1000)                   /* cap startup wait at 100 ms */
#define PLAYBACK_FADE_IN_FRAMES    160                             /* 10 ms linear fade-in at 16 kHz */
#define PLAYBACK_BURST_IDLE_US     (200 * 1000)                    /* gap before next burst re-buffers */
#define ECHO_TAIL_US        (200 * 1000)
#define IDLE_ANNOUNCE_TAIL_US (700 * 1000)  /* idle announcement: keep KWS uplink closed this long after playback */
#define BARGE_IN_STRONG_RMS 2500.0f   /* fallback (no AEC): raw mic RMS needed to interrupt */
/* Barge-in hardening (AEC-cleaned mic, evaluated every 20 ms frame). */
#define BARGE_SUSTAIN_FRAMES       18                 /* 18 x 20 ms = 360 ms of consecutive speech */
#define BARGE_SUSTAIN_MISS_FRAMES  2                  /* tolerate up to 2 quiet frames inside the run */
#define BARGE_COOLDOWN_US          (1000 * 1000)      /* at most one barge-in per second */
#define BARGE_MIN_RMS_PLAYING      700.0f             /* floor while the speaker is actively playing */
#define BARGE_MIN_RMS_TAIL         450.0f             /* floor in the echo tail after playback stops */
#define BARGE_ECHO_FLOOR_MULT      3.0f               /* speech must be >= 3x the residual echo floor */
#define BARGE_PREROLL_FRAMES       20                 /* 400 ms of cleaned audio kept for the opening syllable */
/* ES8389 + I2S1 run full duplex on one shared clock: mic (RX) and speaker (TX)
 * must use the same sample rate and slot layout. Keep the codec at 16 kHz stereo
 * and resample the 24 kHz mono downlink to 16 kHz stereo in software. */
#define CODEC_SAMPLE_RATE   16000
#define SPK_CHANNELS        2
#define DOWNLINK_SAMPLE_RATE 24000
#define VAD_THRESHOLD_RMS   900.0f
#define VAD_HOLD_FRAMES     8

static esp_codec_dev_handle_t s_mic;
static esp_codec_dev_handle_t s_spk;
static bool s_speaker_enabled = false;
static uint8_t s_volume = 60;
static bool s_call_active;
#define IDLE_PREROLL_FRAMES 25 /* 25 x 20 ms = 500 ms */
static int16_t *s_preroll;
static int s_preroll_pos;
static int s_preroll_count;
static bool s_idle_streaming;
static bool s_idle_ann_gated;
static bool s_muted;
static bool s_playing;
static bool s_vad;
static int s_vad_hold;
static uint32_t s_up_seq;
static uint32_t s_up_frames;
static uint32_t s_down_frames;
static uint32_t s_down_dropped;
static uint32_t s_barge_ins;
static uint32_t s_active_resp_hash;
static uint32_t s_cancelled_resp_hash; /* response cancelled by barge-in; its late frames are dropped */
static float s_l_rms, s_r_rms, s_l_db, s_r_db;
static RingbufHandle_t s_down_rb;
static SemaphoreHandle_t s_lock;
static bool s_pa_muted = true;

static float rms_to_dbfs(float rms)
{
    if (rms < 1.0f) return -96.0f;
    float db = 20.0f * log10f(rms / 32768.0f);
    return db < -96.0f ? -96.0f : db;
}

static void init_pa_gpio_muted(void)
{
    gpio_config_t pa_cfg = {
        .pin_bit_mask = (1ULL << BSP_POWER_AMP_IO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&pa_cfg);
    gpio_set_level(BSP_POWER_AMP_IO, 0);
    s_pa_muted = true;
    ESP_LOGI(TAG, "PA_CTRL GPIO%d LOW (speaker muted by default)", BSP_POWER_AMP_IO);
}

static bool s_spk_open = false;

/* NOTE: bsp_audio_codec_speaker_init() creates a second ES8389 driver instance whose
 * open() resets the codec registers. It must therefore run once at boot, BEFORE the
 * microphone is opened and its gain applied - never lazily while capturing. */
static esp_err_t speaker_codec_init_at_boot(void)
{
    if (s_spk_open) return ESP_OK;
    if (!s_spk) {
        s_spk = bsp_audio_codec_speaker_init();
        if (!s_spk) {
            ESP_LOGW(TAG, "bsp_audio_codec_speaker_init failed");
            return ESP_FAIL;
        }
    }
    esp_codec_dev_sample_info_t fs = {
        .bits_per_sample = 16,
        .channel = SPK_CHANNELS,
        .channel_mask = 0,
        .sample_rate = CODEC_SAMPLE_RATE,
        .mclk_multiple = 0,
    };
    esp_err_t err = esp_codec_dev_open(s_spk, &fs);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "esp_codec_dev_open(spk) failed: %s", esp_err_to_name(err));
        return err;
    }
    esp_codec_dev_set_out_vol(s_spk, s_volume);
    s_spk_open = true;
    ESP_LOGI(TAG, "Speaker codec opened at boot: %d Hz stereo (24 kHz mono downlink resampled), vol=%u",
             CODEC_SAMPLE_RATE, (unsigned)s_volume);
    return ESP_OK;
}

/* Streaming linear resampler 24 kHz mono -> 16 kHz (ratio 3:2), output duplicated to stereo. */
static int16_t s_rs_prev = 0;     /* last input sample of previous chunk */
static bool s_rs_have_prev = false;
static uint32_t s_rs_phase = 0;   /* output position numerator in input-sample units * 2 (step 3) */

static void resample_24k_to_16k_stereo(const int16_t *in, size_t n_in, int16_t *out_stereo, size_t *n_out_frames)
{
    size_t o = 0;
    if (n_in == 0) {
        *n_out_frames = 0;
        return;
    }
    if (!s_rs_have_prev) {
        s_rs_prev = in[0];
        s_rs_have_prev = true;
    }
    /* virtual input: index 0 = prev, index k+1 = in[k]. Output at position p/2 (p = s_rs_phase). */
    /* Use positions in thirds to keep exact 3/2 stepping: step = 1.5 input samples. */
    while (1) {
        uint32_t idx = s_rs_phase / 2;      /* left virtual index */
        uint32_t frac = s_rs_phase % 2;     /* 0 or 1 (half) */
        if (idx + 1 > n_in) break;          /* need virtual samples idx and idx+1, virtual n_in is last */
        int32_t a = (idx == 0) ? s_rs_prev : in[idx - 1];
        int32_t b = in[idx];
        int32_t v = frac ? (a + b) / 2 : a;
        out_stereo[2 * o] = (int16_t)v;
        out_stereo[2 * o + 1] = (int16_t)v;
        o++;
        s_rs_phase += 3;
    }
    /* rebase phase to next chunk where virtual index 0 is last input sample */
    s_rs_phase -= 2 * (uint32_t)n_in;
    s_rs_prev = in[n_in - 1];
    *n_out_frames = o;
}

static volatile int64_t s_last_write_us = 0;
static volatile int64_t s_last_speech_write_us = 0;
static volatile bool s_pb_busy = false;
static volatile bool s_pb_reset = true;
static volatile uint8_t s_play_level = 0;
static portMUX_TYPE s_cue_mux = portMUX_INITIALIZER_UNLOCKED;
static uint32_t s_cue_bytes_remaining = 0;

static uint32_t ring_queued_bytes(void)
{
    if (!s_down_rb) return 0;
    UBaseType_t waiting = 0;
    vRingbufferGetInfo(s_down_rb, NULL, NULL, NULL, NULL, &waiting);
    return (uint32_t)waiting;
}

static bool ring_has_data(void)
{
    return ring_queued_bytes() > 0;
}

/* True while downlink audio is queued or was written to the codec within tail_us. */
static bool playback_active_within(int64_t tail_us)
{
    if (s_pb_busy) return true;
    if (ring_has_data()) return true;
    int64_t last = s_last_write_us;
    return last != 0 && (esp_timer_get_time() - last) < tail_us;
}

bool lulu_audio_is_playing(void)
{
    return playback_active_within(PLAYBACK_TAIL_US);
}

bool lulu_audio_is_speaking(void)
{
    uint32_t cue_rem = 0;
    portENTER_CRITICAL(&s_cue_mux);
    cue_rem = s_cue_bytes_remaining;
    portEXIT_CRITICAL(&s_cue_mux);
    if (ring_queued_bytes() > cue_rem) return true;
    int64_t last = s_last_speech_write_us;
    return last != 0 && (esp_timer_get_time() - last) < PLAYBACK_TAIL_US;
}

uint8_t lulu_audio_get_play_level(void)
{
    return s_play_level;
}

bool lulu_audio_idle_speech_active(void)
{
    return !s_call_active && s_speaker_enabled && lulu_audio_is_speaking();
}

void lulu_audio_stop_idle_playback(void)
{
    if (s_call_active) return;
    lulu_audio_flush(0);
    ESP_LOGI(TAG, "idle announcement stopped by tap");
}

static uint32_t s_echo_gated = 0;
static uint32_t s_drop_stale = 0;
static uint32_t s_drop_full = 0;
static uint32_t s_drop_decode = 0;
static uint32_t s_spk_written = 0;
static uint32_t s_spk_write_errs = 0;

static void playback_task(void *arg)
{
    (void)arg;
    /* up to 960 B (480 samples) in -> 320 frames stereo out = 1280 B */
    int16_t *out = (int16_t *)heap_caps_malloc(LULU_DOWNLINK_FRAME_BYTES * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    bool burst_active = false;
    uint32_t fade_pos = 0;
    while (1) {
        if (!s_down_rb || !out) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        if (s_pb_reset) {
            burst_active = false;
            fade_pos = 0;
            s_rs_prev = 0;
            s_rs_phase = 0;
            s_pb_reset = false;
        }
        if (!burst_active) {
            uint32_t q = ring_queued_bytes();
            if (q == 0) {
                s_pb_busy = false;
                uint8_t cur = s_play_level;
                s_play_level = (cur > 4) ? (uint8_t)(cur / 2) : 0;
                vTaskDelay(pdMS_TO_TICKS(10));
                continue;
            }
            int64_t wait_start = esp_timer_get_time();
            while (!s_pb_reset && q < PLAYBACK_PREBUF_BYTES &&
                   (esp_timer_get_time() - wait_start) < PLAYBACK_PREBUF_MAX_WAIT_US) {
                vTaskDelay(pdMS_TO_TICKS(5));
                q = ring_queued_bytes();
                if (q == 0) break;
            }
            if (s_pb_reset || q == 0) {
                continue;
            }
            burst_active = true;
            fade_pos = 0;
            s_rs_prev = 0;
            s_rs_phase = 0;
        }

        size_t item_size = 0;
        void *item = xRingbufferReceiveUpTo(s_down_rb, &item_size, pdMS_TO_TICKS(50), LULU_DOWNLINK_FRAME_BYTES);
        if (!item) {
            s_pb_busy = false;
            uint8_t cur = s_play_level;
            s_play_level = (cur > 4) ? (uint8_t)(cur / 2) : 0;
            int64_t last = s_last_write_us;
            if (s_pb_reset || (last != 0 && (esp_timer_get_time() - last) >= PLAYBACK_BURST_IDLE_US)) {
                burst_active = false;
                fade_pos = 0;
                s_rs_prev = 0;
                s_rs_phase = 0;
            }
            continue;
        }
        s_pb_busy = true;

        bool has_speech = false;
        portENTER_CRITICAL(&s_cue_mux);
        if (s_cue_bytes_remaining >= item_size) {
            s_cue_bytes_remaining -= (uint32_t)item_size;
            has_speech = false;
        } else {
            s_cue_bytes_remaining = 0;
            has_speech = true;
        }
        portEXIT_CRITICAL(&s_cue_mux);

        if (s_speaker_enabled && s_spk_open && item_size >= 2) {
            size_t n_in = item_size / 2;
            const int16_t *pcm = (const int16_t *)item;
            uint32_t sum_abs = 0;
            for (size_t i = 0; i < n_in; i++) {
                int32_t s = pcm[i];
                sum_abs += (uint32_t)(s < 0 ? -s : s);
            }
            uint32_t avg_abs = (n_in > 0) ? (sum_abs / (uint32_t)n_in) : 0;
            uint32_t raw = avg_abs / 22U;
            if (raw > 255U) raw = 255U;
            uint32_t prev = s_play_level;
            uint32_t sm = (raw > prev) ? ((prev + 3U * raw) / 4U) : ((3U * prev + raw) / 4U);
            s_play_level = (uint8_t)sm;
            size_t n_out = 0;
            resample_24k_to_16k_stereo((const int16_t *)item, n_in, out, &n_out);
            if (fade_pos < PLAYBACK_FADE_IN_FRAMES && n_out > 0) {
                for (size_t i = 0; i < n_out && fade_pos < PLAYBACK_FADE_IN_FRAMES; i++, fade_pos++) {
                    int32_t num = (int32_t)(fade_pos + 1U);
                    out[2 * i]     = (int16_t)(((int32_t)out[2 * i]     * num) / PLAYBACK_FADE_IN_FRAMES);
                    out[2 * i + 1] = (int16_t)(((int32_t)out[2 * i + 1] * num) / PLAYBACK_FADE_IN_FRAMES);
                }
            }
            if (n_out > 0) {
                lulu_aec_push_reference(out, n_out);
                int werr = esp_codec_dev_write(s_spk, out, (int)(n_out * SPK_CHANNELS * sizeof(int16_t)));
                s_spk_written += n_out;
                if (werr != ESP_OK && s_spk_write_errs++ < 5) {
                    ESP_LOGW(TAG, "speaker write failed: %d", werr);
                }
            }
        }
        int64_t now_us = esp_timer_get_time();
        s_last_write_us = now_us;
        if (has_speech) {
            s_last_speech_write_us = now_us;
        }
        s_pb_busy = false;
        vRingbufferReturnItem(s_down_rb, item);
    }
}

esp_err_t lulu_audio_set_speaker_enabled(bool enabled)
{
    if (enabled) {
        esp_err_t err = s_spk_open ? ESP_OK : ESP_FAIL;
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "Speaker codec not open; cannot enable speaker");
            s_speaker_enabled = false;
            s_pa_muted = true;
            gpio_set_level(BSP_POWER_AMP_IO, 0);
            return err;
        }
        s_speaker_enabled = true;
        s_pa_muted = false;
        gpio_set_level(BSP_POWER_AMP_IO, 1);
        ESP_LOGI(TAG, "Speaker enabled (PA_CTRL GPIO%d HIGH, vol=%u)", BSP_POWER_AMP_IO, (unsigned)s_volume);
    } else {
        s_speaker_enabled = false;
        s_pa_muted = true;
        gpio_set_level(BSP_POWER_AMP_IO, 0);
        ESP_LOGI(TAG, "Speaker muted (PA_CTRL GPIO%d LOW)", BSP_POWER_AMP_IO);
    }
    bringup_state_set_audio(s_mic != NULL, s_pa_muted, s_l_rms, s_r_rms, s_l_db, s_r_db, s_up_frames);
    return ESP_OK;
}

bool lulu_audio_get_speaker_enabled(void)
{
    return s_speaker_enabled;
}

void lulu_audio_set_volume(uint8_t volume)
{
    if (volume > 100) volume = 100;
    s_volume = volume;
    if (s_spk) {
        esp_codec_dev_set_out_vol(s_spk, s_volume);
    }
}

/* On ESP32-S31-Korvo-1 the ES8389 right slot is captured inverted relative to the left
 * slot (measured: R ~= -L, and every stereo frame is repeated twice). Averaging L and R
 * therefore cancels the microphone signal. Use the differential (L - R) / 2 instead,
 * which reconstructs the mic signal, then drop the duplicated frames and linearly
 * interpolate back to 16 kHz so the uplink keeps 320 samples / 20 ms. */
static int16_t s_prev_diff = 0;
static bool s_prev_diff_valid = false;

static inline int16_t clamp16(int32_t v)
{
    if (v > 32767) return 32767;
    if (v < -32768) return -32768;
    return (int16_t)v;
}

static void mix_mono(const int16_t *stereo, int16_t *mono, int samples)
{
    /* samples is even (320) */
    int half = samples / 2;
    for (int j = 0; j < half; j++) {
        /* one unique frame per duplicated pair: use the second frame of each pair (index 2j+1)
         * which pairs with the following frame; simpler: take frame 2j */
        int i = 2 * j;
        int32_t l = stereo[2 * i];
        int32_t r = stereo[2 * i + 1];
        int16_t d = clamp16((l - r) / 2);
        int16_t prev = s_prev_diff_valid ? s_prev_diff : d;
        mono[2 * j] = (int16_t)(((int32_t)prev + (int32_t)d) / 2);
        mono[2 * j + 1] = d;
        s_prev_diff = d;
        s_prev_diff_valid = true;
    }
}

static float frame_rms(const int16_t *pcm, int n)
{
    double acc_sq = 0;
    for (int i = 0; i < n; i++) acc_sq += (double)pcm[i] * (double)pcm[i];
    return (float)sqrt(acc_sq / (double)n);
}

static bool s_aec_active = false;
static int16_t *s_barge_preroll;                   /* cleaned frames, ring of BARGE_PREROLL_FRAMES */
static int s_barge_preroll_pos;
static int s_barge_preroll_count;
static int s_barge_run;                           /* consecutive speech frames */
static int s_barge_miss;
static float s_echo_floor = 100.0f;               /* residual echo level of the cleaned mic while playing */
static int64_t s_last_barge_us;
static uint32_t s_barged_resp_hash;                /* response already interrupted once */
static bool s_barge_uplink_open;                  /* after barge-in, stream cleaned mic until playback ends */
static uint32_t s_barge_suppressed;

static void barge_preroll_push(const int16_t *mono)
{
    if (!s_barge_preroll) return;
    memcpy(s_barge_preroll + (size_t)s_barge_preroll_pos * MIC_SAMPLES_PER_CH, mono, LULU_UPLINK_FRAME_BYTES);
    s_barge_preroll_pos = (s_barge_preroll_pos + 1) % BARGE_PREROLL_FRAMES;
    if (s_barge_preroll_count < BARGE_PREROLL_FRAMES) s_barge_preroll_count++;
}

static esp_err_t send_uplink_frame(uint8_t *packet, const int16_t *pcm)
{
    size_t out_len = 0;
    if (lulu_audio_frame_encode(packet, LULU_AUDIO_HEADER_BYTES + LULU_UPLINK_FRAME_BYTES,
                                 &out_len, LULU_AUDIO_KIND_UPLINK, s_up_seq++, 0,
                                 (const uint8_t *)pcm, LULU_UPLINK_FRAME_BYTES) != ESP_OK) {
        return ESP_FAIL;
    }
    if (lulu_ws_send_bin(packet, out_len) != ESP_OK) return ESP_FAIL;
    s_up_frames++;
    return ESP_OK;
}

/* Sends the stored pre-barge-in frames (oldest first), excluding the current frame. */
static void barge_preroll_flush(uint8_t *packet)
{
    if (!s_barge_preroll || s_barge_preroll_count <= 1) {
        s_barge_preroll_count = 0;
        return;
    }
    int n = s_barge_preroll_count - 1;            /* last stored frame is the current one */
    int start = (s_barge_preroll_pos - s_barge_preroll_count + BARGE_PREROLL_FRAMES) % BARGE_PREROLL_FRAMES;
    for (int k = 0; k < n; k++) {
        int idx = (start + k) % BARGE_PREROLL_FRAMES;
        send_uplink_frame(packet, s_barge_preroll + (size_t)idx * MIC_SAMPLES_PER_CH);
    }
    ESP_LOGI(TAG, "barge-in: forwarded %d pre-roll frames (%d ms)", n, n * MIC_FRAME_MS);
    s_barge_preroll_count = 0;
}

static float barge_threshold(bool playing_now)
{
    if (!s_aec_active) {
        /* Raw mic still carries the full speaker echo: keep the old conservative bar. */
        return BARGE_IN_STRONG_RMS;
    }
    float thr = playing_now ? BARGE_MIN_RMS_PLAYING : BARGE_MIN_RMS_TAIL;
    float adaptive = s_echo_floor * BARGE_ECHO_FLOOR_MULT;
    return adaptive > thr ? adaptive : thr;
}

/* Per 20 ms frame barge-in detector on the AEC-cleaned mic.
 * Returns true on the frame where a barge-in is confirmed. */
static bool barge_detect(float clean_rms, uint8_t *packet)
{
    bool playing_now = playback_active_within(PLAYBACK_TAIL_US);
    bool in_window = playback_active_within(ECHO_TAIL_US);
    if (!in_window) {
        s_barge_run = 0;
        s_barge_miss = 0;
        s_barge_uplink_open = false;
        return false;
    }
    float thr = barge_threshold(playing_now);
    bool speech = clean_rms >= thr;

    /* Track the residual echo floor from non-speech frames while audio is playing. */
    if (!speech && playing_now) {
        if (clean_rms < s_echo_floor) {
            s_echo_floor = 0.8f * s_echo_floor + 0.2f * clean_rms;   /* fall fast */
        } else {
            s_echo_floor = 0.98f * s_echo_floor + 0.02f * clean_rms; /* rise slowly */
        }
        if (s_echo_floor < 20.0f) s_echo_floor = 20.0f;
    }

    if (!s_call_active || s_muted) {
        s_barge_run = 0;
        s_barge_miss = 0;
        return false;
    }
    if (s_barge_uplink_open) return false;

    if (speech) {
        s_barge_run++;
        s_barge_miss = 0;
    } else if (s_barge_run > 0 && ++s_barge_miss > BARGE_SUSTAIN_MISS_FRAMES) {
        s_barge_run = 0;
        s_barge_miss = 0;
    }
    if (s_barge_run < BARGE_SUSTAIN_FRAMES) return false;

    s_barge_run = 0;
    s_barge_miss = 0;
    int64_t now = esp_timer_get_time();
    uint32_t resp = s_active_resp_hash;
    if (s_last_barge_us != 0 && (now - s_last_barge_us) < BARGE_COOLDOWN_US) {
        s_barge_suppressed++;
        return false;
    }
    if (resp != 0 && resp == s_barged_resp_hash) {
        s_barge_suppressed++;
        return false;                             /* this response was already interrupted once */
    }

    s_last_barge_us = now;
    s_barged_resp_hash = resp;
    s_barge_uplink_open = true;
    s_barge_ins++;
    char *json = lulu_json_barge_in(NULL, "local_vad", resp);
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
    barge_preroll_flush(packet);
    lulu_audio_flush(resp);
    s_playing = false;
    ESP_LOGI(TAG, "Local barge_in (#%lu) resp_hash=%08lx rms=%.0f thr=%.0f echo_floor=%.0f aec=%d",
             (unsigned long)s_barge_ins, (unsigned long)resp, clean_rms, thr, s_echo_floor, (int)s_aec_active);
    return true;
}

static void capture_task(void *arg)
{
    (void)arg;
    int16_t *stereo = (int16_t *)heap_caps_malloc(MIC_FRAME_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    int16_t *mono = (int16_t *)heap_caps_malloc(LULU_UPLINK_FRAME_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    uint8_t *packet = (uint8_t *)heap_caps_malloc(LULU_AUDIO_HEADER_BYTES + LULU_UPLINK_FRAME_BYTES,
                                                  MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!stereo || !mono || !packet) {
        ESP_LOGE(TAG, "audio buffer alloc failed");
        vTaskDelete(NULL);
        return;
    }

    double sum_l = 0, sum_r = 0;
    uint32_t acc = 0;
    uint32_t frame = 0;
    int16_t *clean = (int16_t *)heap_caps_malloc(LULU_UPLINK_FRAME_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!clean) {
        ESP_LOGE(TAG, "audio buffer alloc failed");
        vTaskDelete(NULL);
        return;
    }

    while (1) {
        esp_err_t ret = esp_codec_dev_read(s_mic, stereo, MIC_FRAME_BYTES);
        if (ret != ESP_OK) {
            vTaskDelay(pdMS_TO_TICKS(20));
            continue;
        }
        frame++;

        for (int i = 0; i < MIC_SAMPLES_PER_CH; i++) {
            int16_t l = stereo[2 * i];
            int16_t r = stereo[2 * i + 1];
            sum_l += (double)l * (double)l;
            sum_r += (double)r * (double)r;
        }
        acc += MIC_SAMPLES_PER_CH;

        if ((frame % 5) == 0 && acc > 0) {
            s_l_rms = (float)sqrt(sum_l / (double)acc);
            s_r_rms = (float)sqrt(sum_r / (double)acc);
            s_l_db = rms_to_dbfs(s_l_rms);
            s_r_db = rms_to_dbfs(s_r_rms);
            float mix = 0.5f * (s_l_rms + s_r_rms);
            if (mix >= VAD_THRESHOLD_RMS) {
                s_vad_hold = VAD_HOLD_FRAMES;
                s_vad = true;
            } else if (s_vad_hold > 0) {
                s_vad_hold--;
                s_vad = true;
            } else {
                s_vad = false;
            }
            bringup_state_set_audio(true, s_pa_muted, s_l_rms, s_r_rms, s_l_db, s_r_db, frame);
            sum_l = sum_r = 0;
            acc = 0;
        }

        if ((frame % 50) == 0) {
            ESP_LOGI(TAG, "mic raw L/R: %d/%d %d/%d %d/%d %d/%d %d/%d %d/%d %d/%d %d/%d | Lrms=%.1f Rrms=%.1f spk=%d down=%lu written=%lu drop=%lu(stale=%lu full=%lu dec=%lu) gated=%lu playing=%d q=%lu",
                     stereo[0], stereo[1], stereo[2], stereo[3], stereo[4], stereo[5], stereo[6], stereo[7],
                     stereo[8], stereo[9], stereo[10], stereo[11], stereo[12], stereo[13], stereo[14], stereo[15],
                     s_l_rms, s_r_rms, (int)s_speaker_enabled,
                     (unsigned long)s_down_frames, (unsigned long)s_spk_written, (unsigned long)s_down_dropped,
                     (unsigned long)s_drop_stale, (unsigned long)s_drop_full, (unsigned long)s_drop_decode,
                     (unsigned long)s_echo_gated, (int)lulu_audio_is_playing(), (unsigned long)ring_queued_bytes());
        }

        /* Every 20 ms frame: mic -> mono -> AEC -> barge-in detector, independent of the link state
         * so the echo canceller and its reference alignment stay continuous. */
        mix_mono(stereo, mono, MIC_SAMPLES_PER_CH);
        lulu_aec_process_mic(mono, clean);
        memcpy(mono, clean, LULU_UPLINK_FRAME_BYTES);
        float clean_rms = frame_rms(mono, MIC_SAMPLES_PER_CH);
        bool pb_window = playback_active_within(ECHO_TAIL_US);
        if (pb_window && !s_barge_uplink_open) {
            barge_preroll_push(mono);
        }
        bool barged = barge_detect(clean_rms, packet);
        if (!pb_window) {
            s_barge_preroll_count = 0;
        }

        if (!s_muted && lulu_ws_is_ready()) {
            static int s_wake_hangover = 0;
            bool should_send = false;
            bool idle_onset = false;
            if (s_call_active) {
                s_wake_hangover = 0;
                s_idle_streaming = false;
                s_preroll_count = 0;
                should_send = true;
                if (!barged && !s_barge_uplink_open && pb_window) {
                    /* While Soma is talking, hold the (cleaned) mic back so neither residual echo nor
                     * an unconfirmed noise burst makes Qwen server_vad cut the reply. Once a sustained
                     * barge-in is confirmed, the pre-roll above carries the opening syllable. */
                    memset(mono, 0, LULU_UPLINK_FRAME_BYTES);
                    s_echo_gated++;
                }
            } else {
                /* Idle announcement self-wake guard: while the speaker plays downlink speech with no
                 * call active (plus a 700 ms echo tail), never stream idle audio to the Mac KWS. */
                bool ann_gate = playback_active_within(IDLE_ANNOUNCE_TAIL_US);
                if (ann_gate) {
                    s_wake_hangover = 0;
                    s_idle_streaming = false;
                    s_idle_ann_gated = true;
                    s_preroll_count = 0;
                } else if (s_idle_ann_gated) {
                    /* Tail over: drop anything captured during playback so the echo cannot be
                     * replayed as pre-roll when the gate opens again. */
                    s_idle_ann_gated = false;
                    s_preroll_count = 0;
                    s_preroll_pos = 0;
                    s_wake_hangover = 0;
                }
                /* Idle offline wake-word gate: stream only when room audio exceeds speech threshold,
                 * with 1.2s hangover (60 x 20ms frames), so Mac Sherpa-ONNX KWS can wake on "Soma / 你好 Soma"
                 * at zero cloud cost and zero quiet-room Wi-Fi overhead. */
                float up_rms = clean_rms;
                if (up_rms >= 85.0f) {
                    s_wake_hangover = 60;
                }
                if (s_wake_hangover > 0 && !ann_gate) {
                    s_wake_hangover--;
                    should_send = true;
                    if (!s_idle_streaming) idle_onset = true;
                }
                s_idle_streaming = should_send;
            }
            /* Pre-roll: while idle and gated, keep the last ~500 ms so the soft onset of
             * "so-ma" (before RMS crosses the gate) is still sent to the Mac KWS. */
            if (!s_call_active && !should_send) {
                if (s_idle_ann_gated) {
                    s_preroll_count = 0;          /* do not keep speaker echo as wake pre-roll */
                } else if (s_preroll) {
                    memcpy(s_preroll + (size_t)s_preroll_pos * MIC_SAMPLES_PER_CH, mono, LULU_UPLINK_FRAME_BYTES);
                    s_preroll_pos = (s_preroll_pos + 1) % IDLE_PREROLL_FRAMES;
                    if (s_preroll_count < IDLE_PREROLL_FRAMES) s_preroll_count++;
                }
            } else if (idle_onset && s_preroll && s_preroll_count > 0) {
                int start = (s_preroll_pos - s_preroll_count + IDLE_PREROLL_FRAMES) % IDLE_PREROLL_FRAMES;
                for (int k = 0; k < s_preroll_count; k++) {
                    int idx = (start + k) % IDLE_PREROLL_FRAMES;
                    size_t plen = 0;
                    if (lulu_audio_frame_encode(packet, LULU_AUDIO_HEADER_BYTES + LULU_UPLINK_FRAME_BYTES,
                                                 &plen, LULU_AUDIO_KIND_UPLINK, s_up_seq++, 0,
                                                 (const uint8_t *)(s_preroll + (size_t)idx * MIC_SAMPLES_PER_CH),
                                                 LULU_UPLINK_FRAME_BYTES) == ESP_OK) {
                        if (lulu_ws_send_bin(packet, plen) == ESP_OK) s_up_frames++;
                    }
                }
                ESP_LOGI(TAG, "idle wake gate opened: sent %d pre-roll frames", s_preroll_count);
                s_preroll_count = 0;
            }
            if (should_send) {
                size_t out_len = 0;
                if (lulu_audio_frame_encode(packet, LULU_AUDIO_HEADER_BYTES + LULU_UPLINK_FRAME_BYTES,
                                             &out_len, LULU_AUDIO_KIND_UPLINK, s_up_seq++, 0,
                                             (const uint8_t *)mono, LULU_UPLINK_FRAME_BYTES) == ESP_OK) {
                    if (lulu_ws_send_bin(packet, out_len) == ESP_OK) {
                        s_up_frames++;
                    }
                }
            }
        }
    }
}

esp_err_t lulu_audio_start(void)
{
    s_lock = xSemaphoreCreateMutex();
    s_preroll = heap_caps_calloc(IDLE_PREROLL_FRAMES * MIC_SAMPLES_PER_CH, sizeof(int16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    s_barge_preroll = heap_caps_calloc(BARGE_PREROLL_FRAMES * MIC_SAMPLES_PER_CH, sizeof(int16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    init_pa_gpio_muted();
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    s_volume = cfg.volume;
    s_speaker_enabled = false;

    s_down_rb = xRingbufferCreateWithCaps(DOWNLINK_RING_BYTES, RINGBUF_TYPE_BYTEBUF, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (s_down_rb) ESP_LOGI(TAG, "Downlink ring buffer %u KB in PSRAM", (unsigned)(DOWNLINK_RING_BYTES / 1024));
    if (!s_down_rb) {
        ESP_LOGW(TAG, "downlink ring buffer alloc failed (non-fatal for Stage 3 uplink)");
    }

    esp_err_t ret = bsp_i2c_init();
    if (ret != ESP_OK) return ret;

    i2s_std_config_t i2s_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(MIC_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIP_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = BSP_I2S_MCLK,
            .bclk = BSP_I2S_SCLK,
            .ws = BSP_I2S_LCLK,
            .dout = BSP_I2S_DOUT,
            .din = BSP_I2S_DSIN,
            .invert_flags = { false, false, false },
        },
    };
    ret = bsp_audio_init(&i2s_cfg);
    if (ret != ESP_OK) return ret;

    /* Each bsp_audio_codec_*_init() creates an ES8389 driver instance whose creation
     * resets the codec registers. Create BOTH instances first, then open them, so the
     * last reset happens before any open/gain configuration. */
    s_mic = bsp_audio_codec_microphone_init();
    if (!s_mic) return ESP_FAIL;
    s_spk = bsp_audio_codec_speaker_init();
    if (!s_spk) ESP_LOGW(TAG, "bsp_audio_codec_speaker_init failed");

    esp_codec_dev_sample_info_t fs = {
        .bits_per_sample = MIC_BITS,
        .channel = MIC_CHANNELS,
        .channel_mask = 0,
        .sample_rate = MIC_SAMPLE_RATE,
        .mclk_multiple = 0,
    };
    ret = esp_codec_dev_open(s_mic, &fs);
    if (ret != ESP_OK) return ret;
    speaker_codec_init_at_boot();
    esp_codec_dev_set_in_gain(s_mic, 24.0f);
    s_aec_active = lulu_aec_init();

    bringup_state_set_audio(true, true, 0, 0, -96.0f, -96.0f, 0);
    xTaskCreatePinnedToCore(capture_task, "lulu_mic", 10240, NULL, 6, NULL, 1);
    xTaskCreatePinnedToCore(playback_task, "lulu_spk", 4096, NULL, 5, NULL, 1);
    if (cfg.speaker_enabled) {
        lulu_audio_set_speaker_enabled(true);
    } else {
        gpio_set_level(BSP_POWER_AMP_IO, 0);
    }
    ESP_LOGI(TAG, "Audio ready (16 kHz mic uplink + 24 kHz downlink player, PA=%s, aec=%s)",
             s_pa_muted ? "muted" : "on", s_aec_active ? "on" : "off");
    return ESP_OK;
}

void lulu_audio_set_call_active(bool active)
{
    s_call_active = active;
    lulu_ws_set_call_active(active);
}

void lulu_audio_set_muted(bool muted)
{
    s_muted = muted;
}

void lulu_audio_set_playing(bool playing)
{
    s_playing = playing;
}

void lulu_audio_on_downlink(const uint8_t *frame, size_t len)
{
    lulu_audio_frame_t af;
    if (lulu_audio_frame_decode(frame, len, &af) != ESP_OK) {
        s_down_dropped++;
        s_drop_decode++;
        return;
    }
    if (af.kind != LULU_AUDIO_KIND_DOWNLINK && af.kind != LULU_AUDIO_KIND_CUE) {
        s_down_dropped++;
        return;
    }
    /* Only drop frames that belong to a response cancelled by barge-in / flush.
     * (Previously ANY response whose id differed from the last played one was dropped,
     * so every reply after the first one in a call was silently discarded.) */
    if (s_cancelled_resp_hash != 0 && af.response_id_hash == s_cancelled_resp_hash) {
        s_down_dropped++;
        s_drop_stale++;
        return;
    }
    if (af.response_id_hash) {
        s_active_resp_hash = af.response_id_hash;
    }
    s_playing = true;
    s_down_frames++;
    if (s_down_rb && af.payload && af.length) {
        if (xRingbufferSend(s_down_rb, af.payload, af.length, 0) != pdTRUE) {
            /* overrun: 16 s buffer full */
            s_down_dropped++;
            s_drop_full++;
        } else if (af.kind == LULU_AUDIO_KIND_CUE) {
            portENTER_CRITICAL(&s_cue_mux);
            s_cue_bytes_remaining += af.length;
            portEXIT_CRITICAL(&s_cue_mux);
        }
    }
}

void lulu_audio_flush(uint32_t response_id_hash)
{
    s_cancelled_resp_hash = response_id_hash ? response_id_hash : s_active_resp_hash;
    s_playing = false;
    s_last_write_us = 0;
    s_last_speech_write_us = 0;
    s_active_resp_hash = 0;
    s_pb_reset = true;
    portENTER_CRITICAL(&s_cue_mux);
    s_cue_bytes_remaining = 0;
    portEXIT_CRITICAL(&s_cue_mux);
    if (!s_down_rb) return;
    size_t item_size = 0;
    void *item;
    while ((item = xRingbufferReceive(s_down_rb, &item_size, 0)) != NULL) {
        vRingbufferReturnItem(s_down_rb, item);
    }
    s_play_level = 0;
    s_pb_busy = false;
}

void lulu_audio_get_stats(lulu_audio_stats_t *out)
{
    if (!out) return;
    out->ok = s_mic != NULL;
    out->pa_muted = s_pa_muted;
    out->uplink_active = s_call_active && !s_muted;
    out->muted = s_muted;
    out->vad_active = s_vad;
    out->mic_left_rms = s_l_rms;
    out->mic_right_rms = s_r_rms;
    out->mic_left_db = s_l_db;
    out->mic_right_db = s_r_db;
    out->uplink_frames = s_up_frames;
    out->downlink_frames = s_down_frames;
    out->downlink_dropped = s_down_dropped;
    out->barge_in_count = s_barge_ins;
}

int lulu_audio_level_0_100(void)
{
    float mix = 0.5f * (s_l_rms + s_r_rms);
    int lvl = (int)(mix / 200.0f);
    if (lvl < 0) lvl = 0;
    if (lvl > 100) lvl = 100;
    return lvl;
}

bool lulu_audio_aec_active(void)
{
    return s_aec_active;
}

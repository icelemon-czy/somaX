#include "somax_audio.h"
#include "somax_proto.h"
#include "somax_ws.h"
#include "somax_config.h"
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

static const char *TAG = "somax_audio";

#define MIC_SAMPLE_RATE     16000
#define MIC_CHANNELS        2
#define MIC_BITS            16
#define MIC_FRAME_MS        20
#define MIC_SAMPLES_PER_CH  (MIC_SAMPLE_RATE * MIC_FRAME_MS / 1000)
#define MIC_FRAME_BYTES     (MIC_SAMPLES_PER_CH * MIC_CHANNELS * (MIC_BITS / 8))
#define DOWNLINK_RING_BYTES (SOMAX_DOWNLINK_FRAME_BYTES * 50) /* ~1 s */
#define VAD_THRESHOLD_RMS   900.0f
#define VAD_HOLD_FRAMES     8

static esp_codec_dev_handle_t s_mic;
static esp_codec_dev_handle_t s_spk;
static bool s_speaker_enabled = false;
static uint8_t s_volume = 60;
static bool s_call_active;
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

static esp_err_t ensure_speaker_opened(void)
{
    if (s_spk) return ESP_OK;
    s_spk = bsp_audio_codec_speaker_init();
    if (!s_spk) {
        ESP_LOGW(TAG, "bsp_audio_codec_speaker_init failed");
        return ESP_FAIL;
    }
    esp_codec_dev_sample_info_t fs = {
        .bits_per_sample = 16,
        .channel = 1,
        .channel_mask = 0,
        .sample_rate = 24000,
        .mclk_multiple = 0,
    };
    esp_err_t err = esp_codec_dev_open(s_spk, &fs);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "esp_codec_dev_open(spk) failed: %s", esp_err_to_name(err));
        return err;
    }
    esp_codec_dev_set_out_vol(s_spk, s_volume);
    return ESP_OK;
}

static void playback_task(void *arg)
{
    (void)arg;
    while (1) {
        if (!s_down_rb) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        size_t item_size = 0;
        void *item = xRingbufferReceiveUpTo(s_down_rb, &item_size, pdMS_TO_TICKS(50), SOMAX_DOWNLINK_FRAME_BYTES);
        if (!item) {
            continue;
        }
        if (s_speaker_enabled && s_spk && item_size > 0) {
            esp_codec_dev_write(s_spk, item, (int)item_size);
        }
        vRingbufferReturnItem(s_down_rb, item);
    }
}

esp_err_t somax_audio_set_speaker_enabled(bool enabled)
{
    if (enabled) {
        esp_err_t err = ensure_speaker_opened();
        if (err != ESP_OK) {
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

bool somax_audio_get_speaker_enabled(void)
{
    return s_speaker_enabled;
}

void somax_audio_set_volume(uint8_t volume)
{
    if (volume > 100) volume = 100;
    s_volume = volume;
    if (s_spk) {
        esp_codec_dev_set_out_vol(s_spk, s_volume);
    }
}

static void mix_mono(const int16_t *stereo, int16_t *mono, int samples)
{
    for (int i = 0; i < samples; i++) {
        int32_t l = stereo[2 * i];
        int32_t r = stereo[2 * i + 1];
        mono[i] = (int16_t)((l + r) / 2);
    }
}

static void maybe_barge_in(void)
{
    if (!s_playing || !s_call_active || s_muted) return;
    if (!s_vad) return;

    s_barge_ins++;
    char *json = somax_json_barge_in(NULL, "local_vad");
    if (json) {
        somax_ws_send_text(json);
        free(json);
    }
    somax_audio_flush(s_active_resp_hash);
    s_playing = false;
    ESP_LOGI(TAG, "Local VAD barge_in (#%lu)", (unsigned long)s_barge_ins);
}

static void capture_task(void *arg)
{
    (void)arg;
    int16_t *stereo = (int16_t *)heap_caps_malloc(MIC_FRAME_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    int16_t *mono = (int16_t *)heap_caps_malloc(SOMAX_UPLINK_FRAME_BYTES, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    uint8_t *packet = (uint8_t *)heap_caps_malloc(SOMAX_AUDIO_HEADER_BYTES + SOMAX_UPLINK_FRAME_BYTES,
                                                  MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!stereo || !mono || !packet) {
        ESP_LOGE(TAG, "audio buffer alloc failed");
        vTaskDelete(NULL);
        return;
    }

    double sum_l = 0, sum_r = 0;
    uint32_t acc = 0;
    uint32_t frame = 0;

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
            maybe_barge_in();
            bringup_state_set_audio(true, s_pa_muted, s_l_rms, s_r_rms, s_l_db, s_r_db, frame);
            sum_l = sum_r = 0;
            acc = 0;
        }

        if (s_call_active && !s_muted && somax_ws_is_ready()) {
            mix_mono(stereo, mono, MIC_SAMPLES_PER_CH);
            size_t out_len = 0;
            if (somax_audio_frame_encode(packet, SOMAX_AUDIO_HEADER_BYTES + SOMAX_UPLINK_FRAME_BYTES,
                                         &out_len, SOMAX_AUDIO_KIND_UPLINK, s_up_seq++, 0,
                                         (const uint8_t *)mono, SOMAX_UPLINK_FRAME_BYTES) == ESP_OK) {
                if (somax_ws_send_bin(packet, out_len) == ESP_OK) {
                    s_up_frames++;
                }
            }
        }
    }
}

esp_err_t somax_audio_start(void)
{
    s_lock = xSemaphoreCreateMutex();
    init_pa_gpio_muted();
    somax_config_t cfg;
    somax_config_get(&cfg);
    s_volume = cfg.volume;
    s_speaker_enabled = false;

    s_down_rb = xRingbufferCreate(DOWNLINK_RING_BYTES, RINGBUF_TYPE_BYTEBUF);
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

    s_mic = bsp_audio_codec_microphone_init();
    if (!s_mic) return ESP_FAIL;

    esp_codec_dev_sample_info_t fs = {
        .bits_per_sample = MIC_BITS,
        .channel = MIC_CHANNELS,
        .channel_mask = 0,
        .sample_rate = MIC_SAMPLE_RATE,
        .mclk_multiple = 0,
    };
    ret = esp_codec_dev_open(s_mic, &fs);
    if (ret != ESP_OK) return ret;
    esp_codec_dev_set_in_gain(s_mic, 24.0f);

    bringup_state_set_audio(true, true, 0, 0, -96.0f, -96.0f, 0);
    xTaskCreatePinnedToCore(capture_task, "somax_mic", 6144, NULL, 6, NULL, 1);
    xTaskCreatePinnedToCore(playback_task, "somax_spk", 4096, NULL, 5, NULL, 1);
    if (cfg.speaker_enabled) {
        somax_audio_set_speaker_enabled(true);
    }
    ESP_LOGI(TAG, "Audio ready (16 kHz mic uplink + 24 kHz downlink player, PA=%s)", s_pa_muted ? "muted" : "on");
    return ESP_OK;
}

void somax_audio_set_call_active(bool active)
{
    s_call_active = active;
    somax_ws_set_call_active(active);
}

void somax_audio_set_muted(bool muted)
{
    s_muted = muted;
}

void somax_audio_set_playing(bool playing)
{
    s_playing = playing;
}

void somax_audio_on_downlink(const uint8_t *frame, size_t len)
{
    somax_audio_frame_t af;
    if (somax_audio_frame_decode(frame, len, &af) != ESP_OK) {
        s_down_dropped++;
        return;
    }
    if (af.kind != SOMAX_AUDIO_KIND_DOWNLINK && af.kind != SOMAX_AUDIO_KIND_CUE) {
        s_down_dropped++;
        return;
    }
    if (s_active_resp_hash != 0 && af.response_id_hash != 0 &&
        af.response_id_hash != s_active_resp_hash) {
        /* stale response after barge-in / flush */
        s_down_dropped++;
        return;
    }
    if (af.response_id_hash) {
        s_active_resp_hash = af.response_id_hash;
    }
    s_playing = true;
    s_down_frames++;
    if (s_down_rb && af.payload && af.length) {
        if (xRingbufferSend(s_down_rb, af.payload, af.length, 0) != pdTRUE) {
            /* overrun: drop oldest by resetting — Stage 4 player will drain properly */
            s_down_dropped++;
        }
    }
}

void somax_audio_flush(uint32_t response_id_hash)
{
    (void)response_id_hash;
    s_playing = false;
    s_active_resp_hash = 0;
    if (!s_down_rb) return;
    size_t item_size = 0;
    void *item;
    while ((item = xRingbufferReceive(s_down_rb, &item_size, 0)) != NULL) {
        vRingbufferReturnItem(s_down_rb, item);
    }
}

void somax_audio_get_stats(somax_audio_stats_t *out)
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

int somax_audio_level_0_100(void)
{
    float mix = 0.5f * (s_l_rms + s_r_rms);
    int lvl = (int)(mix / 200.0f);
    if (lvl < 0) lvl = 0;
    if (lvl > 100) lvl = 100;
    return lvl;
}

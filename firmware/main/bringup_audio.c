#include "bringup_audio.h"
#include "bringup_state.h"

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "bsp/esp32_s31_korvo_1.h"

static const char *TAG = "bringup_audio";

#define MIC_SAMPLE_RATE     16000
#define MIC_CHANNELS        2
#define MIC_BITS_PER_SAMPLE 16
#define MIC_FRAME_MS        20
#define MIC_SAMPLES_PER_CH  (MIC_SAMPLE_RATE * MIC_FRAME_MS / 1000) // 320 samples/ch
#define MIC_FRAME_BYTES     (MIC_SAMPLES_PER_CH * MIC_CHANNELS * (MIC_BITS_PER_SAMPLE / 8)) // 1280 bytes

static esp_codec_dev_handle_t s_mic_dev = NULL;

static float rms_to_dbfs(float rms)
{
    if (rms < 1.0f) {
        return -96.0f;
    }
    float db = 20.0f * log10f(rms / 32768.0f);
    return (db < -96.0f) ? -96.0f : db;
}

static void mic_capture_task(void *arg)
{
    int16_t *buf = (int16_t *)malloc(MIC_FRAME_BYTES);
    if (!buf) {
        ESP_LOGE(TAG, "Failed to allocate %d-byte audio buffer", MIC_FRAME_BYTES);
        bringup_state_set_audio(false, true, 0, 0, -96.0f, -96.0f, 0);
        vTaskDelete(NULL);
        return;
    }

    uint32_t frame_cnt = 0;
    double sum_l_sq = 0.0;
    double sum_r_sq = 0.0;
    uint32_t acc_samples = 0;
    int16_t peak_l = 0;
    int16_t peak_r = 0;

    while (1) {
        esp_err_t ret = esp_codec_dev_read(s_mic_dev, buf, MIC_FRAME_BYTES);
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "esp_codec_dev_read failed: %s", esp_err_to_name(ret));
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }

        frame_cnt++;
        for (int i = 0; i < MIC_SAMPLES_PER_CH; i++) {
            int16_t l = buf[2 * i];
            int16_t r = buf[2 * i + 1];
            sum_l_sq += (double)l * (double)l;
            sum_r_sq += (double)r * (double)r;
            int16_t al = (l < 0) ? (int16_t)(-l) : l;
            int16_t ar = (r < 0) ? (int16_t)(-r) : r;
            if (al > peak_l) peak_l = al;
            if (ar > peak_r) peak_r = ar;
        }
        acc_samples += MIC_SAMPLES_PER_CH;

        // Update UI every 100 ms (5 frames)
        if ((frame_cnt % 5) == 0 && acc_samples > 0) {
            float l_rms = (float)sqrt(sum_l_sq / (double)acc_samples);
            float r_rms = (float)sqrt(sum_r_sq / (double)acc_samples);
            float l_db = rms_to_dbfs(l_rms);
            float r_db = rms_to_dbfs(r_rms);

            bringup_state_set_audio(true, true, l_rms, r_rms, l_db, r_db, frame_cnt);

            // Log to UART every 1 s (50 frames)
            if ((frame_cnt % 50) == 0) {
                ESP_LOGI(TAG, "Dual-Mic 16kHz | L(MIC2): RMS=%.1f (%.1f dBFS, peak=%d) | R(MIC1): RMS=%.1f (%.1f dBFS, peak=%d) | frames=%lu",
                         l_rms, l_db, peak_l, r_rms, r_db, peak_r, (unsigned long)frame_cnt);
            }

            sum_l_sq = 0.0;
            sum_r_sq = 0.0;
            acc_samples = 0;
            peak_l = 0;
            peak_r = 0;
        }
    }
}

esp_err_t bringup_audio_start(void)
{
    // Explicitly keep NS4150B speaker amp muted (GPIO7 = LOW) so no pop occurs without speaker
    gpio_config_t pa_cfg = {
        .pin_bit_mask = (1ULL << BSP_POWER_AMP_IO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&pa_cfg);
    gpio_set_level(BSP_POWER_AMP_IO, 0);
    ESP_LOGI(TAG, "PA_CTRL (GPIO%d) forced LOW (NS4150B muted, safe without speaker)", BSP_POWER_AMP_IO);

    esp_err_t ret = bsp_i2c_init();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "bsp_i2c_init failed: %s", esp_err_to_name(ret));
        bringup_state_set_audio(false, true, 0, 0, -96.0f, -96.0f, 0);
        return ret;
    }

    i2s_std_config_t i2s_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(MIC_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIP_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = BSP_I2S_MCLK,
            .bclk = BSP_I2S_SCLK,
            .ws = BSP_I2S_LCLK,
            .dout = BSP_I2S_DOUT,
            .din = BSP_I2S_DSIN,
            .invert_flags = {
                .mclk_inv = false,
                .bclk_inv = false,
                .ws_inv = false,
            },
        },
    };
    ret = bsp_audio_init(&i2s_cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "bsp_audio_init(16kHz) failed: %s", esp_err_to_name(ret));
        bringup_state_set_audio(false, true, 0, 0, -96.0f, -96.0f, 0);
        return ret;
    }

    s_mic_dev = bsp_audio_codec_microphone_init();
    if (!s_mic_dev) {
        ESP_LOGE(TAG, "bsp_audio_codec_microphone_init returned NULL");
        bringup_state_set_audio(false, true, 0, 0, -96.0f, -96.0f, 0);
        return ESP_FAIL;
    }

    esp_codec_dev_sample_info_t fs = {
        .bits_per_sample = MIC_BITS_PER_SAMPLE,
        .channel = MIC_CHANNELS,
        .channel_mask = 0,
        .sample_rate = MIC_SAMPLE_RATE,
        .mclk_multiple = 0,
    };
    ret = esp_codec_dev_open(s_mic_dev, &fs);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_codec_dev_open failed: %s", esp_err_to_name(ret));
        bringup_state_set_audio(false, true, 0, 0, -96.0f, -96.0f, 0);
        return ret;
    }

    // Set moderate analog/digital mic gain for desktop voice bring-up
    esp_codec_dev_set_in_gain(s_mic_dev, 24.0f);
    ESP_LOGI(TAG, "ES8389 dual-mic initialized: %d Hz, %d-ch, %d-bit (frame=%d bytes / %d ms)",
             MIC_SAMPLE_RATE, MIC_CHANNELS, MIC_BITS_PER_SAMPLE, MIC_FRAME_BYTES, MIC_FRAME_MS);

    bringup_state_set_audio(true, true, 0, 0, -96.0f, -96.0f, 0);
    xTaskCreate(mic_capture_task, "mic_bringup", 4096, NULL, 5, NULL);
    return ESP_OK;
}

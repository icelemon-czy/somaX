#include "lulu_player.h"
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp32s31/rom/tjpgd.h"

static const char *TAG = "lulu_player";

#define LULU_PX_COUNT (LULU_CLIP_W * LULU_CLIP_H)
#define LULU_BUF_BYTES (LULU_PX_COUNT * sizeof(uint16_t))
#define LULU_BG_RGB565 ((uint16_t)(((0xFBu >> 3) << 11) | ((0xF6u >> 2) << 5) | (0xECu >> 3)))

/* Triple buffer: front = on screen, ready = decoded and waiting for the UI to swap it in,
 * third = free for the next decode. With two buffers the decoder could overwrite a
 * decoded frame that the UI had not swapped in yet, dropping it and making playback uneven. */
#define LULU_NBUF 3
static uint16_t *s_buf[LULU_NBUF];
static lv_image_dsc_t s_dsc[LULU_NBUF];
static volatile int s_front = 0;
static volatile int s_ready_idx = -1;
static portMUX_TYPE s_buf_mux = portMUX_INITIALIZER_UNLOCKED;

static const lulu_clip_t *volatile s_req_clip = NULL;
static volatile uint16_t s_req_frame = 0;
static volatile uint32_t s_req_seq = 0;
static const lulu_clip_t *s_last_req_clip = NULL;
static uint16_t s_last_req_frame = 0xFFFF;

static TaskHandle_t s_dec_task = NULL;
static uint8_t s_jd_pool[4096] __attribute__((aligned(4)));

static volatile uint64_t s_dec_us_sum = 0;
static volatile uint32_t s_dec_count = 0;

typedef struct {
    const uint8_t *src;
    uint32_t size;
    uint32_t pos;
    uint16_t *dst;
} jd_ctx_t;

static UINT jd_in_cb(JDEC *jd, BYTE *buff, UINT nbyte)
{
    jd_ctx_t *ctx = (jd_ctx_t *)jd->device;
    uint32_t rem = (ctx->pos < ctx->size) ? (ctx->size - ctx->pos) : 0;
    if (nbyte > rem) nbyte = (UINT)rem;
    if (buff && nbyte > 0) {
        memcpy(buff, ctx->src + ctx->pos, nbyte);
    }
    ctx->pos += nbyte;
    return nbyte;
}

static UINT jd_out_cb(JDEC *jd, void *bitmap, JRECT *rect)
{
    jd_ctx_t *ctx = (jd_ctx_t *)jd->device;
    const uint8_t *src = (const uint8_t *)bitmap;
    int x0 = rect->left;
    int x1 = rect->right;
    int y0 = rect->top;
    int y1 = rect->bottom;
    int w = x1 - x0 + 1;

    for (int y = y0; y <= y1; y++) {
        if (y >= LULU_CLIP_H) break;
        uint16_t *row = ctx->dst + y * LULU_CLIP_W + x0;
        const uint8_t *sp = src + (y - y0) * w * 3;
        int lim = (x1 < LULU_CLIP_W) ? w : (LULU_CLIP_W - x0);
        for (int i = 0; i < lim; i++) {
            uint16_t r = sp[0];
            uint16_t g = sp[1];
            uint16_t b = sp[2];
            row[i] = (uint16_t)(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
            sp += 3;
        }
    }
    return 1;
}

static bool decode_jpeg_to_buf(const lulu_clip_t *clip, uint16_t frame_idx, uint16_t *dst, uint32_t *out_us)
{
    if (!clip || frame_idx >= clip->frame_count || !dst) return false;
    const lulu_jpeg_frame_t *fr = &clip->frames[frame_idx];
    jd_ctx_t ctx = {
        .src = clip->blob + fr->offset,
        .size = fr->size,
        .pos = 0,
        .dst = dst,
    };
    JDEC jdec;
    int64_t t0 = esp_timer_get_time();
    JRESULT res = jd_prepare(&jdec, jd_in_cb, s_jd_pool, sizeof(s_jd_pool), &ctx);
    if (res != JDR_OK) {
        ESP_LOGW(TAG, "jd_prepare failed: %d (frame=%u sz=%lu)", (int)res, frame_idx, (unsigned long)fr->size);
        return false;
    }
    res = jd_decomp(&jdec, jd_out_cb, 0);
    int64_t dt = esp_timer_get_time() - t0;
    if (res != JDR_OK) {
        ESP_LOGW(TAG, "jd_decomp failed: %d (frame=%u)", (int)res, frame_idx);
        return false;
    }
    if (out_us) *out_us = (uint32_t)dt;
    s_dec_us_sum += (uint64_t)dt;
    s_dec_count++;
    return true;
}

static int pick_decode_buf(void)
{
    for (int i = 0; i < LULU_NBUF; i++) {
        if (i != s_front && i != s_ready_idx) return i;
    }
    return -1;
}

static void lulu_decode_task(void *arg)
{
    (void)arg;
    uint32_t last_seq = 0;
    while (1) {
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(100));
        while (s_req_seq != last_seq) {
            /* A decoded frame is still waiting to be shown: don't overwrite it.
             * Wait for the UI swap (it notifies us); bounded so a hidden page can't stall us. */
            int waited_ms = 0;
            while (s_ready_idx >= 0 && waited_ms < 60) {
                ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(5));
                waited_ms += 5;
            }
            uint32_t seq = s_req_seq;
            const lulu_clip_t *clip = s_req_clip;
            uint16_t fidx = s_req_frame;
            portENTER_CRITICAL(&s_buf_mux);
            int back = pick_decode_buf();
            portEXIT_CRITICAL(&s_buf_mux);
            uint32_t us = 0;
            if (back >= 0 && decode_jpeg_to_buf(clip, fidx, s_buf[back], &us)) {
                portENTER_CRITICAL(&s_buf_mux);
                s_ready_idx = back;
                portEXIT_CRITICAL(&s_buf_mux);
            }
            last_seq = seq;
        }
    }
}

esp_err_t lulu_player_init(void)
{
    if (s_buf[0] && s_buf[1]) return ESP_OK;

    for (int i = 0; i < LULU_NBUF; i++) {
        s_buf[i] = (uint16_t *)heap_caps_malloc(LULU_BUF_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (!s_buf[i]) {
            ESP_LOGE(TAG, "PSRAM alloc failed for buffer %d (%u B)", i, (unsigned)LULU_BUF_BYTES);
            return ESP_ERR_NO_MEM;
        }
        memset(&s_dsc[i], 0, sizeof(s_dsc[i]));
        s_dsc[i].header.magic = LV_IMAGE_HEADER_MAGIC;
        s_dsc[i].header.cf = LV_COLOR_FORMAT_RGB565;
        s_dsc[i].header.w = LULU_CLIP_W;
        s_dsc[i].header.h = LULU_CLIP_H;
        s_dsc[i].header.stride = LULU_CLIP_W * 2;
        s_dsc[i].data_size = LULU_BUF_BYTES;
        s_dsc[i].data = (const uint8_t *)s_buf[i];
    }

    uint32_t us0 = 0;
    bool ok = decode_jpeg_to_buf(&lulu_clip_statics, LULU_STATIC_IDLE_NEUTRAL, s_buf[0], &us0);
    for (int i = 1; i < LULU_NBUF; i++) memcpy(s_buf[i], s_buf[0], LULU_BUF_BYTES);
    s_front = 0;
    s_ready_idx = -1;
    s_last_req_clip = &lulu_clip_statics;
    s_last_req_frame = LULU_STATIC_IDLE_NEUTRAL;

    uint16_t corner_px = s_buf[0][0];
    ESP_LOGI(TAG, "init %s: 200x200x2 PSRAM=%u KB, first decode=%.2f ms, corner_px=0x%04x (expected #FBF6EC=0x%04x)",
             ok ? "OK" : "FAIL", (unsigned)((LULU_BUF_BYTES * LULU_NBUF) / 1024),
             (double)us0 / 1000.0, (unsigned)corner_px, (unsigned)LULU_BG_RGB565);

    BaseType_t ret = xTaskCreatePinnedToCore(lulu_decode_task, "lulu_jpg", 6144, NULL, 3, &s_dec_task, 0);
    if (ret != pdPASS) {
        ESP_LOGE(TAG, "Failed to create lulu_jpg task");
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}

const lv_image_dsc_t *lulu_player_current_dsc(void)
{
    return &s_dsc[s_front];
}

void lulu_player_request(const lulu_clip_t *clip, uint16_t frame_idx)
{
    if (!clip || !s_dec_task) return;
    if (clip == s_last_req_clip && frame_idx == s_last_req_frame) return;
    s_last_req_clip = clip;
    s_last_req_frame = frame_idx;
    s_req_clip = clip;
    s_req_frame = frame_idx;
    s_req_seq++;
    xTaskNotifyGive(s_dec_task);
}

const lv_image_dsc_t *lulu_player_poll_ready(void)
{
    portENTER_CRITICAL(&s_buf_mux);
    int idx = s_ready_idx;
    if (idx < 0 || idx == s_front) {
        portEXIT_CRITICAL(&s_buf_mux);
        return NULL;
    }
    s_front = idx;
    s_ready_idx = -1;
    portEXIT_CRITICAL(&s_buf_mux);
    if (s_dec_task) xTaskNotifyGive(s_dec_task);
    return &s_dsc[s_front];
}

uint32_t lulu_player_avg_decode_us(void)
{
    uint32_t c = s_dec_count;
    return c ? (uint32_t)(s_dec_us_sum / c) : 0;
}

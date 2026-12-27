#include "lulu_aec.h"

#include <math.h>
#include <string.h>
#include "esp_aec.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"

static const char *TAG = "lulu_aec";

#define AEC_RATE              16000
#define MIC_FRAME_SAMPLES     320                 /* 20 ms */
#define REF_RING_SAMPLES      16384               /* power of two, ~1.02 s of reference history */
#define REF_RING_MASK         (REF_RING_SAMPLES - 1)
#define AEC_DEFAULT_DELAY     480                 /* 30 ms assumed echo lag until the correlation locks */
#define MAX_DELAY_SAMPLES     6400                /* search echo delays up to 400 ms */
#define DELAY_STEP            8
#define DELAY_WINDOW          1024                /* 64 ms correlation window */
#define DELAY_SEARCH_PERIOD   5                   /* re-estimate every 5 mic frames = 100 ms */
#define REF_ACTIVE_RMS        150.0f
#define DELAY_MIN_SCORE       0.30f
#define IN_FIFO_SAMPLES       4096
#define OUT_FIFO_SAMPLES      4096
#define OUT_START_CUSHION     320                 /* prebuffer before emitting AEC output (~40 ms extra) */

static aec_handle_t *s_aec;
static bool s_active;
static int s_chunk;                               /* AEC frame size, 512 samples = 32 ms for FD */

static int16_t *s_ref_ring;
static volatile uint32_t s_ref_written;            /* total reference samples written (absolute index) */
static volatile int64_t s_ref_last_us;             /* time the newest reference sample was written */
static portMUX_TYPE s_ref_mux = portMUX_INITIALIZER_UNLOCKED;

static int16_t *s_in_mic;                         /* mic samples waiting for a full AEC chunk */
static int16_t *s_in_ref;                         /* aligned reference samples, same count as s_in_mic */
static int s_in_count;
static int16_t *s_out_fifo;
static int s_out_count;
static bool s_out_started;

static int16_t *s_chunk_mic;
static int16_t *s_chunk_ref;
static int16_t *s_chunk_out;

static int16_t *s_delay_mic;                      /* recent mic history for delay estimation */
static int s_delay_mic_pos;
static int s_delay_mic_count;
static int16_t *s_ref_snapshot;
static uint32_t s_snapshot_end;                   /* absolute index just past the snapshot */
static int s_frames_since_search;
static int s_delay = -1;                          /* samples the echo lags the reference timeline */
static float s_delay_score;
static uint32_t s_mic_abs;                        /* absolute mic sample count (same clock as reference) */
static float s_ref_rms;
static uint32_t s_delay_updates;

static void *ps_alloc(size_t bytes, bool aligned)
{
    void *p = aligned ? heap_caps_aligned_alloc(16, bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
                      : heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!p) p = aligned ? heap_caps_aligned_alloc(16, bytes, MALLOC_CAP_8BIT) : heap_caps_malloc(bytes, MALLOC_CAP_8BIT);
    if (p) memset(p, 0, bytes);
    return p;
}

bool lulu_aec_init(void)
{
    if (s_active) return true;
    aec_config_t cfg = {
        .mic_num = 1,
        .ref_num = 1,
        .out_num = 1,
        .filter_length = 4,
        .sample_rate = AEC_RATE,
        .caps = MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
        .mode = AEC_MODE_FD_LOW_COST,
        .nlp_level = AEC_NLP_LEVEL_NORMAL,
    };
    s_aec = aec_create_from_config(&cfg);
    if (!s_aec) {
        ESP_LOGW(TAG, "AEC init failed: aec_create_from_config returned NULL; using plain barge-in hardening");
        return false;
    }
    s_chunk = aec_get_chunksize(s_aec);
    if (s_chunk <= 0 || s_chunk > 1024) {
        ESP_LOGW(TAG, "AEC init failed: unexpected chunk size %d", s_chunk);
        aec_destroy(s_aec);
        s_aec = NULL;
        return false;
    }
    s_ref_ring = ps_alloc(REF_RING_SAMPLES * sizeof(int16_t), false);
    s_in_mic = ps_alloc(IN_FIFO_SAMPLES * sizeof(int16_t), false);
    s_in_ref = ps_alloc(IN_FIFO_SAMPLES * sizeof(int16_t), false);
    s_out_fifo = ps_alloc(OUT_FIFO_SAMPLES * sizeof(int16_t), false);
    s_chunk_mic = ps_alloc((size_t)s_chunk * sizeof(int16_t), true);
    s_chunk_ref = ps_alloc((size_t)s_chunk * sizeof(int16_t), true);
    s_chunk_out = ps_alloc((size_t)s_chunk * sizeof(int16_t), true);
    s_delay_mic = ps_alloc(DELAY_WINDOW * sizeof(int16_t), false);
    s_ref_snapshot = ps_alloc(REF_RING_SAMPLES * sizeof(int16_t), false);
    if (!s_ref_ring || !s_in_mic || !s_in_ref || !s_out_fifo || !s_chunk_mic || !s_chunk_ref ||
        !s_chunk_out || !s_delay_mic || !s_ref_snapshot) {
        ESP_LOGW(TAG, "AEC init failed: buffer allocation failed; using plain barge-in hardening");
        aec_destroy(s_aec);
        s_aec = NULL;
        return false;
    }
    s_active = true;
    ESP_LOGI(TAG, "AEC ready: esp-sr FD_LOW_COST linear+NLP(normal), 16 kHz, 1 mic + software playback reference, "
                  "filter_length=4, chunk=%d samples (%d ms), delay search 0-%d ms",
             s_chunk, s_chunk * 1000 / AEC_RATE, MAX_DELAY_SAMPLES * 1000 / AEC_RATE);
    return true;
}

bool lulu_aec_is_active(void)
{
    return s_active;
}

float lulu_aec_reference_rms(void)
{
    return s_ref_rms;
}

static void ref_write(const int16_t *samples, size_t n, bool stereo)
{
    uint32_t w = s_ref_written;
    for (size_t i = 0; i < n; i++) {
        s_ref_ring[(w + i) & REF_RING_MASK] = stereo ? samples[2 * i] : 0;
    }
    portENTER_CRITICAL(&s_ref_mux);
    s_ref_written = w + (uint32_t)n;
    s_ref_last_us = esp_timer_get_time();
    portEXIT_CRITICAL(&s_ref_mux);
}

void lulu_aec_push_reference(const int16_t *stereo, size_t frames)
{
    if (!s_active || !stereo || frames == 0) return;
    ref_write(stereo, frames, true);
}

/* Insert silence for time the speaker was not fed, so the reference timeline follows the sample clock. */
static void ref_fill_idle_gap(void)
{
    uint32_t w;
    int64_t last;
    portENTER_CRITICAL(&s_ref_mux);
    w = s_ref_written;
    last = s_ref_last_us;
    portEXIT_CRITICAL(&s_ref_mux);
    int64_t now = esp_timer_get_time();
    if (last == 0) {
        /* nothing played yet: keep the timeline moving with silence */
        ref_write(NULL, MIC_FRAME_SAMPLES, false);
        return;
    }
    int64_t gap_us = now - last;
    if (gap_us <= 40000) return;                  /* playback writes every ~20 ms while active */
    int64_t missing = (gap_us - 20000) * AEC_RATE / 1000000;
    if (missing <= 0) return;
    if (missing > REF_RING_SAMPLES / 2) missing = REF_RING_SAMPLES / 2;
    ref_write(NULL, (size_t)missing, false);
    (void)w;
}

static void take_snapshot(void)
{
    portENTER_CRITICAL(&s_ref_mux);
    uint32_t w = s_ref_written;
    portEXIT_CRITICAL(&s_ref_mux);
    uint32_t start = w - REF_RING_SAMPLES;
    for (int i = 0; i < REF_RING_SAMPLES; i++) {
        s_ref_snapshot[i] = s_ref_ring[(start + (uint32_t)i) & REF_RING_MASK];
    }
    s_snapshot_end = w;
}

static inline int16_t snap_at(uint32_t abs_idx)
{
    /* snapshot covers [s_snapshot_end - REF_RING_SAMPLES, s_snapshot_end) */
    uint32_t back = s_snapshot_end - abs_idx;
    if (back == 0 || back > REF_RING_SAMPLES) return 0;
    return s_ref_snapshot[REF_RING_SAMPLES - back];
}

static void delay_mic_push(const int16_t *mic)
{
    for (int i = 0; i < MIC_FRAME_SAMPLES; i++) {
        s_delay_mic[s_delay_mic_pos] = mic[i];
        s_delay_mic_pos = (s_delay_mic_pos + 1) % DELAY_WINDOW;
    }
    if (s_delay_mic_count < DELAY_WINDOW) s_delay_mic_count += MIC_FRAME_SAMPLES;
}

/* Integer normalized-correlation search.
 *
 * The previous version ran a full 0-400 ms lag scan (about 800 lags x 512 taps) in
 * software double precision, in a -Og build, every 100 ms, even while the speaker was
 * silent. That kept lulu_mic (core 1, prio 6) busy for far longer than a 20 ms frame,
 * starved IDLE1 (task watchdog) and dragged the character animation down to <1 fps.
 * Now: skip while the reference is silent, use int64 MACs, scan coarsely, and once
 * locked only track around the current delay. */
#define DELAY_COARSE_STEP     16
#define DELAY_TRACK_RADIUS    480                 /* +/-30 ms around a locked delay */
#define DELAY_FULL_EVERY      20                  /* full rescan every 20 searches (~2 s) while locked */

static uint32_t s_searches_since_full;
static uint32_t s_delay_search_max_us;

static inline int16_t mic_hist_at(int i)
{
    return s_delay_mic[(s_delay_mic_pos + i) % DELAY_WINDOW];
}

/* Returns |corr|^2-comparable score; writes reference energy. stride 1 or 4. */
static bool corr_at(int d, uint32_t mic_end, int stride, int64_t em, float *score_out)
{
    uint32_t ref_end = mic_end - (uint32_t)d;
    int64_t dot = 0, er = 0;
    for (int i = 0; i < DELAY_WINDOW; i += stride) {
        int32_t r = snap_at(ref_end - (uint32_t)(DELAY_WINDOW - i));
        dot += (int32_t)mic_hist_at(i) * r;
        er += r * r;
    }
    int64_t n = DELAY_WINDOW / stride;
    if (er < (int64_t)(REF_ACTIVE_RMS * REF_ACTIVE_RMS) * n || em <= 0) return false;
    float score = fabsf((float)dot) / sqrtf((float)em * (float)er);
    *score_out = score;
    return true;
}

static void estimate_delay(void)
{
    if (s_delay_mic_count < DELAY_WINDOW) return;
    int64_t now_us = esp_timer_get_time();

    int64_t em4 = 0;
    for (int i = 0; i < DELAY_WINDOW; i += 4) {
        int32_t v = mic_hist_at(i);
        em4 += v * v;
    }
    if (em4 < 1) return;

    uint32_t mic_end = s_mic_abs;
    if (s_snapshot_end < mic_end) return;

    /* Reference silent over the whole search span: nothing to align, keep the last delay. */
    int64_t ref_e = 0;
    uint32_t span = MAX_DELAY_SAMPLES + DELAY_WINDOW;
    uint32_t cnt = 0;
    for (uint32_t k = 0; k < span; k += 8) {
        int32_t r = snap_at(mic_end - k);
        ref_e += r * r;
        cnt++;
    }
    if (ref_e < (int64_t)(REF_ACTIVE_RMS * REF_ACTIVE_RMS) * (int64_t)cnt) return;

    bool full = (s_delay < 0) || (++s_searches_since_full >= DELAY_FULL_EVERY);
    int lo = 0, hi = MAX_DELAY_SAMPLES, step = DELAY_COARSE_STEP;
    if (!full) {
        lo = s_delay - DELAY_TRACK_RADIUS;
        hi = s_delay + DELAY_TRACK_RADIUS;
        if (lo < 0) lo = 0;
        if (hi > MAX_DELAY_SAMPLES) hi = MAX_DELAY_SAMPLES;
        step = 8;
    } else {
        s_searches_since_full = 0;
    }

    int best_d = -1;
    float best = 0;
    for (int d = lo; d <= hi; d += step) {
        float score;
        if (!corr_at(d, mic_end, 4, em4, &score)) continue;
        if (score > best) {
            best = score;
            best_d = d;
        }
    }
    if (best_d < 0 || best < DELAY_MIN_SCORE) {
        if (!full) s_searches_since_full = DELAY_FULL_EVERY;   /* lost lock: full scan next time */
        return;
    }

    int64_t em1 = 0;
    for (int i = 0; i < DELAY_WINDOW; i++) {
        int32_t v = mic_hist_at(i);
        em1 += v * v;
    }
    int rlo = best_d - step + 1, rhi = best_d + step - 1;
    if (rlo < 0) rlo = 0;
    float best1 = 0;
    int best1_d = best_d;
    for (int d = rlo; d <= rhi && d <= MAX_DELAY_SAMPLES; d++) {
        float score;
        if (!corr_at(d, mic_end, 1, em1, &score)) continue;
        if (score > best1) {
            best1 = score;
            best1_d = d;
        }
    }
    if (best1 > 0) {
        best_d = best1_d;
        best = best1;
    }
    if (best < DELAY_MIN_SCORE) return;
    if (s_delay < 0 || abs(best_d - s_delay) > 4) {
        ESP_LOGI(TAG, "reference delay %d -> %d samples (%.1f ms), score=%.2f",
                 s_delay, best_d, best_d * 1000.0f / AEC_RATE, best);
    }
    s_delay = best_d;
    s_delay_score = best;
    s_delay_updates++;
    uint32_t took = (uint32_t)(esp_timer_get_time() - now_us);
    if (took > s_delay_search_max_us) s_delay_search_max_us = took;
}

static void out_push(const int16_t *samples, int n)
{
    if (s_out_count + n > OUT_FIFO_SAMPLES) {
        int drop = s_out_count + n - OUT_FIFO_SAMPLES;
        memmove(s_out_fifo, s_out_fifo + drop, (size_t)(s_out_count - drop) * sizeof(int16_t));
        s_out_count -= drop;
    }
    memcpy(s_out_fifo + s_out_count, samples, (size_t)n * sizeof(int16_t));
    s_out_count += n;
}

void lulu_aec_process_mic(const int16_t *mic, int16_t *out)
{
    if (!s_active) {
        memcpy(out, mic, MIC_FRAME_SAMPLES * sizeof(int16_t));
        s_ref_rms = 0;
        return;
    }
    ref_fill_idle_gap();
    take_snapshot();
    /* The mic frame was just captured, so its end lines up with "now" on the reference
     * timeline (the newest reference sample handed to I2S TX). The echo lag is then the
     * DMA + acoustic delay, which the correlation search below measures. */
    s_mic_abs = s_snapshot_end;
    /* s_mic_abs marks the end of this mic frame on the reference timeline. */
    delay_mic_push(mic);

    if (++s_frames_since_search >= DELAY_SEARCH_PERIOD) {
        s_frames_since_search = 0;
        estimate_delay();
    }

    /* aligned reference for this mic frame */
    int16_t ref_frame[MIC_FRAME_SAMPLES];
    double er = 0;
    int delay = s_delay >= 0 ? s_delay : AEC_DEFAULT_DELAY;
    for (int i = 0; i < MIC_FRAME_SAMPLES; i++) {
        uint32_t idx = s_mic_abs - (uint32_t)(MIC_FRAME_SAMPLES - i) - (uint32_t)delay;
        ref_frame[i] = snap_at(idx);
        er += (double)ref_frame[i] * ref_frame[i];
    }
    s_ref_rms = (float)sqrt(er / MIC_FRAME_SAMPLES);

    if (s_in_count + MIC_FRAME_SAMPLES <= IN_FIFO_SAMPLES) {
        memcpy(s_in_mic + s_in_count, mic, MIC_FRAME_SAMPLES * sizeof(int16_t));
        memcpy(s_in_ref + s_in_count, ref_frame, MIC_FRAME_SAMPLES * sizeof(int16_t));
        s_in_count += MIC_FRAME_SAMPLES;
    }
    while (s_in_count >= s_chunk) {
        memcpy(s_chunk_mic, s_in_mic, (size_t)s_chunk * sizeof(int16_t));
        memcpy(s_chunk_ref, s_in_ref, (size_t)s_chunk * sizeof(int16_t));
        aec_process(s_aec, s_chunk_mic, s_chunk_ref, s_chunk_out);
        out_push(s_chunk_out, s_chunk);
        s_in_count -= s_chunk;
        memmove(s_in_mic, s_in_mic + s_chunk, (size_t)s_in_count * sizeof(int16_t));
        memmove(s_in_ref, s_in_ref + s_chunk, (size_t)s_in_count * sizeof(int16_t));
    }

    if (!s_out_started && s_out_count >= MIC_FRAME_SAMPLES + OUT_START_CUSHION) {
        s_out_started = true;
        ESP_LOGI(TAG, "AEC output primed (%d samples buffered)", s_out_count);
    }
    if (s_out_started && s_out_count >= MIC_FRAME_SAMPLES) {
        memcpy(out, s_out_fifo, MIC_FRAME_SAMPLES * sizeof(int16_t));
        s_out_count -= MIC_FRAME_SAMPLES;
        memmove(s_out_fifo, s_out_fifo + MIC_FRAME_SAMPLES, (size_t)s_out_count * sizeof(int16_t));
    } else if (!s_out_started) {
        memcpy(out, mic, MIC_FRAME_SAMPLES * sizeof(int16_t));
    } else {
        memset(out, 0, MIC_FRAME_SAMPLES * sizeof(int16_t));
    }

    static uint32_t s_log_frames;
    if (++s_log_frames % 500 == 0) {
        ESP_LOGI(TAG, "AEC status: delay=%d samples score=%.2f updates=%lu ref_rms=%.0f out_fifo=%d search_max=%lu us",
                 s_delay, s_delay_score, (unsigned long)s_delay_updates, s_ref_rms, s_out_count,
                 (unsigned long)s_delay_search_max_us);
        s_delay_search_max_us = 0;
    }
}

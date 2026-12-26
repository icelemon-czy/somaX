#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Single-node Wi-Fi CSI presence / motion sensing (Korvo-1, ESP32-S31).
 * The CSI RX callback only reduces each packet to a few numbers; a 2 Hz
 * low-priority task aggregates them into the snapshot below and keeps two
 * small history rings for the 实时感知 page. */

typedef enum {
    LULU_CSI_CALIBRATING = 0, /* learning the quiet baseline (~8 s) */
    LULU_CSI_EMPTY,           /* 无人 / 极静 */
    LULU_CSI_STILL,           /* 静坐 / 微动 */
    LULU_CSI_MOVING,          /* 活动中 */
} lulu_csi_state_t;

typedef struct {
    bool enabled;            /* CSI acquisition configured and enabled */
    bool active;             /* CSI packets received within the last 3 s */
    int rssi;                /* dBm, averaged over the last window (0 if none) */
    float pkt_rate;          /* CSI packets per second (smoothed) */
    int motion_score;        /* 0-100, normalized against the adaptive quiet baseline */
    lulu_csi_state_t state;
    float motion_raw;        /* un-normalized motion metric (debug) */
    float baseline;          /* adaptive quiet baseline (debug) */
    uint32_t total_packets;  /* CSI packets since boot */
    uint32_t seq;            /* increments once per 2 Hz aggregation */
} lulu_csi_snapshot_t;

/* Recent motion waveform: one motion_score sample every 500 ms (2 Hz),
 * LULU_CSI_WAVE_LEN samples = the last 30 seconds. */
#define LULU_CSI_WAVE_LEN       60
/* Recent occupancy timeline: LULU_CSI_TIMELINE_LEN buckets of
 * LULU_CSI_BUCKET_SEC seconds; the newest bucket is the one in progress. */
#define LULU_CSI_TIMELINE_LEN   30
#define LULU_CSI_BUCKET_SEC     30
#define LULU_CSI_TL_NONE        0xFF  /* bucket not recorded yet */

typedef struct {
    uint8_t wave[LULU_CSI_WAVE_LEN];         /* oldest first, newest last; 0..count-1 valid */
    uint8_t wave_count;                      /* valid samples (<= LULU_CSI_WAVE_LEN) */
    uint8_t timeline[LULU_CSI_TIMELINE_LEN]; /* oldest first; lulu_csi_state_t or LULU_CSI_TL_NONE */
    uint32_t wave_seq;                       /* equals snapshot seq of the newest sample */
} lulu_csi_history_t;

esp_err_t lulu_csi_start(void);
void lulu_csi_get(lulu_csi_snapshot_t *out);
void lulu_csi_get_history(lulu_csi_history_t *out);
void lulu_csi_recalibrate(void);
const char *lulu_csi_state_str(lulu_csi_state_t st);

#ifdef __cplusplus
}
#endif

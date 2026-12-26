#include "lulu_csi.h"

#include <fcntl.h>
#include <math.h>
#include <string.h>
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "sdkconfig.h"

static const char *TAG = "lulu_csi";

#define CSI_MAX_SC          128   /* subcarrier amplitudes kept for temporal comparison */
#define CSI_TICK_MS         500   /* aggregation period: 2 Hz waveform samples */
#define CSI_CAL_TICKS       16    /* ~8 s of active calibration */
#define CSI_INACTIVE_MS     3000
#define CSI_WIN_TICKS       4     /* 4 x 500 ms = 2 s rolling motion window */
#define CSI_MIN_MOTION_N    3     /* fewer motion samples than this: hold the last value */
#define CSI_PROBE_MS        80    /* steady probe period (~12.5 Hz) */

/* Per-packet reduction accumulated between aggregations.
 * Written from the Wi-Fi task (CSI callback), read by the CSI task. */
typedef struct {
    uint32_t count;
    int32_t rssi_sum;
    float amp_sum;       /* sum of per-packet mean amplitude */
    float motion_sum;    /* sum of per-packet temporal change (relative) */
    uint32_t motion_n;
} csi_acc_t;

static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
static csi_acc_t s_acc;
static int64_t s_last_pkt_us;

/* Callback-private previous packet profile (only touched in the callback). */
/* Previous profile per CSI buffer length: legacy / HT / HE frames and ACKs
 * have different subcarrier layouts, so only compare like with like. */
#define CSI_LEN_SLOTS 6
static float s_prev_amp[CSI_LEN_SLOTS][CSI_MAX_SC];
static int s_prev_n[CSI_LEN_SLOTS];
static uint16_t s_prev_len[CSI_LEN_SLOTS];
static uint8_t s_prev_next;

static lulu_csi_snapshot_t s_snap;
static volatile bool s_recal_req;
static bool s_started;

/* History rings (CSI task writes, UI reads under s_mux). */
static uint8_t s_wave[LULU_CSI_WAVE_LEN];
static uint8_t s_wave_count;
static uint8_t s_wave_head;          /* next write index */
static uint8_t s_tl[LULU_CSI_TIMELINE_LEN];
static uint8_t s_tl_count;
static uint8_t s_tl_head;
static uint16_t s_bucket_ticks;
static uint16_t s_bucket_hist[4];    /* state counts inside the current bucket */

static inline int csi_abs8(int v) { return v < 0 ? -v : v; }

/* Runs in the Wi-Fi task: no logging, no allocation, no network calls. */
static void csi_rx_cb(void *ctx, wifi_csi_info_t *info)
{
    (void)ctx;
    if (!info || !info->buf || info->len < 4) return;

    /* Count every CSI report the radio delivers (same as the previous build,
     * which sustained ~20-80 pkt/s). Filtering by transmitter MAC was tried and
     * dropped the rate to ~1 pkt/s, so it is not used. */

    const int8_t *b = info->buf;
    int len = info->len;
    int off = info->first_word_invalid ? 4 : 0;
    if (off >= len) return;

    float amp[CSI_MAX_SC];
    int n = 0;
    float sum = 0.0f;
    for (int i = off; i + 1 < len && n < CSI_MAX_SC; i += 2) {
        /* |I| + |Q| approximates the subcarrier amplitude cheaply */
        float a = (float)(csi_abs8(b[i]) + csi_abs8(b[i + 1]));
        amp[n++] = a;
        sum += a;
    }
    if (n < 4) return;
    float mean = sum / (float)n;

    int slot = -1;
    for (int k = 0; k < CSI_LEN_SLOTS; k++) {
        if (s_prev_n[k] > 0 && s_prev_len[k] == (uint16_t)len) { slot = k; break; }
    }
    float motion = 0.0f;
    bool have_motion = false;
    if (slot >= 0 && s_prev_n[slot] == n && mean > 0.5f) {
        /* Normalize each profile by its own mean so AGC / power differences cancel. */
        float psum = 0.0f;
        for (int i = 0; i < n; i++) psum += s_prev_amp[slot][i];
        float pmean = psum / (float)n;
        if (pmean > 0.5f) {
            float d = 0.0f;
            for (int i = 0; i < n; i++) d += fabsf(amp[i] / mean - s_prev_amp[slot][i] / pmean);
            motion = d / (float)n;   /* relative temporal change of the channel shape */
            have_motion = true;
        }
    }
    if (slot < 0) {
        for (int k = 0; k < CSI_LEN_SLOTS; k++) {
            if (s_prev_n[k] == 0) { slot = k; break; }
        }
        if (slot < 0) {
            slot = s_prev_next;
            s_prev_next = (uint8_t)((s_prev_next + 1) % CSI_LEN_SLOTS);
        }
    }
    memcpy(s_prev_amp[slot], amp, sizeof(float) * (size_t)n);
    s_prev_n[slot] = n;
    s_prev_len[slot] = (uint16_t)len;

    int64_t now = esp_timer_get_time();
    portENTER_CRITICAL(&s_mux);
    s_acc.count++;
    s_acc.rssi_sum += info->rx_ctrl.rssi;
    s_acc.amp_sum += mean;
    if (have_motion) {
        s_acc.motion_sum += motion;
        s_acc.motion_n++;
    }
    s_last_pkt_us = now;
    portEXIT_CRITICAL(&s_mux);
}

/* Steady probe: a tiny UDP datagram to the router's discard port every ~80 ms.
 * The AP acknowledges each one, and those ACKs carry CSI, so the CSI stream
 * keeps a steady floor even when the network is otherwise idle. Non-blocking,
 * lowest priority, ~50 bytes per probe: no effect on audio or the WebSocket. */
static void csi_probe_task(void *arg)
{
    (void)arg;
    int sock = -1;
    const char payload[8] = "csi";
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(CSI_PROBE_MS));
        esp_netif_t *nif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
        esp_netif_ip_info_t ip;
        if (!nif || esp_netif_get_ip_info(nif, &ip) != ESP_OK || ip.gw.addr == 0 || ip.ip.addr == 0) {
            if (sock >= 0) { close(sock); sock = -1; }
            continue;
        }
        if (sock < 0) {
            sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
            if (sock < 0) continue;
            int fl = fcntl(sock, F_GETFL, 0);
            fcntl(sock, F_SETFL, fl | O_NONBLOCK);
        }
        struct sockaddr_in dst;
        memset(&dst, 0, sizeof(dst));
        dst.sin_family = AF_INET;
        dst.sin_port = htons(9);
        dst.sin_addr.s_addr = ip.gw.addr;
        (void)sendto(sock, payload, sizeof(payload), 0, (struct sockaddr *)&dst, sizeof(dst));
    }
}

static esp_err_t csi_configure(void)
{
    wifi_csi_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
#if CONFIG_SOC_WIFI_HE_SUPPORT
    cfg.enable = 1;
    cfg.acquire_csi_legacy = 1;
    cfg.acquire_csi_ht20 = 1;
    cfg.acquire_csi_ht40 = 1;
    cfg.acquire_csi_su = 1;
#if CONFIG_SOC_WIFI_MAC_VERSION_NUM == 3
    cfg.acquire_csi_force_lltf = 0;
    cfg.acquire_csi_vht = 1;
#endif
    cfg.dump_ack_en = 1;   /* AP ACK frames answering our uplink also carry CSI */
#else
    cfg.lltf_en = true;
    cfg.htltf_en = true;
    cfg.stbc_htltf2_en = true;
    cfg.ltf_merge_en = true;
    cfg.channel_filter_en = false;
    cfg.manu_scale = false;
    cfg.dump_ack_en = true;
#endif
    esp_err_t err = esp_wifi_set_csi_config(&cfg);
    if (err != ESP_OK) return err;
    /* Modem sleep powers the receiver down between beacons, which starves CSI
     * (a few packets/s, bursty). Keep the receiver always on; USB powered. */
    esp_err_t ps_err = esp_wifi_set_ps(WIFI_PS_NONE);
    if (ps_err != ESP_OK) ESP_LOGW(TAG, "disable Wi-Fi power save failed: %s", esp_err_to_name(ps_err));

    err = esp_wifi_set_csi_rx_cb(csi_rx_cb, NULL);
    if (err != ESP_OK) return err;
    /* Promiscuous RX lets the callback also see the AP's periodic beacons
     * (~10 Hz), so the CSI packet rate stays steady when data traffic is idle.
     * The callback stays O(subcarriers) and never touches the network stack. */
    wifi_promiscuous_filter_t filt = {
        .filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT | WIFI_PROMIS_FILTER_MASK_DATA | WIFI_PROMIS_FILTER_MASK_CTRL,
    };
    esp_wifi_set_promiscuous_filter(&filt);
    err = esp_wifi_set_promiscuous(true);
    if (err != ESP_OK) ESP_LOGW(TAG, "promiscuous enable failed: %s", esp_err_to_name(err));
    return esp_wifi_set_csi(true);
}

static void wave_push(uint8_t v)
{
    s_wave[s_wave_head] = v;
    s_wave_head = (uint8_t)((s_wave_head + 1) % LULU_CSI_WAVE_LEN);
    if (s_wave_count < LULU_CSI_WAVE_LEN) s_wave_count++;
}

static void timeline_push(uint8_t st)
{
    s_tl[s_tl_head] = st;
    s_tl_head = (uint8_t)((s_tl_head + 1) % LULU_CSI_TIMELINE_LEN);
    if (s_tl_count < LULU_CSI_TIMELINE_LEN) s_tl_count++;
}

/* Dominant state of the bucket in progress (ties favour the more active state). */
static uint8_t bucket_dominant(void)
{
    uint16_t best = 0;
    int best_st = -1;
    for (int st = LULU_CSI_MOVING; st >= LULU_CSI_CALIBRATING; st--) {
        if (s_bucket_hist[st] > best) { best = s_bucket_hist[st]; best_st = st; }
    }
    return best_st < 0 ? (uint8_t)LULU_CSI_TL_NONE : (uint8_t)best_st;
}

static void csi_task(void *arg)
{
    (void)arg;
    /* Wait until Wi-Fi is started (CSI config requires a started Wi-Fi driver). */
    for (int tries = 0; tries < 120; tries++) {
        esp_err_t err = csi_configure();
        if (err == ESP_OK) {
            portENTER_CRITICAL(&s_mux);
            s_snap.enabled = true;
            portEXIT_CRITICAL(&s_mux);
            ESP_LOGI(TAG, "Wi-Fi CSI enabled (presence/motion sensing)");
            break;
        }
        if (tries == 119) ESP_LOGE(TAG, "CSI enable failed: %s", esp_err_to_name(err));
        vTaskDelay(pdMS_TO_TICKS(500));
    }
    if (xTaskCreate(csi_probe_task, "lulu_csi_probe", 3072, NULL, 1, NULL) != pdPASS) {
        ESP_LOGW(TAG, "CSI probe task not started");
    }

    int cal_ticks = 0;
    float cal_sum = 0.0f;
    int cal_n = 0;
    float baseline = 0.0f;
    float smooth = 0.0f;
    float rate_ema = 0.0f;
    bool rate_init = false;
    lulu_csi_state_t cur = LULU_CSI_CALIBRATING;
    int cand_count = 0;
    lulu_csi_state_t cand = LULU_CSI_CALIBRATING;
    int score = 0;
    int64_t prev_us = esp_timer_get_time();
    float win_sum[CSI_WIN_TICKS] = {0};
    uint32_t win_n[CSI_WIN_TICKS] = {0};
    int win_i = 0;
    TickType_t wake = xTaskGetTickCount();

    int maint_ticks = 0;
    for (;;) {
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(CSI_TICK_MS));

        /* Wi-Fi start/connect can restore modem sleep or drop promiscuous RX
         * after CSI was configured, which starves idle CSI down to ~1 pkt/s.
         * Re-assert both once every 2 s (cheap getters, set only on change). */
        if (++maint_ticks >= 4) {
            maint_ticks = 0;
            wifi_ps_type_t ps = WIFI_PS_NONE;
            if (esp_wifi_get_ps(&ps) == ESP_OK && ps != WIFI_PS_NONE) esp_wifi_set_ps(WIFI_PS_NONE);
            bool prom = true;
            if (esp_wifi_get_promiscuous(&prom) == ESP_OK && !prom) esp_wifi_set_promiscuous(true);
        }

        csi_acc_t acc;
        int64_t last_us;
        portENTER_CRITICAL(&s_mux);
        acc = s_acc;
        memset(&s_acc, 0, sizeof(s_acc));
        last_us = s_last_pkt_us;
        portEXIT_CRITICAL(&s_mux);

        int64_t now = esp_timer_get_time();
        float dt_s = (float)(now - prev_us) / 1e6f;
        prev_us = now;
        if (dt_s < 0.1f) dt_s = 0.1f;

        if (s_recal_req) {
            s_recal_req = false;
            cal_ticks = 0;
            cal_sum = 0.0f;
            cal_n = 0;
            smooth = 0.0f;
            cur = LULU_CSI_CALIBRATING;
            cand_count = 0;
            score = 0;
            memset(win_sum, 0, sizeof(win_sum));
            memset(win_n, 0, sizeof(win_n));
            ESP_LOGI(TAG, "recalibrating quiet baseline");
        }

        bool active = last_us != 0 && (now - last_us) < (int64_t)CSI_INACTIVE_MS * 1000;
        float rate = (float)acc.count / dt_s;
        rate_ema = rate_init ? (0.85f * rate_ema + 0.15f * rate) : rate;
        rate_init = true;
        int rssi = acc.count ? (int)(acc.rssi_sum / (int32_t)acc.count) : 0;
        /* Rolling 2 s window (4 ticks): at a low idle packet rate a single
         * 500 ms tick may hold only 0-2 motion samples, which is noisy. Pooling
         * the last 2 s keeps the estimate stable without hiding real movement. */
        win_sum[win_i] = acc.motion_sum;
        win_n[win_i] = acc.motion_n;
        win_i = (win_i + 1) % CSI_WIN_TICKS;
        float pool_sum = 0.0f;
        uint32_t pool_n = 0;
        for (int k = 0; k < CSI_WIN_TICKS; k++) { pool_sum += win_sum[k]; pool_n += win_n[k]; }
        float raw = pool_n ? pool_sum / (float)pool_n : 0.0f;
        bool have = pool_n >= CSI_MIN_MOTION_N;

        /* Smooth the metric (~1.5 s time constant) to suppress single-tick spikes;
         * ticks with too few samples hold the previous value instead of jumping. */
        if (have) smooth = smooth <= 0.0f ? raw : (0.7f * smooth + 0.3f * raw);

        if (cur == LULU_CSI_CALIBRATING || baseline <= 0.0f) {
            if (have) {
                cal_sum += raw;
                cal_n++;
            }
            if (active) cal_ticks++;
            if (cal_ticks >= CSI_CAL_TICKS && cal_n >= 6) {
                baseline = cal_sum / (float)cal_n;
                if (baseline < 0.005f) baseline = 0.005f;
                cur = LULU_CSI_EMPTY;
                ESP_LOGI(TAG, "baseline calibrated: %.4f (%d samples)", baseline, cal_n);
            }
            score = 0;
        }
        if (cur != LULU_CSI_CALIBRATING && baseline > 0.0f) {
            /* ratio: 1.0 = quiet baseline. Map 1.0..2.2 -> 0..100 */
            float ratio = smooth / baseline;
            float s = (ratio - 1.0f) / 1.2f * 100.0f;
            if (s < 0.0f) s = 0.0f;
            if (s > 100.0f) s = 100.0f;
            if (have) score = (int)(s + 0.5f);

            lulu_csi_state_t want;
            if (score >= 45) want = LULU_CSI_MOVING;
            else if (score >= 15) want = LULU_CSI_STILL;
            else want = LULU_CSI_EMPTY;
            /* small hysteresis when leaving a state */
            if (cur == LULU_CSI_MOVING && want == LULU_CSI_STILL && score >= 38) want = LULU_CSI_MOVING;
            if (cur == LULU_CSI_STILL && want == LULU_CSI_EMPTY && score >= 10) want = LULU_CSI_STILL;

            if (want != cur) {
                if (want == cand) cand_count++;
                else { cand = want; cand_count = 1; }
                /* 2 Hz ticks: rise after ~1 s of sustained motion, fall after ~3 s quiet */
                int need = (want > cur) ? 2 : 6;
                if (cand_count >= need) {
                    cur = want;
                    cand_count = 0;
                }
            } else {
                cand_count = 0;
            }

            /* Adaptive baseline: follow slow drift while the room looks quiet.
             * Coefficients halved vs. the old 1 Hz loop to keep the same time constant. */
            if (have && cur != LULU_CSI_MOVING && ratio < 1.25f) {
                baseline = 0.985f * baseline + 0.015f * raw;
                if (baseline < 0.005f) baseline = 0.005f;
            } else if (have && ratio < 0.9f) {
                baseline = 0.995f * baseline + 0.005f * raw;
            }
        }

        /* Occupancy bucket: accumulate, and close it every LULU_CSI_BUCKET_SEC. */
        portENTER_CRITICAL(&s_mux);
        s_bucket_hist[cur < 4 ? cur : 0]++;
        s_bucket_ticks++;
        bool close_bucket = s_bucket_ticks >= (LULU_CSI_BUCKET_SEC * 1000 / CSI_TICK_MS);
        s_snap.active = active;
        if (acc.count) s_snap.rssi = rssi;
        s_snap.pkt_rate = rate_ema;
        s_snap.motion_score = score;
        s_snap.state = cur;
        s_snap.motion_raw = raw;
        s_snap.baseline = baseline;
        s_snap.total_packets += acc.count;
        s_snap.seq++;
        wave_push((uint8_t)(score < 0 ? 0 : score > 100 ? 100 : score));
        if (close_bucket) {
            timeline_push(bucket_dominant());
            memset(s_bucket_hist, 0, sizeof(s_bucket_hist));
            s_bucket_ticks = 0;
        }
        portEXIT_CRITICAL(&s_mux);
    }
}

esp_err_t lulu_csi_start(void)
{
#if !CONFIG_ESP_WIFI_CSI_ENABLED
    ESP_LOGW(TAG, "CONFIG_ESP_WIFI_CSI_ENABLED is off; CSI sensing disabled");
    return ESP_ERR_NOT_SUPPORTED;
#else
    if (s_started) return ESP_OK;
    memset(&s_snap, 0, sizeof(s_snap));
    s_snap.state = LULU_CSI_CALIBRATING;
    if (xTaskCreate(csi_task, "lulu_csi", 4096, NULL, 2, NULL) != pdPASS) return ESP_ERR_NO_MEM;
    s_started = true;
    return ESP_OK;
#endif
}

void lulu_csi_get(lulu_csi_snapshot_t *out)
{
    if (!out) return;
    portENTER_CRITICAL(&s_mux);
    *out = s_snap;
    portEXIT_CRITICAL(&s_mux);
}

void lulu_csi_get_history(lulu_csi_history_t *out)
{
    if (!out) return;
    portENTER_CRITICAL(&s_mux);
    /* Waveform: oldest first, newest last. */
    out->wave_count = s_wave_count;
    out->wave_seq = s_snap.seq;
    int start = (s_wave_head + LULU_CSI_WAVE_LEN - s_wave_count) % LULU_CSI_WAVE_LEN;
    for (int i = 0; i < LULU_CSI_WAVE_LEN; i++) {
        out->wave[i] = i < s_wave_count ? s_wave[(start + i) % LULU_CSI_WAVE_LEN] : 0;
    }
    /* Timeline: oldest first; completed buckets, then the bucket in progress.
     * If that exceeds the ring length, drop the oldest completed bucket. */
    memset(out->timeline, LULU_CSI_TL_NONE, sizeof(out->timeline));
    int n = s_tl_count;
    int skip = (n + 1 > LULU_CSI_TIMELINE_LEN) ? n + 1 - LULU_CSI_TIMELINE_LEN : 0;
    int tstart = (s_tl_head + LULU_CSI_TIMELINE_LEN - n) % LULU_CSI_TIMELINE_LEN;
    int o = 0;
    for (int i = skip; i < n; i++) out->timeline[o++] = s_tl[(tstart + i) % LULU_CSI_TIMELINE_LEN];
    out->timeline[o] = bucket_dominant();
    portEXIT_CRITICAL(&s_mux);
}

void lulu_csi_recalibrate(void)
{
    s_recal_req = true;
}

const char *lulu_csi_state_str(lulu_csi_state_t st)
{
    switch (st) {
    case LULU_CSI_EMPTY:  return "empty";
    case LULU_CSI_STILL:  return "still";
    case LULU_CSI_MOVING: return "moving";
    case LULU_CSI_CALIBRATING:
    default:              return "calibrating";
    }
}

#include "lulu_ws.h"
#include "lulu_config.h"
#include "lulu_net.h"
#include "lulu_audio.h"
#include "sdkconfig.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_websocket_client.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

static const char *TAG = "lulu_ws";

static esp_websocket_client_handle_t s_client;
static lulu_ws_info_t s_info;
static lulu_ws_msg_cb_t s_msg_cb;
static lulu_ws_bin_cb_t s_bin_cb;
static lulu_ws_state_cb_t s_state_cb;
static void *s_ctx;
static SemaphoreHandle_t s_lock;
static TaskHandle_t s_task;
static bool s_call_active;
static int64_t s_last_rx_us;
static int64_t s_last_ping_sent_us;
static int64_t s_disconnected_since_us;
static int s_reconnect_attempt;

static void set_state(lulu_ws_state_t st)
{
    s_info.state = st;
    if (st == LULU_WS_READY) {
        s_info.ever_ready = true;
        s_reconnect_attempt = 0;
        s_disconnected_since_us = 0;
    } else if ((st == LULU_WS_RECONNECTING || st == LULU_WS_FAILED) && s_disconnected_since_us == 0) {
        s_disconnected_since_us = esp_timer_get_time();
    }
    s_info.reconnect_attempt = s_reconnect_attempt;
    s_info.disconnected_since_ms = s_disconnected_since_us / 1000;
    if (s_state_cb) s_state_cb(&s_info, s_ctx);
}

static void make_pair_code(char *out, size_t n)
{
    uint32_t r = esp_random() % 1000000u;
    snprintf(out, n, "%06lu", (unsigned long)r);
}

static void handle_text(const char *data, int len)
{
    char *buf = (char *)malloc((size_t)len + 1);
    if (!buf) return;
    memcpy(buf, data, (size_t)len);
    buf[len] = '\0';

    /* Static: lulu_msg_t is ~2.8 KB and handle_text() runs only on the single
     * websocket_task, whose callback chain is synchronous. Keeping it off the
     * stack avoids overflowing that task (default 4 KB). */
    static lulu_msg_t msg;
    if (lulu_json_parse(buf, &msg) != ESP_OK) {
        free(buf);
        return;
    }
    free(buf);
    s_last_rx_us = esp_timer_get_time();

    if (msg.type == LULU_MSG_HELLO_ACK) {
        snprintf(s_info.session_id, sizeof(s_info.session_id), "%s", msg.session_id);
        s_info.paired = msg.paired;
        if (msg.paired) {
            set_state(LULU_WS_READY);
        } else {
            set_state(LULU_WS_PAIRING);
            lulu_ws_request_pair();
        }
    } else if (msg.type == LULU_MSG_PAIR_ACK) {
        if (msg.pair_ok && msg.token[0]) {
            lulu_config_set_token(msg.token);
            s_info.paired = true;
            ESP_LOGI(TAG, "Pairing OK, token saved");
            lulu_ws_send_hello();
        } else {
            ESP_LOGW(TAG, "Pairing failed: %s", msg.pair_reason);
            make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
            set_state(LULU_WS_PAIRING);
        }
    } else if (msg.type == LULU_MSG_PING) {
        char *pong = lulu_json_pong(msg.ping_ts);
        if (pong) {
            lulu_ws_send_text(pong);
            free(pong);
        }
    }

    if (s_msg_cb) s_msg_cb(&msg, s_ctx);
}

/* Reassemble binary messages that the client delivers in pieces (payload > buffer or
 * fragmented frames), then hand each complete lulu audio frame to the callback. */
#define BIN_ASM_CAP 16384
static uint8_t *s_bin_asm;
static size_t s_bin_asm_len;
static bool s_bin_frag_active;

static void deliver_audio_frames(const uint8_t *buf, size_t len)
{
    size_t off = 0;
    while (off + 14 <= len) {
        uint16_t plen = (uint16_t)buf[off + 12] | ((uint16_t)buf[off + 13] << 8);
        size_t flen = 14 + (size_t)plen;
        if (off + flen > len) break;
        if (s_bin_cb) s_bin_cb(buf + off, flen, s_ctx);
        off += flen;
    }
    if (off != len) {
        ESP_LOGW(TAG, "binary message trailing bytes: %u of %u", (unsigned)(len - off), (unsigned)len);
    }
}

static void handle_binary_fragment(const esp_websocket_event_data_t *data)
{
    if (!s_bin_asm) {
        s_bin_asm = (uint8_t *)malloc(BIN_ASM_CAP);
        if (!s_bin_asm) return;
    }
    if (data->op_code == 0x2 && data->payload_offset == 0) {
        s_bin_asm_len = 0;
        s_bin_frag_active = true;
    }
    if (data->payload_offset == 0 && data->payload_len == data->data_len && data->fin) {
        s_bin_frag_active = false;
        deliver_audio_frames((const uint8_t *)data->data_ptr, (size_t)data->data_len);
        return;
    }
    if (s_bin_asm_len + (size_t)data->data_len <= BIN_ASM_CAP) {
        memcpy(s_bin_asm + s_bin_asm_len, data->data_ptr, (size_t)data->data_len);
        s_bin_asm_len += (size_t)data->data_len;
    } else {
        ESP_LOGW(TAG, "binary reassembly overflow, dropping");
        s_bin_asm_len = 0;
        s_bin_frag_active = false;
        return;
    }
    if (data->fin && data->payload_offset + data->data_len >= data->payload_len) {
        s_bin_frag_active = false;
        deliver_audio_frames(s_bin_asm, s_bin_asm_len);
        s_bin_asm_len = 0;
    }
}

static void ws_event(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data)
{
    (void)handler_args; (void)base;
    esp_websocket_event_data_t *data = (esp_websocket_event_data_t *)event_data;
    switch (event_id) {
    case WEBSOCKET_EVENT_CONNECTED:
        ESP_LOGI(TAG, "WebSocket connected");
        s_reconnect_attempt = 0;
        s_last_rx_us = esp_timer_get_time();
        s_last_ping_sent_us = 0;
        set_state(LULU_WS_CONNECTED);
        lulu_ws_send_hello();
        break;
    case WEBSOCKET_EVENT_DISCONNECTED:
        ESP_LOGW(TAG, "WebSocket disconnected");
        set_state(LULU_WS_RECONNECTING);
        break;
    case WEBSOCKET_EVENT_DATA:
        if (data->op_code == 0x1 && data->data_ptr && data->data_len > 0) {
            /* text */
            handle_text(data->data_ptr, data->data_len);
        } else if ((data->op_code == 0x2 || (data->op_code == 0x0 && s_bin_frag_active)) &&
                   data->data_ptr && data->data_len > 0) {
            s_last_rx_us = esp_timer_get_time();
            handle_binary_fragment(data);
        }
        break;
    case WEBSOCKET_EVENT_ERROR:
        ESP_LOGE(TAG, "WebSocket error");
        set_state(LULU_WS_FAILED);
        break;
    default:
        break;
    }
}

static void connect_now(void)
{
    lulu_net_info_t net;
    lulu_net_get(&net);
    if (!net.gateway_found || net.gateway_host[0] == '\0') {
        ESP_LOGW(TAG, "No gateway host yet");
        return;
    }

    snprintf(s_info.gateway_url, sizeof(s_info.gateway_url),
             "ws://%s:%u/ws", net.gateway_host, (unsigned)(net.gateway_port ? net.gateway_port : 8765));

    if (s_client) {
        esp_websocket_client_stop(s_client);
        esp_websocket_client_destroy(s_client);
        s_client = NULL;
    }

    esp_websocket_client_config_t cfg = {
        .uri = s_info.gateway_url,
        .reconnect_timeout_ms = 5000,
        .network_timeout_ms = 5000,
        .buffer_size = 4096,
        /* Default is 4 KB; the receive path parses messages and runs UI
         * callbacks (camera/dnd sync sends) on this task. */
        .task_stack = 10240,
    };
    s_client = esp_websocket_client_init(&cfg);
    if (!s_client) {
        set_state(LULU_WS_FAILED);
        return;
    }
    esp_websocket_register_events(s_client, WEBSOCKET_EVENT_ANY, ws_event, NULL);
    set_state(LULU_WS_CONNECTING);
    ESP_LOGI(TAG, "Connecting to %s", s_info.gateway_url);
    esp_websocket_client_start(s_client);
}

static void ws_supervisor_task(void *arg)
{
    (void)arg;
    while (1) {
        if (!lulu_net_has_ip()) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }

        if (!s_client || !esp_websocket_client_is_connected(s_client)) {
            lulu_net_info_t net;
            lulu_net_get(&net);
            if (!net.gateway_found || s_reconnect_attempt >= 1) {
                lulu_net_discover_gateway(2000);
            }
            uint32_t delay = 1000u << (s_reconnect_attempt > 2 ? 2 : s_reconnect_attempt);
            if (delay > 6000u) delay = 6000u;
            if (s_reconnect_attempt > 0) {
                ESP_LOGI(TAG, "Reconnect backoff %lu ms (attempt %d)", (unsigned long)delay, s_reconnect_attempt);
                vTaskDelay(pdMS_TO_TICKS(delay));
            }
            s_reconnect_attempt++;
            s_info.reconnect_attempt = s_reconnect_attempt;
            connect_now();
            for (int i = 0; i < 16; i++) {
                if (s_client && esp_websocket_client_is_connected(s_client)) break;
                vTaskDelay(pdMS_TO_TICKS(250));
            }
            continue;
        }

        /* Fast dead-connection detection (~8-9 s) using ping/pong replies */
        int64_t now = esp_timer_get_time();
        if (s_last_rx_us > 0 && (now - s_last_rx_us) >= 4000000LL &&
            (s_last_ping_sent_us == 0 || (now - s_last_ping_sent_us) >= 3000000LL)) {
            char *ping = lulu_json_ping(now / 1000);
            if (ping) {
                lulu_ws_send_text(ping);
                free(ping);
                s_last_ping_sent_us = now;
            }
        }

        if (s_last_rx_us > 0 && (now - s_last_rx_us) > 9000000LL) {
            ESP_LOGW(TAG, "No WS traffic/pong for 9s, reconnecting");
            if (s_client) {
                esp_websocket_client_stop(s_client);
            }
            set_state(LULU_WS_RECONNECTING);
            continue;
        }

        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}

esp_err_t lulu_ws_start(lulu_ws_msg_cb_t msg_cb, lulu_ws_bin_cb_t bin_cb,
                         lulu_ws_state_cb_t state_cb, void *ctx)
{
    s_msg_cb = msg_cb;
    s_bin_cb = bin_cb;
    s_state_cb = state_cb;
    s_ctx = ctx;
    s_lock = xSemaphoreCreateMutex();
    memset(&s_info, 0, sizeof(s_info));
    make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
    set_state(LULU_WS_IDLE);
    xTaskCreate(ws_supervisor_task, "lulu_ws", 6144, NULL, 5, &s_task);
    return ESP_OK;
}

void lulu_ws_get(lulu_ws_info_t *out)
{
    s_info.reconnect_attempt = s_reconnect_attempt;
    s_info.disconnected_since_ms = s_disconnected_since_us / 1000;
    if (out) *out = s_info;
}

bool lulu_ws_is_ready(void)
{
    return s_info.state == LULU_WS_READY && s_client && esp_websocket_client_is_connected(s_client);
}

esp_err_t lulu_ws_send_text(const char *json)
{
    if (!json || !s_client || !esp_websocket_client_is_connected(s_client)) {
        return ESP_ERR_INVALID_STATE;
    }
    int n = esp_websocket_client_send_text(s_client, json, strlen(json), pdMS_TO_TICKS(1000));
    return n >= 0 ? ESP_OK : ESP_FAIL;
}

esp_err_t lulu_ws_send_bin(const uint8_t *data, size_t len)
{
    if (!data || !s_client || !esp_websocket_client_is_connected(s_client)) {
        return ESP_ERR_INVALID_STATE;
    }
    int n = esp_websocket_client_send_bin(s_client, (const char *)data, len, pdMS_TO_TICKS(1000));
    return n >= 0 ? ESP_OK : ESP_FAIL;
}

esp_err_t lulu_ws_send_hello(void)
{
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    bool speaker = lulu_audio_get_speaker_enabled();
    const char *fw = "0.3.0";
#ifdef CONFIG_LULU_FIRMWARE_VERSION
    fw = CONFIG_LULU_FIRMWARE_VERSION;
#endif
    char *json = lulu_json_hello(fw, cfg.device_id, cfg.has_token ? cfg.pairing_token : NULL,
                                  speaker, true);
    if (!json) return ESP_ERR_NO_MEM;
    esp_err_t err = lulu_ws_send_text(json);
    free(json);
    return err;
}

esp_err_t lulu_ws_request_pair(void)
{
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    if (s_info.pair_code[0] == '\0') {
        make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
    }
    set_state(LULU_WS_PAIRING);
    char *json = lulu_json_pair_request(s_info.pair_code, cfg.device_id);
    if (!json) return ESP_ERR_NO_MEM;
    esp_err_t err = lulu_ws_send_text(json);
    free(json);
    if (s_state_cb) s_state_cb(&s_info, s_ctx);
    return err;
}

void lulu_ws_set_call_active(bool active)
{
    s_call_active = active;
}

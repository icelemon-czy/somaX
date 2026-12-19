#include "somax_ws.h"
#include "somax_config.h"
#include "somax_net.h"
#include "somax_audio.h"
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

static const char *TAG = "somax_ws";

static esp_websocket_client_handle_t s_client;
static somax_ws_info_t s_info;
static somax_ws_msg_cb_t s_msg_cb;
static somax_ws_bin_cb_t s_bin_cb;
static somax_ws_state_cb_t s_state_cb;
static void *s_ctx;
static SemaphoreHandle_t s_lock;
static TaskHandle_t s_task;
static bool s_call_active;
static int64_t s_last_rx_us;
static int s_reconnect_attempt;

static void set_state(somax_ws_state_t st)
{
    s_info.state = st;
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

    somax_msg_t msg;
    if (somax_json_parse(buf, &msg) != ESP_OK) {
        free(buf);
        return;
    }
    free(buf);
    s_last_rx_us = esp_timer_get_time();

    if (msg.type == SOMAX_MSG_HELLO_ACK) {
        snprintf(s_info.session_id, sizeof(s_info.session_id), "%s", msg.session_id);
        s_info.paired = msg.paired;
        if (msg.paired) {
            set_state(SOMAX_WS_READY);
        } else {
            set_state(SOMAX_WS_PAIRING);
            somax_ws_request_pair();
        }
    } else if (msg.type == SOMAX_MSG_PAIR_ACK) {
        if (msg.pair_ok && msg.token[0]) {
            somax_config_set_token(msg.token);
            s_info.paired = true;
            ESP_LOGI(TAG, "Pairing OK, token saved");
            somax_ws_send_hello();
        } else {
            ESP_LOGW(TAG, "Pairing failed: %s", msg.pair_reason);
            make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
            set_state(SOMAX_WS_PAIRING);
        }
    } else if (msg.type == SOMAX_MSG_PING) {
        char *pong = somax_json_pong(msg.ping_ts);
        if (pong) {
            somax_ws_send_text(pong);
            free(pong);
        }
    }

    if (s_msg_cb) s_msg_cb(&msg, s_ctx);
}

static void ws_event(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data)
{
    (void)handler_args; (void)base;
    esp_websocket_event_data_t *data = (esp_websocket_event_data_t *)event_data;
    switch (event_id) {
    case WEBSOCKET_EVENT_CONNECTED:
        ESP_LOGI(TAG, "WebSocket connected");
        s_reconnect_attempt = 0;
        set_state(SOMAX_WS_CONNECTED);
        somax_ws_send_hello();
        break;
    case WEBSOCKET_EVENT_DISCONNECTED:
        ESP_LOGW(TAG, "WebSocket disconnected");
        set_state(SOMAX_WS_RECONNECTING);
        break;
    case WEBSOCKET_EVENT_DATA:
        if (data->op_code == 0x1 && data->data_ptr && data->data_len > 0) {
            /* text */
            handle_text(data->data_ptr, data->data_len);
        } else if (data->op_code == 0x2 && data->data_ptr && data->data_len > 0) {
            s_last_rx_us = esp_timer_get_time();
            if (s_bin_cb) s_bin_cb((const uint8_t *)data->data_ptr, (size_t)data->data_len, s_ctx);
        }
        break;
    case WEBSOCKET_EVENT_ERROR:
        ESP_LOGE(TAG, "WebSocket error");
        set_state(SOMAX_WS_FAILED);
        break;
    default:
        break;
    }
}

static void connect_now(void)
{
    somax_net_info_t net;
    somax_net_get(&net);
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
        .reconnect_timeout_ms = 10000,
        .network_timeout_ms = 10000,
        .buffer_size = 4096,
    };
    s_client = esp_websocket_client_init(&cfg);
    if (!s_client) {
        set_state(SOMAX_WS_FAILED);
        return;
    }
    esp_websocket_register_events(s_client, WEBSOCKET_EVENT_ANY, ws_event, NULL);
    set_state(SOMAX_WS_CONNECTING);
    ESP_LOGI(TAG, "Connecting to %s", s_info.gateway_url);
    esp_websocket_client_start(s_client);
}

static void ws_supervisor_task(void *arg)
{
    (void)arg;
    while (1) {
        if (!somax_net_has_ip()) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            continue;
        }

        if (!s_client || !esp_websocket_client_is_connected(s_client)) {
            somax_net_info_t net;
            somax_net_get(&net);
            if (!net.gateway_found || s_reconnect_attempt > 1) {
                somax_net_discover_gateway(3000);
            }
            uint32_t delay = 1000u << (s_reconnect_attempt > 3 ? 3 : s_reconnect_attempt);
            if (delay > 10000u) delay = 10000u;
            if (s_reconnect_attempt > 0) {
                ESP_LOGI(TAG, "Reconnect backoff %lu ms", (unsigned long)delay);
                vTaskDelay(pdMS_TO_TICKS(delay));
            }
            s_reconnect_attempt++;
            connect_now();
            for (int i = 0; i < 20; i++) {
                if (s_client && esp_websocket_client_is_connected(s_client)) break;
                vTaskDelay(pdMS_TO_TICKS(250));
            }
            continue;
        }

        /* Heartbeat every 15 s */
        int64_t now = esp_timer_get_time();
        char *ping = somax_json_ping(now / 1000);
        if (ping) {
            somax_ws_send_text(ping);
            free(ping);
        }

        /* Force reconnect if silent > 30 s while expecting traffic */
        if (s_last_rx_us > 0 && (now - s_last_rx_us) > 30000000LL) {
            ESP_LOGW(TAG, "No WS traffic for 30s, reconnecting");
            if (s_client) {
                esp_websocket_client_stop(s_client);
            }
            set_state(SOMAX_WS_RECONNECTING);
        }

        vTaskDelay(pdMS_TO_TICKS(15000));
    }
}

esp_err_t somax_ws_start(somax_ws_msg_cb_t msg_cb, somax_ws_bin_cb_t bin_cb,
                         somax_ws_state_cb_t state_cb, void *ctx)
{
    s_msg_cb = msg_cb;
    s_bin_cb = bin_cb;
    s_state_cb = state_cb;
    s_ctx = ctx;
    s_lock = xSemaphoreCreateMutex();
    memset(&s_info, 0, sizeof(s_info));
    make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
    set_state(SOMAX_WS_IDLE);
    xTaskCreate(ws_supervisor_task, "somax_ws", 6144, NULL, 5, &s_task);
    return ESP_OK;
}

void somax_ws_get(somax_ws_info_t *out)
{
    if (out) *out = s_info;
}

bool somax_ws_is_ready(void)
{
    return s_info.state == SOMAX_WS_READY && s_client && esp_websocket_client_is_connected(s_client);
}

esp_err_t somax_ws_send_text(const char *json)
{
    if (!json || !s_client || !esp_websocket_client_is_connected(s_client)) {
        return ESP_ERR_INVALID_STATE;
    }
    int n = esp_websocket_client_send_text(s_client, json, strlen(json), pdMS_TO_TICKS(1000));
    return n >= 0 ? ESP_OK : ESP_FAIL;
}

esp_err_t somax_ws_send_bin(const uint8_t *data, size_t len)
{
    if (!data || !s_client || !esp_websocket_client_is_connected(s_client)) {
        return ESP_ERR_INVALID_STATE;
    }
    int n = esp_websocket_client_send_bin(s_client, (const char *)data, len, pdMS_TO_TICKS(1000));
    return n >= 0 ? ESP_OK : ESP_FAIL;
}

esp_err_t somax_ws_send_hello(void)
{
    somax_config_t cfg;
    somax_config_get(&cfg);
    bool speaker = somax_audio_get_speaker_enabled();
    const char *fw = "0.3.0";
#ifdef CONFIG_SOMAX_FIRMWARE_VERSION
    fw = CONFIG_SOMAX_FIRMWARE_VERSION;
#endif
    char *json = somax_json_hello(fw, cfg.device_id, cfg.has_token ? cfg.pairing_token : NULL,
                                  speaker, true);
    if (!json) return ESP_ERR_NO_MEM;
    esp_err_t err = somax_ws_send_text(json);
    free(json);
    return err;
}

esp_err_t somax_ws_request_pair(void)
{
    somax_config_t cfg;
    somax_config_get(&cfg);
    if (s_info.pair_code[0] == '\0') {
        make_pair_code(s_info.pair_code, sizeof(s_info.pair_code));
    }
    set_state(SOMAX_WS_PAIRING);
    char *json = somax_json_pair_request(s_info.pair_code, cfg.device_id);
    if (!json) return ESP_ERR_NO_MEM;
    esp_err_t err = somax_ws_send_text(json);
    free(json);
    if (s_state_cb) s_state_cb(&s_info, s_ctx);
    return err;
}

void somax_ws_set_call_active(bool active)
{
    s_call_active = active;
}

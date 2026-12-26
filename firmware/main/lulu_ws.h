#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "lulu_proto.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LULU_WS_IDLE = 0,
    LULU_WS_CONNECTING,
    LULU_WS_CONNECTED,
    LULU_WS_PAIRING,
    LULU_WS_READY,
    LULU_WS_RECONNECTING,
    LULU_WS_FAILED,
} lulu_ws_state_t;

typedef struct {
    lulu_ws_state_t state;
    char session_id[64];
    char pair_code[8];
    bool paired;
    char gateway_url[128];
    int reconnect_attempt; /* consecutive failed connect attempts since last success */
    bool ever_ready;       /* gateway reached READY at least once since boot */
    int64_t disconnected_since_ms; /* uptime ms when disconnect began; 0 while ready */
} lulu_ws_info_t;

typedef void (*lulu_ws_msg_cb_t)(const lulu_msg_t *msg, void *ctx);
typedef void (*lulu_ws_bin_cb_t)(const uint8_t *data, size_t len, void *ctx);
typedef void (*lulu_ws_state_cb_t)(const lulu_ws_info_t *info, void *ctx);

esp_err_t lulu_ws_start(lulu_ws_msg_cb_t msg_cb, lulu_ws_bin_cb_t bin_cb,
                         lulu_ws_state_cb_t state_cb, void *ctx);
void lulu_ws_get(lulu_ws_info_t *out);
bool lulu_ws_is_ready(void);
esp_err_t lulu_ws_send_text(const char *json);
esp_err_t lulu_ws_send_bin(const uint8_t *data, size_t len);
esp_err_t lulu_ws_send_hello(void);
esp_err_t lulu_ws_request_pair(void);
void lulu_ws_set_call_active(bool active);

#ifdef __cplusplus
}
#endif

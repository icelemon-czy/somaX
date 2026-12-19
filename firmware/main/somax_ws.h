#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "somax_proto.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SOMAX_WS_IDLE = 0,
    SOMAX_WS_CONNECTING,
    SOMAX_WS_CONNECTED,
    SOMAX_WS_PAIRING,
    SOMAX_WS_READY,
    SOMAX_WS_RECONNECTING,
    SOMAX_WS_FAILED,
} somax_ws_state_t;

typedef struct {
    somax_ws_state_t state;
    char session_id[64];
    char pair_code[8];
    bool paired;
    char gateway_url[128];
} somax_ws_info_t;

typedef void (*somax_ws_msg_cb_t)(const somax_msg_t *msg, void *ctx);
typedef void (*somax_ws_bin_cb_t)(const uint8_t *data, size_t len, void *ctx);
typedef void (*somax_ws_state_cb_t)(const somax_ws_info_t *info, void *ctx);

esp_err_t somax_ws_start(somax_ws_msg_cb_t msg_cb, somax_ws_bin_cb_t bin_cb,
                         somax_ws_state_cb_t state_cb, void *ctx);
void somax_ws_get(somax_ws_info_t *out);
bool somax_ws_is_ready(void);
esp_err_t somax_ws_send_text(const char *json);
esp_err_t somax_ws_send_bin(const uint8_t *data, size_t len);
esp_err_t somax_ws_send_hello(void);
esp_err_t somax_ws_request_pair(void);
void somax_ws_set_call_active(bool active);

#ifdef __cplusplus
}
#endif

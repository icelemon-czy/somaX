#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LULU_NET_IDLE = 0,
    LULU_NET_CONNECTING,
    LULU_NET_GOT_IP,
    LULU_NET_DISCONNECTED,
    LULU_NET_FAILED,
} lulu_net_state_t;

typedef struct {
    lulu_net_state_t state;
    char ip[16];
    char ssid[33];
    int rssi;
    char gateway_host[64];
    uint16_t gateway_port;
    char gateway_proto[32];
    bool gateway_found;
} lulu_net_info_t;

typedef void (*lulu_net_cb_t)(const lulu_net_info_t *info, void *ctx);

esp_err_t lulu_net_start(lulu_net_cb_t cb, void *ctx);
void lulu_net_get(lulu_net_info_t *out);
esp_err_t lulu_net_discover_gateway(uint32_t timeout_ms);
bool lulu_net_has_ip(void);

#ifdef __cplusplus
}
#endif

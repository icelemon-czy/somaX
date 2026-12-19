#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SOMAX_NET_IDLE = 0,
    SOMAX_NET_CONNECTING,
    SOMAX_NET_GOT_IP,
    SOMAX_NET_DISCONNECTED,
    SOMAX_NET_FAILED,
} somax_net_state_t;

typedef struct {
    somax_net_state_t state;
    char ip[16];
    char ssid[33];
    int rssi;
    char gateway_host[64];
    uint16_t gateway_port;
    char gateway_proto[32];
    bool gateway_found;
} somax_net_info_t;

typedef void (*somax_net_cb_t)(const somax_net_info_t *info, void *ctx);

esp_err_t somax_net_start(somax_net_cb_t cb, void *ctx);
void somax_net_get(somax_net_info_t *out);
esp_err_t somax_net_discover_gateway(uint32_t timeout_ms);
bool somax_net_has_ip(void);

#ifdef __cplusplus
}
#endif

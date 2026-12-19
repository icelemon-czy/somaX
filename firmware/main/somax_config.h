#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SOMAX_WIFI_SSID_MAX       32
#define SOMAX_WIFI_PASS_MAX       64
#define SOMAX_GATEWAY_HOST_MAX    64
#define SOMAX_TOKEN_MAX           96
#define SOMAX_DEVICE_ID_MAX       48

typedef struct {
    char wifi_ssid[SOMAX_WIFI_SSID_MAX];
    char wifi_password[SOMAX_WIFI_PASS_MAX];
    char gateway_host[SOMAX_GATEWAY_HOST_MAX];
    uint16_t gateway_port;
    char pairing_token[SOMAX_TOKEN_MAX];
    char device_id[SOMAX_DEVICE_ID_MAX];
    uint8_t volume; /* 0..100 */
    bool speaker_enabled;
    bool has_wifi;
    bool has_gateway;
    bool has_token;
} somax_config_t;

esp_err_t somax_config_init(void);
void somax_config_get(somax_config_t *out);
esp_err_t somax_config_set_wifi(const char *ssid, const char *password);
esp_err_t somax_config_set_gateway(const char *host, uint16_t port);
esp_err_t somax_config_set_token(const char *token);
esp_err_t somax_config_set_volume(uint8_t volume);
esp_err_t somax_config_set_speaker_enabled(bool enabled);
esp_err_t somax_config_clear_token(void);

/** D6 SoftAP provisioning stub — reserved for future phone web config. */
esp_err_t somax_provisioning_start_softap(void);

#ifdef __cplusplus
}
#endif

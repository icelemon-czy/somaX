#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define LULU_WIFI_SSID_MAX       32
#define LULU_WIFI_PASS_MAX       64
#define LULU_GATEWAY_HOST_MAX    64
#define LULU_TOKEN_MAX           96
#define LULU_DEVICE_ID_MAX       48

typedef struct {
    char wifi_ssid[LULU_WIFI_SSID_MAX];
    char wifi_password[LULU_WIFI_PASS_MAX];
    char gateway_host[LULU_GATEWAY_HOST_MAX];
    uint16_t gateway_port;
    char pairing_token[LULU_TOKEN_MAX];
    char device_id[LULU_DEVICE_ID_MAX];
    uint8_t volume; /* 0..100 */
    bool speaker_enabled;
    uint8_t announce_mode; /* 0=off, 1=results, 2=auto (default) */
    bool quiet_hours_enabled; /* 23:00-07:00 quiet hours (default true) */
    bool dnd;
    bool has_wifi;
    bool has_gateway;
    bool has_token;
} lulu_config_t;

esp_err_t lulu_config_init(void);
void lulu_config_get(lulu_config_t *out);
esp_err_t lulu_config_set_wifi(const char *ssid, const char *password);
esp_err_t lulu_config_set_gateway(const char *host, uint16_t port);
esp_err_t lulu_config_set_token(const char *token);
esp_err_t lulu_config_set_volume(uint8_t volume);
esp_err_t lulu_config_set_speaker_enabled(bool enabled);
esp_err_t lulu_config_set_announce_mode(uint8_t mode);
esp_err_t lulu_config_set_quiet_hours_enabled(bool enabled);
esp_err_t lulu_config_set_dnd(bool enabled);
const char *lulu_announce_mode_str(uint8_t mode);
esp_err_t lulu_config_clear_token(void);

/** D6 SoftAP provisioning stub — reserved for future phone web config. */
esp_err_t lulu_provisioning_start_softap(void);

#ifdef __cplusplus
}
#endif

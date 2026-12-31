#include "lulu_config.h"

#include <stdio.h>
#include <string.h>
#include "esp_log.h"
#include "esp_mac.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

#if __has_include("wifi_local.h")
#include "wifi_local.h"
#define LULU_HAVE_WIFI_LOCAL 1
#else
#define LULU_HAVE_WIFI_LOCAL 0
#endif

static const char *TAG = "lulu_config";
static const char *NVS_NS = "somax";

static lulu_config_t s_cfg;
static bool s_ready;

static void make_device_id(char *out, size_t out_len)
{
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(out, out_len, "korvo1-%02x%02x%02x", mac[3], mac[4], mac[5]);
}

static void apply_fallbacks(void)
{
#if LULU_HAVE_WIFI_LOCAL
#if !defined(LULU_WIFI_LOCAL_SSID) && defined(SOMAX_WIFI_LOCAL_SSID)
#define LULU_WIFI_LOCAL_SSID SOMAX_WIFI_LOCAL_SSID
#define LULU_WIFI_LOCAL_PASSWORD SOMAX_WIFI_LOCAL_PASSWORD
#endif
    if (!s_cfg.has_wifi && LULU_WIFI_LOCAL_SSID[0] != '\0') {
        snprintf(s_cfg.wifi_ssid, sizeof(s_cfg.wifi_ssid), "%s", LULU_WIFI_LOCAL_SSID);
        snprintf(s_cfg.wifi_password, sizeof(s_cfg.wifi_password), "%s", LULU_WIFI_LOCAL_PASSWORD);
        s_cfg.has_wifi = true;
        ESP_LOGI(TAG, "Wi-Fi fallback from wifi_local.h (ssid=%s)", s_cfg.wifi_ssid);
    }
#endif
#ifdef CONFIG_LULU_WIFI_SSID
    if (!s_cfg.has_wifi && CONFIG_LULU_WIFI_SSID[0] != '\0') {
        snprintf(s_cfg.wifi_ssid, sizeof(s_cfg.wifi_ssid), "%s", CONFIG_LULU_WIFI_SSID);
        snprintf(s_cfg.wifi_password, sizeof(s_cfg.wifi_password), "%s", CONFIG_LULU_WIFI_PASSWORD);
        s_cfg.has_wifi = true;
        ESP_LOGI(TAG, "Wi-Fi fallback from menuconfig (ssid=%s)", s_cfg.wifi_ssid);
    }
#endif
#ifdef CONFIG_LULU_GATEWAY_HOST
    if (!s_cfg.has_gateway && CONFIG_LULU_GATEWAY_HOST[0] != '\0') {
        snprintf(s_cfg.gateway_host, sizeof(s_cfg.gateway_host), "%s", CONFIG_LULU_GATEWAY_HOST);
        s_cfg.gateway_port = (uint16_t)CONFIG_LULU_GATEWAY_PORT;
        s_cfg.has_gateway = true;
    }
#endif
    if (s_cfg.gateway_port == 0) {
        s_cfg.gateway_port = 8765;
    }
    if (s_cfg.device_id[0] == '\0') {
        make_device_id(s_cfg.device_id, sizeof(s_cfg.device_id));
    }
}

esp_err_t lulu_config_init(void)
{
    memset(&s_cfg, 0, sizeof(s_cfg));
    s_cfg.volume = 60;
    s_cfg.speaker_enabled = true;
    s_cfg.announce_mode = 2;
    s_cfg.quiet_hours_enabled = true;
    s_cfg.gateway_port = 8765;

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    if (err != ESP_OK) {
        return err;
    }

    nvs_handle_t h;
    err = nvs_open(NVS_NS, NVS_READONLY, &h);
    if (err == ESP_OK) {
        size_t len = sizeof(s_cfg.wifi_ssid);
        if (nvs_get_str(h, "wifi_ssid", s_cfg.wifi_ssid, &len) == ESP_OK && s_cfg.wifi_ssid[0]) {
            len = sizeof(s_cfg.wifi_password);
            nvs_get_str(h, "wifi_pass", s_cfg.wifi_password, &len);
            s_cfg.has_wifi = true;
        }
        len = sizeof(s_cfg.gateway_host);
        if (nvs_get_str(h, "gw_host", s_cfg.gateway_host, &len) == ESP_OK && s_cfg.gateway_host[0]) {
            uint16_t port = 8765;
            nvs_get_u16(h, "gw_port", &port);
            s_cfg.gateway_port = port ? port : 8765;
            s_cfg.has_gateway = true;
        }
        len = sizeof(s_cfg.pairing_token);
        if (nvs_get_str(h, "token", s_cfg.pairing_token, &len) == ESP_OK && s_cfg.pairing_token[0]) {
            s_cfg.has_token = true;
        }
        len = sizeof(s_cfg.device_id);
        nvs_get_str(h, "device_id", s_cfg.device_id, &len);
        uint8_t vol = 60;
        if (nvs_get_u8(h, "volume", &vol) == ESP_OK) {
            s_cfg.volume = vol;
        }
        uint8_t spk_en = 1; /* default ON: speaker is connected; user can mute in Settings */
        if (nvs_get_u8(h, "spk_en", &spk_en) == ESP_OK) {
            s_cfg.speaker_enabled = (spk_en != 0);
        }
        uint8_t ann = 2;
        if (nvs_get_u8(h, "ann_mode", &ann) == ESP_OK && ann <= 2) {
            s_cfg.announce_mode = ann;
        }
        uint8_t quiet_en = 1;
        if (nvs_get_u8(h, "quiet_en", &quiet_en) == ESP_OK) {
            s_cfg.quiet_hours_enabled = (quiet_en != 0);
        }
        uint8_t dnd = 0;
        if (nvs_get_u8(h, "dnd", &dnd) == ESP_OK) {
            s_cfg.dnd = (dnd != 0);
        }
        nvs_close(h);
    }

    apply_fallbacks();
    s_ready = true;
    ESP_LOGI(TAG, "config ready: wifi=%d gw=%s:%u token=%d device=%s vol=%u",
             s_cfg.has_wifi, s_cfg.has_gateway ? s_cfg.gateway_host : "(mdns)",
             (unsigned)s_cfg.gateway_port, s_cfg.has_token, s_cfg.device_id, s_cfg.volume);
    return ESP_OK;
}

void lulu_config_get(lulu_config_t *out)
{
    if (out) {
        *out = s_cfg;
    }
}

static esp_err_t open_rw(nvs_handle_t *h)
{
    return nvs_open(NVS_NS, NVS_READWRITE, h);
}

esp_err_t lulu_config_set_wifi(const char *ssid, const char *password)
{
    if (!ssid || !ssid[0]) return ESP_ERR_INVALID_ARG;
    snprintf(s_cfg.wifi_ssid, sizeof(s_cfg.wifi_ssid), "%s", ssid);
    snprintf(s_cfg.wifi_password, sizeof(s_cfg.wifi_password), "%s", password ? password : "");
    s_cfg.has_wifi = true;

    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_str(h, "wifi_ssid", s_cfg.wifi_ssid);
    nvs_set_str(h, "wifi_pass", s_cfg.wifi_password);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_gateway(const char *host, uint16_t port)
{
    if (!host || !host[0]) return ESP_ERR_INVALID_ARG;
    snprintf(s_cfg.gateway_host, sizeof(s_cfg.gateway_host), "%s", host);
    s_cfg.gateway_port = port ? port : 8765;
    s_cfg.has_gateway = true;

    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_str(h, "gw_host", s_cfg.gateway_host);
    nvs_set_u16(h, "gw_port", s_cfg.gateway_port);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_token(const char *token)
{
    if (!token) return ESP_ERR_INVALID_ARG;
    snprintf(s_cfg.pairing_token, sizeof(s_cfg.pairing_token), "%s", token);
    s_cfg.has_token = token[0] != '\0';

    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    if (s_cfg.has_token) {
        nvs_set_str(h, "token", s_cfg.pairing_token);
    } else {
        nvs_erase_key(h, "token");
    }
    nvs_set_str(h, "device_id", s_cfg.device_id);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_volume(uint8_t volume)
{
    if (volume > 100) volume = 100;
    s_cfg.volume = volume;
    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_u8(h, "volume", s_cfg.volume);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_speaker_enabled(bool enabled)
{
    s_cfg.speaker_enabled = enabled;
    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_u8(h, "spk_en", enabled ? 1 : 0);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

const char *lulu_announce_mode_str(uint8_t mode)
{
    return mode == 0 ? "off" : (mode == 1 ? "results" : "auto");
}

esp_err_t lulu_config_set_announce_mode(uint8_t mode)
{
    if (mode > 2) mode = 2;
    s_cfg.announce_mode = mode;
    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_u8(h, "ann_mode", mode);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_quiet_hours_enabled(bool enabled)
{
    s_cfg.quiet_hours_enabled = enabled;
    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_u8(h, "quiet_en", enabled ? 1 : 0);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_set_dnd(bool enabled)
{
    s_cfg.dnd = enabled;
    nvs_handle_t h;
    esp_err_t err = open_rw(&h);
    if (err != ESP_OK) return err;
    nvs_set_u8(h, "dnd", enabled ? 1 : 0);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t lulu_config_clear_token(void)
{
    return lulu_config_set_token("");
}

esp_err_t lulu_provisioning_start_softap(void)
{
    ESP_LOGW(TAG, "SoftAP provisioning not implemented yet (D6 reserved stub)");
    return ESP_ERR_NOT_SUPPORTED;
}

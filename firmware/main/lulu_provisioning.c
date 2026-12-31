/*
 * SoftAP phone web provisioning (D6).
 * Opens an open setup AP "Soma-Setup-XXXX" with a tiny HTTP form at 192.168.4.1.
 * Saves Wi-Fi + optional gateway to NVS, then reboots into STA mode.
 * Never logs the Wi-Fi password.
 */
#include "lulu_config.h"
#include "lulu_provisioning.h"

#include <string.h>
#include <stdio.h>

#include "esp_check.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "lulu_prov";

static bool s_active;
static bool s_ever_got_ip;
static bool s_boot_gate_fired;
static int64_t s_boot_us;
static char s_ap_ssid[32];
static httpd_handle_t s_httpd;
static esp_netif_t *s_ap_netif;

static const char *PAGE_HTML =
    "<!DOCTYPE html><html><head><meta charset=utf-8>"
    "<meta name=viewport content=\"width=device-width,initial-scale=1\">"
    "<title>Soma Wi-Fi</title>"
    "<style>"
    "body{font-family:-apple-system,sans-serif;background:#FBF6EC;color:#3D2B1F;"
    "margin:0;padding:24px}h1{font-size:22px;margin:0 0 8px}"
    "p{color:#6E5744;line-height:1.45}label{display:block;margin:14px 0 6px;font-weight:600}"
    "input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #E4D5C5;"
    "border-radius:12px;font-size:16px;background:#fff}"
    "button{margin-top:20px;width:100%;padding:14px;border:0;border-radius:14px;"
    "background:#C45C26;color:#fff;font-size:17px;font-weight:700}"
    ".hint{font-size:13px;color:#8A7360}"
    "</style></head><body>"
    "<h1>Soma 配网</h1>"
    "<p>填写家里的 Wi-Fi。可选填 Mac 上网关地址；留空则开机后自动发现。</p>"
    "<form method=POST action=/save>"
    "<label>Wi-Fi 名称</label><input name=ssid required maxlength=31 placeholder=SSID autocomplete=off>"
    "<label>Wi-Fi 密码</label><input name=pass type=password maxlength=63 placeholder=可留空 autocomplete=off>"
    "<label>网关地址（可选）</label><input name=gw maxlength=63 placeholder=例如 192.168.1.2>"
    "<label>网关端口（可选）</label><input name=port type=number min=1 max=65535 placeholder=8765>"
    "<button type=submit>保存并重启</button>"
    "</form>"
    "<p class=hint>保存后设备会重启，并连上你填的网络。</p>"
    "</body></html>";

static const char *SAVED_HTML =
    "<!DOCTYPE html><html><head><meta charset=utf-8>"
    "<meta name=viewport content=\"width=device-width,initial-scale=1\">"
    "<title>Soma</title></head><body style=\"font-family:sans-serif;background:#FBF6EC;"
    "color:#3D2B1F;padding:24px\">"
    "<h1>已保存</h1><p>Soma 正在重启并连接 Wi-Fi…</p></body></html>";

static esp_err_t url_decode_inplace(char *s)
{
    char *src = s, *dst = s;
    while (*src) {
        if (*src == '+') {
            *dst++ = ' ';
            src++;
        } else if (*src == '%' && src[1] && src[2]) {
            unsigned v = 0;
            if (sscanf(src + 1, "%2x", &v) != 1) return ESP_ERR_INVALID_ARG;
            *dst++ = (char)v;
            src += 3;
        } else {
            *dst++ = *src++;
        }
    }
    *dst = 0;
    return ESP_OK;
}

static bool form_get(const char *body, const char *key, char *out, size_t out_len)
{
    if (!body || !key || !out || out_len == 0) return false;
    out[0] = 0;
    size_t klen = strlen(key);
    const char *p = body;
    while (p && *p) {
        if ((p == body || p[-1] == '&') && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            p += klen + 1;
            size_t i = 0;
            while (*p && *p != '&' && i + 1 < out_len) out[i++] = *p++;
            out[i] = 0;
            return url_decode_inplace(out) == ESP_OK;
        }
        p = strchr(p, '&');
        if (p) p++;
    }
    return false;
}

static esp_err_t root_get(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    return httpd_resp_send(req, PAGE_HTML, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t save_post(httpd_req_t *req)
{
    int total = req->content_len;
    if (total <= 0 || total > 512) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "bad form");
        return ESP_FAIL;
    }
    char body[513];
    int received = 0;
    while (received < total) {
        int r = httpd_req_recv(req, body + received, total - received);
        if (r <= 0) {
            httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "recv");
            return ESP_FAIL;
        }
        received += r;
    }
    body[received] = 0;

    char ssid[LULU_WIFI_SSID_MAX];
    char pass[LULU_WIFI_PASS_MAX];
    char gw[LULU_GATEWAY_HOST_MAX];
    char port_s[16];
    ssid[0] = pass[0] = gw[0] = port_s[0] = 0;
    form_get(body, "ssid", ssid, sizeof(ssid));
    form_get(body, "pass", pass, sizeof(pass));
    form_get(body, "gw", gw, sizeof(gw));
    form_get(body, "port", port_s, sizeof(port_s));

    if (ssid[0] == 0) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "ssid required");
        return ESP_FAIL;
    }

    ESP_LOGI(TAG, "provisioning save: ssid_len=%u gw=%s", (unsigned)strlen(ssid),
             gw[0] ? gw : "(auto)");
    esp_err_t err = lulu_config_set_wifi(ssid, pass);
    if (err != ESP_OK) {
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "wifi nvs");
        return err;
    }
    if (gw[0]) {
        uint16_t port = 8765;
        if (port_s[0]) {
            int p = atoi(port_s);
            if (p > 0 && p < 65536) port = (uint16_t)p;
        }
        err = lulu_config_set_gateway(gw, port);
        if (err != ESP_OK) {
            httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "gw nvs");
            return err;
        }
    }

    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_send(req, SAVED_HTML, HTTPD_RESP_USE_STRLEN);
    vTaskDelay(pdMS_TO_TICKS(400));
    esp_restart();
    return ESP_OK;
}

static esp_err_t start_httpd(void)
{
    if (s_httpd) return ESP_OK;
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = 80;
    cfg.lru_purge_enable = true;
    cfg.max_uri_handlers = 4;
    esp_err_t err = httpd_start(&s_httpd, &cfg);
    if (err != ESP_OK) return err;

    const httpd_uri_t root = { .uri = "/", .method = HTTP_GET, .handler = root_get };
    const httpd_uri_t save = { .uri = "/save", .method = HTTP_POST, .handler = save_post };
    httpd_register_uri_handler(s_httpd, &root);
    httpd_register_uri_handler(s_httpd, &save);
    ESP_LOGI(TAG, "HTTP setup page on http://192.168.4.1/");
    return ESP_OK;
}

static void build_ap_ssid(void)
{
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    snprintf(s_ap_ssid, sizeof(s_ap_ssid), "Soma-Setup-%02X%02X", mac[4], mac[5]);
}

esp_err_t lulu_provisioning_start_softap(void)
{
    if (s_active) return ESP_OK;
    if (s_boot_us == 0) s_boot_us = esp_timer_get_time();

    build_ap_ssid();
    ESP_LOGW(TAG, "starting SoftAP provisioning SSID=%s (open, setup only)", s_ap_ssid);

    /* Ensure Wi-Fi stack exists even when STA never started (no credentials). */
    wifi_mode_t cur_mode = WIFI_MODE_NULL;
    esp_err_t mode_err = esp_wifi_get_mode(&cur_mode);
    if (mode_err == ESP_ERR_WIFI_NOT_INIT) {
        ESP_ERROR_CHECK_WITHOUT_ABORT(esp_netif_init());
        esp_err_t el = esp_event_loop_create_default();
        if (el != ESP_OK && el != ESP_ERR_INVALID_STATE) {
            ESP_LOGE(TAG, "event loop: %s", esp_err_to_name(el));
            return el;
        }
        wifi_init_config_t wcfg = WIFI_INIT_CONFIG_DEFAULT();
        esp_err_t wi = esp_wifi_init(&wcfg);
        if (wi != ESP_OK && wi != ESP_ERR_INVALID_STATE) {
            ESP_LOGE(TAG, "wifi_init: %s", esp_err_to_name(wi));
            return wi;
        }
    } else {
        esp_err_t err = esp_wifi_stop();
        if (err != ESP_OK && err != ESP_ERR_WIFI_NOT_INIT) {
            ESP_LOGW(TAG, "esp_wifi_stop: %s", esp_err_to_name(err));
        }
    }

    if (!s_ap_netif) {
        s_ap_netif = esp_netif_create_default_wifi_ap();
    }

    wifi_config_t ap = {0};
    snprintf((char *)ap.ap.ssid, sizeof(ap.ap.ssid), "%s", s_ap_ssid);
    ap.ap.ssid_len = strlen(s_ap_ssid);
    ap.ap.channel = 6;
    ap.ap.authmode = WIFI_AUTH_OPEN;
    ap.ap.max_connection = 2;
    ap.ap.ssid_hidden = 0;

    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_AP), TAG, "set_mode");
    ESP_RETURN_ON_ERROR(esp_wifi_set_config(WIFI_IF_AP, &ap), TAG, "set_config");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "wifi_start");
    ESP_RETURN_ON_ERROR(start_httpd(), TAG, "httpd");

    s_active = true;
    return ESP_OK;
}

bool lulu_provisioning_is_active(void)
{
    return s_active;
}

const char *lulu_provisioning_ap_ssid(void)
{
    return s_active ? s_ap_ssid : "";
}

void lulu_provisioning_poll_boot_gate(bool has_ip)
{
    if (s_boot_us == 0) s_boot_us = esp_timer_get_time();
    if (has_ip) {
        s_ever_got_ip = true;
        return;
    }
    if (s_active || s_boot_gate_fired || s_ever_got_ip) return;
    if ((esp_timer_get_time() - s_boot_us) < 30LL * 1000000LL) return;
    s_boot_gate_fired = true;
    ESP_LOGW(TAG, "no IP for 30s after boot — entering SoftAP provisioning");
    (void)lulu_provisioning_start_softap();
}

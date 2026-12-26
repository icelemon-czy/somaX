#include "lulu_net.h"
#include "lulu_config.h"

#include <string.h>
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "mdns.h"
#include "sdkconfig.h"

static const char *TAG = "lulu_net";

#define WIFI_CONNECTED_BIT BIT0
#define WIFI_FAIL_BIT      BIT1

static EventGroupHandle_t s_wifi_events;
static lulu_net_info_t s_info;
static lulu_net_cb_t s_cb;
static void *s_cb_ctx;
static int s_retry;
static bool s_mdns_inited;

static void notify(void)
{
    if (s_cb) s_cb(&s_info, s_cb_ctx);
}

static uint32_t backoff_ms(int attempt)
{
    uint32_t ms = 1000u << (attempt > 4 ? 4 : attempt);
    if (ms > 10000u) ms = 10000u;
    return ms;
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg; (void)data;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        s_info.state = LULU_NET_CONNECTING;
        notify();
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        s_info.state = LULU_NET_DISCONNECTED;
        s_info.ip[0] = '\0';
        notify();
        uint32_t delay = backoff_ms(s_retry);
        s_retry++;
        ESP_LOGW(TAG, "Wi-Fi disconnected, retry in %lu ms (attempt %d)",
                 (unsigned long)delay, s_retry);
        vTaskDelay(pdMS_TO_TICKS(delay));
        esp_wifi_connect();
        if (s_retry > 20) {
            xEventGroupSetBits(s_wifi_events, WIFI_FAIL_BIT);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *event = (ip_event_got_ip_t *)data;
        snprintf(s_info.ip, sizeof(s_info.ip), IPSTR, IP2STR(&event->ip_info.ip));
        s_info.state = LULU_NET_GOT_IP;
        s_retry = 0;
        wifi_ap_record_t ap = {0};
        if (esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
            s_info.rssi = ap.rssi;
            memcpy(s_info.ssid, ap.ssid, sizeof(s_info.ssid) - 1);
        }
        ESP_LOGI(TAG, "Got IP %s (ssid=%s rssi=%d)", s_info.ip, s_info.ssid, s_info.rssi);
        xEventGroupSetBits(s_wifi_events, WIFI_CONNECTED_BIT);
        notify();
    }
}

esp_err_t lulu_net_start(lulu_net_cb_t cb, void *ctx)
{
    s_cb = cb;
    s_cb_ctx = ctx;
    memset(&s_info, 0, sizeof(s_info));
    s_info.state = LULU_NET_IDLE;

    lulu_config_t cfg;
    lulu_config_get(&cfg);
    if (!cfg.has_wifi) {
        ESP_LOGE(TAG, "No Wi-Fi credentials (NVS / wifi_local.h / menuconfig)");
        s_info.state = LULU_NET_FAILED;
        notify();
        return ESP_ERR_INVALID_STATE;
    }

    s_wifi_events = xEventGroupCreate();
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t wcfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wcfg));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                                        &wifi_event_handler, NULL, NULL));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                                        &wifi_event_handler, NULL, NULL));

    wifi_config_t wifi_config = {0};
    snprintf((char *)wifi_config.sta.ssid, sizeof(wifi_config.sta.ssid), "%s", cfg.wifi_ssid);
    snprintf((char *)wifi_config.sta.password, sizeof(wifi_config.sta.password), "%s", cfg.wifi_password);
    wifi_config.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
    ESP_ERROR_CHECK(esp_wifi_start());

    snprintf(s_info.ssid, sizeof(s_info.ssid), "%s", cfg.wifi_ssid);
    s_info.state = LULU_NET_CONNECTING;
    notify();

    /* Seed gateway from NVS/manual fallback immediately */
    if (cfg.has_gateway) {
        snprintf(s_info.gateway_host, sizeof(s_info.gateway_host), "%s", cfg.gateway_host);
        s_info.gateway_port = cfg.gateway_port;
        s_info.gateway_found = true;
        snprintf(s_info.gateway_proto, sizeof(s_info.gateway_proto), "lulu-ws-v1");
    }

    ESP_LOGI(TAG, "Wi-Fi STA starting for SSID '%s'", cfg.wifi_ssid);
    return ESP_OK;
}

void lulu_net_get(lulu_net_info_t *out)
{
    if (out) *out = s_info;
}

bool lulu_net_has_ip(void)
{
    return s_info.state == LULU_NET_GOT_IP && s_info.ip[0] != '\0';
}

esp_err_t lulu_net_discover_gateway(uint32_t timeout_ms)
{
    if (!lulu_net_has_ip()) {
        return ESP_ERR_INVALID_STATE;
    }

    esp_err_t err = ESP_OK;
    if (!s_mdns_inited) {
        err = mdns_init();
        if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
            s_mdns_inited = true;
            mdns_hostname_set("lulu-device");
            mdns_instance_name_set("Soma Korvo-1");
        } else {
            ESP_LOGW(TAG, "mdns_init: %s", esp_err_to_name(err));
        }
    }

    mdns_result_t *results = NULL;
    err = mdns_query_ptr("_lulu", "_tcp", timeout_ms, 4, &results);
    if (err != ESP_OK || !results) {
        lulu_config_t cfg;
        lulu_config_get(&cfg);
        if (cfg.has_gateway) {
            ESP_LOGW(TAG, "mDNS _lulu._tcp not found (%s); keeping saved fallback %s:%u",
                     esp_err_to_name(err), cfg.gateway_host, (unsigned)(cfg.gateway_port ? cfg.gateway_port : 8765));
            snprintf(s_info.gateway_host, sizeof(s_info.gateway_host), "%s", cfg.gateway_host);
            s_info.gateway_port = cfg.gateway_port ? cfg.gateway_port : 8765;
            s_info.gateway_found = true;
            notify();
        } else {
            ESP_LOGW(TAG, "mDNS _lulu._tcp not found (%s) and no saved gateway", esp_err_to_name(err));
            s_info.gateway_found = false;
            notify();
        }
        return ESP_ERR_NOT_FOUND;
    }

    mdns_result_t *r = results;
    bool found = false;
    while (r) {
        if (r->addr) {
            const mdns_ip_addr_t *v4 = NULL;
            for (const mdns_ip_addr_t *a = r->addr; a != NULL; a = a->next) {
                if (a->addr.type == ESP_IPADDR_TYPE_V4) {
                    v4 = a;
                    break;
                }
            }
            if (v4) {
                snprintf(s_info.gateway_host, sizeof(s_info.gateway_host), IPSTR,
                         IP2STR(&v4->addr.u_addr.ip4));
            } else {
                snprintf(s_info.gateway_host, sizeof(s_info.gateway_host), "%s.local",
                         r->hostname ? r->hostname : "");
            }
            s_info.gateway_port = r->port ? r->port : 8765;
            for (size_t i = 0; i < r->txt_count; i++) {
                if (r->txt[i].key && !strcmp(r->txt[i].key, "proto") && r->txt[i].value) {
                    snprintf(s_info.gateway_proto, sizeof(s_info.gateway_proto), "%s", r->txt[i].value);
                }
            }
            if (s_info.gateway_proto[0] == '\0') {
                snprintf(s_info.gateway_proto, sizeof(s_info.gateway_proto), "lulu-ws-v1");
            }
            found = true;
            ESP_LOGI(TAG, "mDNS found gateway %s:%u proto=%s",
                     s_info.gateway_host, (unsigned)s_info.gateway_port, s_info.gateway_proto);
            lulu_config_set_gateway(s_info.gateway_host, s_info.gateway_port);
            break;
        }
        r = r->next;
    }
    mdns_query_results_free(results);

    s_info.gateway_found = found;
    notify();
    return found ? ESP_OK : ESP_ERR_NOT_FOUND;
}

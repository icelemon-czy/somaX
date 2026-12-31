#pragma once

#include <stdbool.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Start SoftAP + HTTP setup page at 192.168.4.1. Safe to call while STA is up. */
esp_err_t lulu_provisioning_start_softap(void);

/** True while the SoftAP setup portal is running. */
bool lulu_provisioning_is_active(void);

/** Current setup AP SSID (e.g. Soma-Setup-D0C2), or empty if inactive. */
const char *lulu_provisioning_ap_ssid(void);

/**
 * Call from a UI/timer tick. If Wi-Fi never got an IP for ~30s after boot,
 * enter SoftAP provisioning automatically (does nothing once IP was seen).
 */
void lulu_provisioning_poll_boot_gate(bool has_ip);

#ifdef __cplusplus
}
#endif

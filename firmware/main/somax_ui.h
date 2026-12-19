#pragma once

#include <stdbool.h>
#include "esp_err.h"
#include "somax_proto.h"
#include "somax_net.h"
#include "somax_ws.h"
#include "somax_audio.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SOMAX_PAGE_COMPANION = 0,
    SOMAX_PAGE_TASKS,
    SOMAX_PAGE_SETTINGS,
    SOMAX_PAGE_DIAG,
    SOMAX_PAGE_COUNT,
} somax_page_t;

esp_err_t somax_ui_start(void);
void somax_ui_set_page(somax_page_t page);
somax_page_t somax_ui_page(void);
void somax_ui_on_net(const somax_net_info_t *info);
void somax_ui_on_ws(const somax_ws_info_t *info);
void somax_ui_on_msg(const somax_msg_t *msg);
void somax_ui_on_button(int bsp_btn_id, bool long_press);
void somax_ui_tick(void);

#ifdef __cplusplus
}
#endif

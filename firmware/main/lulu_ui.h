#pragma once

#include <stdbool.h>
#include "esp_err.h"
#include "lulu_proto.h"
#include "lulu_net.h"
#include "lulu_ws.h"
#include "lulu_audio.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LULU_PAGE_COMPANION = 0,
    LULU_PAGE_TASKS,
    LULU_PAGE_MAP,
    LULU_PAGE_SETTINGS,
    LULU_PAGE_DIAG,
    LULU_PAGE_COUNT,
} lulu_page_t;

esp_err_t lulu_ui_start(void);
void lulu_ui_set_page(lulu_page_t page);
lulu_page_t lulu_ui_page(void);
void lulu_ui_on_net(const lulu_net_info_t *info);
void lulu_ui_on_ws(const lulu_ws_info_t *info);
void lulu_ui_on_msg(const lulu_msg_t *msg);
void lulu_ui_on_button(int bsp_btn_id, bool long_press);
void lulu_ui_tick(void);

#ifdef __cplusplus
}
#endif

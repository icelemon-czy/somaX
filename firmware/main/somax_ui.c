#include "somax_ui.h"
#include "bringup_state.h"
#include "bringup_input.h"
#include "somax_config.h"
#include "somax_ws.h"
#include "somax_audio.h"
#include "sdkconfig.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "bsp/esp32_s31_korvo_1.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const char *TAG = "somax_ui";

/* Soft pastel palette from 板上界面与角色.md */
#define COL_BG        0xF7F6FC
#define COL_TITLE     0x3D3A5C
#define COL_MUTED     0x8A86B8
#define COL_CARD      0xFFFFFF
#define COL_LISTEN    0x3ECF8E
#define COL_SPEAK     0x3DBDCF
#define COL_WORK      0x8B6CF0
#define COL_END       0xE84545
#define COL_BEAR      0xC9B6F2
#define COL_BEAR_DARK 0xA88DE0
#define COL_BELLY     0xE8F4FF
#define COL_PINK      0xF5B6C8
#define COL_ACCENT    0x7B6CFF

#define CHAR_SIZE 168
#define HIT_MIN   64

typedef enum {
    CHAR_IDLE = 0,
    CHAR_READY,
    CHAR_LISTEN,
    CHAR_USER,
    CHAR_WORK,
    CHAR_REPLY,
    CHAR_ERROR,
    CHAR_ENDED,
} char_state_t;

static lv_indev_t *s_touch;
static lv_obj_t *s_pages[SOMAX_PAGE_COUNT];
static somax_page_t s_page = SOMAX_PAGE_COMPANION;

static lv_obj_t *s_status_dot;
static lv_obj_t *s_status_lbl;
static lv_obj_t *s_net_lbl;
static lv_obj_t *s_task_pill;
static lv_obj_t *s_task_pill_lbl;
static lv_obj_t *s_user_cap;
static lv_obj_t *s_asst_cap;
static lv_obj_t *s_main_hint;
static lv_obj_t *s_btn_start;
static lv_obj_t *s_btn_end;
static lv_obj_t *s_btn_mute;

static lv_obj_t *s_task_list_lbl;
static lv_obj_t *s_settings_lbl;
static lv_obj_t *s_pair_lbl;
static lv_obj_t *s_diag_lbls[6];
static lv_obj_t *s_diag_bars[2];
static lv_obj_t *s_touch_dot;

static lv_obj_t *s_char_canvas;
static lv_draw_buf_t *s_char_buf;
static char_state_t s_char_st = CHAR_IDLE;
static float s_char_t;
static float s_level;
static bool s_in_call;
static bool s_muted;
static bool s_prev_touch;
static char s_user_text[256];
static char s_asst_text[320];
static char s_task_text[192];
static somax_task_status_t s_task_st = SOMAX_TASK_QUEUED;
static int s_task_pending;
static somax_call_state_t s_call = SOMAX_CALL_IDLE;
static somax_net_info_t s_net;
static somax_ws_info_t s_ws;
static lv_obj_t *s_btn_spk;
static lv_obj_t *s_btn_spk_lbl;

static void set_label_if_changed(lv_obj_t *lbl, const char *txt)
{
    if (!lbl || !txt) return;
    const char *cur = lv_label_get_text(lbl);
    if (!cur || strcmp(cur, txt) != 0) {
        lv_label_set_text(lbl, txt);
    }
}

static void style_card(lv_obj_t *o)
{
    lv_obj_set_style_bg_color(o, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_radius(o, 18, 0);
    lv_obj_set_style_border_width(o, 1, 0);
    lv_obj_set_style_border_color(o, lv_color_hex(0xE2DFF5), 0);
    lv_obj_set_style_shadow_width(o, 0, 0);
    lv_obj_set_style_pad_all(o, 12, 0);
    lv_obj_clear_flag(o, LV_OBJ_FLAG_SCROLLABLE);
}

static lv_obj_t *make_hit_btn(lv_obj_t *parent, const char *txt, uint32_t bg, lv_event_cb_t cb, void *ud)
{
    lv_obj_t *btn = lv_btn_create(parent);
    lv_obj_set_size(btn, 150, HIT_MIN);
    lv_obj_set_style_radius(btn, 32, 0);
    lv_obj_set_style_bg_color(btn, lv_color_hex(bg), 0);
    lv_obj_set_style_shadow_width(btn, 0, 0);
    lv_obj_add_event_cb(btn, cb, LV_EVENT_CLICKED, ud);
    lv_obj_t *lbl = lv_label_create(btn);
    lv_label_set_text(lbl, txt);
    lv_obj_set_style_text_font(lbl, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(lbl, lv_color_hex(0xFFFFFF), 0);
    lv_obj_center(lbl);
    return btn;
}

static char_state_t call_to_char(somax_call_state_t c)
{
    switch (c) {
    case SOMAX_CALL_CONNECTING: return CHAR_READY;
    case SOMAX_CALL_LISTENING: return CHAR_LISTEN;
    case SOMAX_CALL_USER_SPEAKING: return CHAR_USER;
    case SOMAX_CALL_RESPONDING:
        return (s_task_pending > 0 && (s_task_st == SOMAX_TASK_RUNNING || s_task_st == SOMAX_TASK_QUEUED))
                   ? CHAR_WORK : CHAR_REPLY;
    case SOMAX_CALL_ENDED: return CHAR_ENDED;
    default: return CHAR_IDLE;
    }
}

static uint32_t status_color(void)
{
    if (s_ws.state == SOMAX_WS_RECONNECTING || s_net.state == SOMAX_NET_DISCONNECTED) return COL_END;
    if (s_muted) return 0xE6B422;
    switch (s_call) {
    case SOMAX_CALL_LISTENING: return COL_LISTEN;
    case SOMAX_CALL_USER_SPEAKING: return COL_LISTEN;
    case SOMAX_CALL_RESPONDING: return COL_SPEAK;
    case SOMAX_CALL_CONNECTING: return COL_WORK;
    default: return COL_ACCENT;
    }
}

static const char *status_text(void)
{
    if (s_ws.state == SOMAX_WS_PAIRING) return "Pairing...";
    if (s_ws.state == SOMAX_WS_RECONNECTING) return "Reconnecting";
    if (s_net.state != SOMAX_NET_GOT_IP) return "Waiting Wi-Fi";
    if (s_ws.state != SOMAX_WS_READY) return "Finding gateway";
    if (s_muted) return "Mic muted";
    switch (s_call) {
    case SOMAX_CALL_CONNECTING: return "I am here";
    case SOMAX_CALL_LISTENING: return "Listening";
    case SOMAX_CALL_USER_SPEAKING: return "You are speaking";
    case SOMAX_CALL_RESPONDING:
        return (s_task_pending > 0) ? "Working" : "Replying";
    case SOMAX_CALL_ENDED: return "Chat ended";
    default: return "Ready";
    }
}

static void update_led(void)
{
    uint32_t rgb;
    const char *label;
    if (s_net.state != SOMAX_NET_GOT_IP || s_ws.state == SOMAX_WS_FAILED) {
        rgb = 0x240808; label = "Red (Offline)";
    } else if (s_muted) {
        rgb = 0x241C00; label = "Amber (Mic Muted)";
    } else if (s_call == SOMAX_CALL_RESPONDING) {
        rgb = 0x002024; label = "Cyan (Replying)";
    } else if (s_in_call) {
        rgb = 0x002410; label = "Green (Listening)";
    } else {
        rgb = 0x140824; label = "Purple (Ready)";
    }
    bringup_input_set_led_rgb(rgb, label);
}

static void draw_char(void)
{
    if (!s_char_canvas) return;
    lv_canvas_fill_bg(s_char_canvas, lv_color_hex(COL_BG), LV_OPA_COVER);

    float t = s_char_t;
    float bob = sinf(t * 2.0f * (float)M_PI) * 4.0f;
    float tilt = 0;
    float mouth = 0.2f;
    float arm = sinf(t * 2.0f * (float)M_PI) * 8.0f;
    bool blink = (fmodf(t, 3.2f) < 0.12f);

    switch (s_char_st) {
    case CHAR_READY:
        bob = fabsf(sinf(t * 2.0f * (float)M_PI)) * -6.0f;
        arm = sinf(t * 6.0f * (float)M_PI) * 18.0f;
        mouth = 0.45f;
        break;
    case CHAR_LISTEN:
        tilt = 10.0f + 6.0f * sinf(t * 2.0f * (float)M_PI);
        mouth = 0.12f;
        arm = 6.0f;
        break;
    case CHAR_USER:
        bob = sinf(t * 4.0f * (float)M_PI) * 5.0f;
        mouth = 0.55f;
        break;
    case CHAR_WORK:
        tilt = 3.0f * sinf(t * 2.0f * (float)M_PI);
        mouth = 0.08f;
        arm = fabsf(sinf(t * 3.0f * (float)M_PI)) * 10.0f;
        break;
    case CHAR_REPLY:
        mouth = 0.25f + 0.35f * (0.5f + 0.5f * sinf(t * 8.0f * (float)M_PI)) + s_level * 0.002f;
        arm = sinf(t * 4.0f * (float)M_PI) * 12.0f;
        break;
    case CHAR_ERROR:
        tilt = 8.0f * sinf(t * 5.0f * (float)M_PI);
        mouth = 0.15f;
        break;
    case CHAR_ENDED:
        bob = sinf(t * 1.2f * (float)M_PI) * 2.0f;
        blink = true;
        arm = 14.0f;
        break;
    default:
        break;
    }

    lv_layer_t layer;
    lv_canvas_init_layer(s_char_canvas, &layer);

    const int cx = CHAR_SIZE / 2;
    const int cy = CHAR_SIZE / 2 + (int)bob;

    /* body */
    lv_draw_rect_dsc_t body;
    lv_draw_rect_dsc_init(&body);
    body.bg_color = lv_color_hex(COL_BEAR);
    body.radius = LV_RADIUS_CIRCLE;
    lv_area_t a = { cx - 48, cy - 40, cx + 48, cy + 56 };
    lv_draw_rect(&layer, &body, &a);

    /* belly */
    body.bg_color = lv_color_hex(COL_BELLY);
    a = (lv_area_t){ cx - 22, cy - 2, cx + 22, cy + 34 };
    body.radius = 16;
    lv_draw_rect(&layer, &body, &a);

    /* ears */
    body.bg_color = lv_color_hex(COL_BEAR_DARK);
    body.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 54, cy - 78, cx - 22, cy - 46 };
    lv_draw_rect(&layer, &body, &a);
    a = (lv_area_t){ cx + 22, cy - 78, cx + 54, cy - 46 };
    lv_draw_rect(&layer, &body, &a);
    body.bg_color = lv_color_hex(COL_PINK);
    a = (lv_area_t){ cx - 46, cy - 70, cx - 30, cy - 54 };
    lv_draw_rect(&layer, &body, &a);
    a = (lv_area_t){ cx + 30, cy - 70, cx + 46, cy - 54 };
    lv_draw_rect(&layer, &body, &a);

    /* head */
    body.bg_color = lv_color_hex(COL_BEAR);
    body.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 40, cy - 70, cx + 40, cy + 2 };
    lv_draw_rect(&layer, &body, &a);

    /* short arms */
    body.bg_color = lv_color_hex(COL_BEAR_DARK);
    body.radius = 12;
    int arm_y = cy + (int)(arm * 0.2f);
    a = (lv_area_t){ cx - 70, arm_y - 8, cx - 48, arm_y + 14 };
    lv_draw_rect(&layer, &body, &a);
    a = (lv_area_t){ cx + 48, arm_y - 8 - (int)(arm * 0.3f), cx + 70, arm_y + 14 - (int)(arm * 0.3f) };
    lv_draw_rect(&layer, &body, &a);

    /* feet */
    a = (lv_area_t){ cx - 28, cy + 48, cx - 8, cy + 66 };
    lv_draw_rect(&layer, &body, &a);
    a = (lv_area_t){ cx + 8, cy + 48, cx + 28, cy + 66 };
    lv_draw_rect(&layer, &body, &a);

    /* eyes */
    body.bg_color = lv_color_hex(0x2B2945);
    body.radius = LV_RADIUS_CIRCLE;
    if (blink) {
        a = (lv_area_t){ cx - 18, cy - 36, cx - 6, cy - 32 };
        lv_draw_rect(&layer, &body, &a);
        a = (lv_area_t){ cx + 6, cy - 36, cx + 18, cy - 32 };
        lv_draw_rect(&layer, &body, &a);
    } else {
        a = (lv_area_t){ cx - 18 + (int)(tilt * 0.1f), cy - 40, cx - 6 + (int)(tilt * 0.1f), cy - 28 };
        lv_draw_rect(&layer, &body, &a);
        a = (lv_area_t){ cx + 6 + (int)(tilt * 0.1f), cy - 40, cx + 18 + (int)(tilt * 0.1f), cy - 28 };
        lv_draw_rect(&layer, &body, &a);
        body.bg_color = lv_color_hex(0xFFFFFF);
        a = (lv_area_t){ cx - 14, cy - 38, cx - 10, cy - 34 };
        lv_draw_rect(&layer, &body, &a);
        a = (lv_area_t){ cx + 10, cy - 38, cx + 14, cy - 34 };
        lv_draw_rect(&layer, &body, &a);
    }

    /* blush */
    body.bg_color = lv_color_hex(COL_PINK);
    body.bg_opa = LV_OPA_60;
    a = (lv_area_t){ cx - 34, cy - 22, cx - 22, cy - 12 };
    lv_draw_rect(&layer, &body, &a);
    a = (lv_area_t){ cx + 22, cy - 22, cx + 34, cy - 12 };
    lv_draw_rect(&layer, &body, &a);
    body.bg_opa = LV_OPA_COVER;

    /* mouth */
    body.bg_color = lv_color_hex(0x5A4570);
    body.radius = 8;
    int mh = 4 + (int)(mouth * 16.0f);
    a = (lv_area_t){ cx - 10, cy - 12, cx + 10, cy - 12 + mh };
    lv_draw_rect(&layer, &body, &a);

    lv_canvas_finish_layer(s_char_canvas, &layer);
}

static void refresh_companion_labels(void)
{
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(status_color()), 0);
    set_label_if_changed(s_status_lbl, status_text());

    char netbuf[96];
    if (s_net.state == SOMAX_NET_GOT_IP) {
        snprintf(netbuf, sizeof(netbuf), "Wi-Fi %s  %s",
                 s_net.ssid[0] ? s_net.ssid : "?",
                 s_ws.state == SOMAX_WS_READY ? "GW OK" :
                 (s_ws.state == SOMAX_WS_PAIRING ? "Pair" : "GW..."));
    } else {
        snprintf(netbuf, sizeof(netbuf), "Wi-Fi...");
    }
    set_label_if_changed(s_net_lbl, netbuf);

    if (s_task_pending > 0 || s_task_text[0]) {
        lv_obj_clear_flag(s_task_pill, LV_OBJ_FLAG_HIDDEN);
        char pill[256];
        snprintf(pill, sizeof(pill), "%s - %s", somax_task_status_str(s_task_st),
                 s_task_text[0] ? s_task_text : "task");
        set_label_if_changed(s_task_pill_lbl, pill);
    } else {
        lv_obj_add_flag(s_task_pill, LV_OBJ_FLAG_HIDDEN);
    }

    set_label_if_changed(s_user_cap, s_user_text[0] ? s_user_text : " ");
    set_label_if_changed(s_asst_cap, s_asst_text[0] ? s_asst_text : " ");

    if (s_btn_spk && s_btn_spk_lbl) {
        bool spk = somax_audio_get_speaker_enabled();
        set_label_if_changed(s_btn_spk_lbl, spk ? "Speaker: ON" : "Speaker: Muted");
        lv_obj_set_style_bg_color(s_btn_spk, lv_color_hex(spk ? COL_LISTEN : 0x6E6A94), 0);
    }
    if (s_ws.state == SOMAX_WS_PAIRING) {
        char hint[64];
        snprintf(hint, sizeof(hint), "Pair code: %s", s_ws.pair_code);
        set_label_if_changed(s_main_hint, hint);
    } else if (!s_in_call) {
        set_label_if_changed(s_main_hint, "Tap me to start chatting");
    } else {
        set_label_if_changed(s_main_hint, " ");
    }

    if (s_in_call) {
        lv_obj_add_flag(s_btn_start, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_clear_flag(s_btn_start, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);
    }
}

static void show_page(somax_page_t p)
{
    if (p >= SOMAX_PAGE_COUNT) p = SOMAX_PAGE_COMPANION;
    s_page = p;
    for (int i = 0; i < SOMAX_PAGE_COUNT; i++) {
        if (!s_pages[i]) continue;
        if (i == (int)p) lv_obj_clear_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
        else lv_obj_add_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
    }
}

static void start_chat(void)
{
    if (!somax_ws_is_ready()) {
        lv_label_set_text(s_main_hint, "Gateway not ready");
        return;
    }
    char *json = somax_json_call_start("touch");
    if (json) { somax_ws_send_text(json); free(json); }
    s_in_call = true;
    s_call = SOMAX_CALL_CONNECTING;
    s_char_st = CHAR_READY;
    somax_audio_set_call_active(true);
    refresh_companion_labels();
    update_led();
}

static void end_chat(void)
{
    char *json = somax_json_call_hangup("user");
    if (json) { somax_ws_send_text(json); free(json); }
    s_in_call = false;
    s_call = SOMAX_CALL_ENDED;
    s_char_st = CHAR_ENDED;
    somax_audio_set_call_active(false);
    refresh_companion_labels();
    update_led();
}

static void toggle_mute(void)
{
    s_muted = !s_muted;
    somax_audio_set_muted(s_muted);
    char *json = somax_json_audio_mute(s_muted);
    if (json) { somax_ws_send_text(json); free(json); }
    refresh_companion_labels();
    update_led();
}

static void on_start(lv_event_t *e) { (void)e; start_chat(); }
static void on_end(lv_event_t *e) { (void)e; end_chat(); }
static void on_mute(lv_event_t *e) { (void)e; toggle_mute(); }
static void on_to_tasks(lv_event_t *e) { (void)e; show_page(SOMAX_PAGE_TASKS); }
static void on_to_settings(lv_event_t *e) { (void)e; show_page(SOMAX_PAGE_SETTINGS); }
static void on_to_diag(lv_event_t *e) { (void)e; show_page(SOMAX_PAGE_DIAG); }
static void on_to_home(lv_event_t *e) { (void)e; show_page(SOMAX_PAGE_COMPANION); }

static void on_toggle_speaker(lv_event_t *e)
{
    (void)e;
    bool next = !somax_audio_get_speaker_enabled();
    somax_audio_set_speaker_enabled(next);
    somax_config_set_speaker_enabled(somax_audio_get_speaker_enabled());
}

/* D9: tapping character/screen does NOT barge-in; only starts chat when idle. */
static void on_char_click(lv_event_t *e)
{
    (void)e;
    if (!s_in_call) start_chat();
}

static void build_top_bar(lv_obj_t *parent)
{
    lv_obj_t *bar = lv_obj_create(parent);
    lv_obj_set_size(bar, 800, 52);
    lv_obj_set_pos(bar, 0, 0);
    lv_obj_set_style_bg_opa(bar, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(bar, 0, 0);
    lv_obj_set_style_pad_all(bar, 0, 0);
    lv_obj_clear_flag(bar, LV_OBJ_FLAG_SCROLLABLE);

    s_status_dot = lv_obj_create(bar);
    lv_obj_set_size(s_status_dot, 14, 14);
    lv_obj_set_pos(s_status_dot, 20, 18);
    lv_obj_set_style_radius(s_status_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(s_status_dot, 0, 0);
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(COL_ACCENT), 0);

    s_status_lbl = lv_label_create(bar);
    lv_obj_set_style_text_font(s_status_lbl, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_status_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(s_status_lbl, 44, 14);
    lv_label_set_text(s_status_lbl, "Ready");

    s_net_lbl = lv_label_create(bar);
    lv_obj_set_style_text_font(s_net_lbl, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_net_lbl, lv_color_hex(COL_MUTED), 0);
    lv_obj_align(s_net_lbl, LV_ALIGN_TOP_RIGHT, -20, 16);
    lv_label_set_text(s_net_lbl, "Wi-Fi...");
}

static void build_companion(lv_obj_t *page)
{
    build_top_bar(page);

    s_task_pill = lv_obj_create(page);
    lv_obj_set_size(s_task_pill, 280, 36);
    lv_obj_set_pos(s_task_pill, 260, 56);
    style_card(s_task_pill);
    lv_obj_set_style_bg_color(s_task_pill, lv_color_hex(0xEFEAFF), 0);
    s_task_pill_lbl = lv_label_create(s_task_pill);
    lv_obj_set_style_text_font(s_task_pill_lbl, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(s_task_pill_lbl, lv_color_hex(COL_WORK), 0);
    lv_label_set_long_mode(s_task_pill_lbl, LV_LABEL_LONG_SCROLL_CIRCULAR);
    lv_obj_set_width(s_task_pill_lbl, 250);
    lv_obj_center(s_task_pill_lbl);
    lv_obj_add_flag(s_task_pill, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(s_task_pill, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_task_pill, on_to_tasks, LV_EVENT_CLICKED, NULL);

    s_char_buf = lv_draw_buf_create(CHAR_SIZE, CHAR_SIZE, LV_COLOR_FORMAT_RGB565, LV_STRIDE_AUTO);
    s_char_canvas = lv_canvas_create(page);
    lv_canvas_set_draw_buf(s_char_canvas, s_char_buf);
    lv_obj_set_size(s_char_canvas, CHAR_SIZE, CHAR_SIZE);
    lv_obj_set_pos(s_char_canvas, 40, 70);
    lv_obj_add_flag(s_char_canvas, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_char_canvas, on_char_click, LV_EVENT_CLICKED, NULL);
    draw_char();

    s_main_hint = lv_label_create(page);
    lv_obj_set_style_text_font(s_main_hint, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_main_hint, lv_color_hex(COL_MUTED), 0);
    lv_obj_set_pos(s_main_hint, 230, 120);
    set_label_if_changed(s_main_hint, "Tap me to start chatting");

    lv_obj_t *cap = lv_obj_create(page);
    lv_obj_set_size(cap, 760, 110);
    lv_obj_set_pos(cap, 20, 270);
    style_card(cap);

    lv_obj_t *u_title = lv_label_create(cap);
    lv_label_set_text(u_title, "You");
    lv_obj_set_style_text_color(u_title, lv_color_hex(COL_MUTED), 0);
    lv_obj_set_style_text_font(u_title, &lv_font_montserrat_14, 0);

    s_user_cap = lv_label_create(cap);
    lv_obj_set_style_text_font(s_user_cap, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_user_cap, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_user_cap, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_user_cap, 720);
    lv_obj_set_pos(s_user_cap, 0, 20);

    lv_obj_t *a_title = lv_label_create(cap);
    lv_label_set_text(a_title, "Xiaoban");
    lv_obj_set_style_text_color(a_title, lv_color_hex(COL_MUTED), 0);
    lv_obj_set_style_text_font(a_title, &lv_font_montserrat_14, 0);
    lv_obj_set_pos(a_title, 0, 52);

    s_asst_cap = lv_label_create(cap);
    lv_obj_set_style_text_font(s_asst_cap, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_asst_cap, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_asst_cap, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_asst_cap, 720);
    lv_obj_set_pos(s_asst_cap, 0, 72);

    lv_obj_t *bar = lv_obj_create(page);
    lv_obj_set_size(bar, 760, HIT_MIN + 8);
    lv_obj_set_pos(bar, 20, 400);
    style_card(bar);

    s_btn_start = make_hit_btn(bar, "Start chat", COL_ACCENT, on_start, NULL);
    lv_obj_set_pos(s_btn_start, 12, 4);
    s_btn_end = make_hit_btn(bar, "End chat", COL_END, on_end, NULL);
    lv_obj_set_pos(s_btn_end, 12, 4);
    lv_obj_add_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);
    s_btn_mute = make_hit_btn(bar, "Mute", 0xE6B422, on_mute, NULL);
    lv_obj_set_pos(s_btn_mute, 180, 4);
    lv_obj_add_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t *btn_task = make_hit_btn(bar, "Tasks", COL_WORK, on_to_tasks, NULL);
    lv_obj_set_pos(btn_task, 430, 4);
    lv_obj_t *btn_set = make_hit_btn(bar, "Settings", COL_MUTED, on_to_settings, NULL);
    lv_obj_set_pos(btn_set, 590, 4);
}

static void build_tasks(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "Tasks");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 20);

    lv_obj_t *card = lv_obj_create(page);
    lv_obj_set_size(card, 752, 340);
    lv_obj_set_pos(card, 24, 70);
    style_card(card);
    s_task_list_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_task_list_lbl, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_task_list_lbl, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_task_list_lbl, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_task_list_lbl, 720);
    lv_label_set_text(s_task_list_lbl, "No background tasks yet.");

    lv_obj_t *back = make_hit_btn(page, "Back", COL_ACCENT, on_to_home, NULL);
    lv_obj_set_pos(back, 24, 430);
}

static void build_settings(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "Settings / Connection");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 20);

    lv_obj_t *card = lv_obj_create(page);
    lv_obj_set_size(card, 752, 300);
    lv_obj_set_pos(card, 24, 70);
    style_card(card);
    s_settings_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_settings_lbl, &lv_font_montserrat_18, 0);
    lv_obj_set_style_text_color(s_settings_lbl, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_settings_lbl, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_settings_lbl, 720);
    lv_label_set_text(s_settings_lbl, "Connecting...");

    s_pair_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_pair_lbl, &lv_font_montserrat_24, 0);
    lv_obj_set_style_text_color(s_pair_lbl, lv_color_hex(COL_WORK), 0);
    lv_obj_set_pos(s_pair_lbl, 0, 200);
    set_label_if_changed(s_pair_lbl, "");

    lv_obj_t *back = make_hit_btn(page, "Back", COL_ACCENT, on_to_home, NULL);
    lv_obj_set_pos(back, 24, 400);
    lv_obj_t *diag = make_hit_btn(page, "Self-Test", COL_MUTED, on_to_diag, NULL);
    lv_obj_set_size(diag, 180, HIT_MIN);
    lv_obj_set_pos(diag, 196, 400);
    s_btn_spk = make_hit_btn(page, "Speaker: Muted", 0x6E6A94, on_toggle_speaker, NULL);
    lv_obj_set_size(s_btn_spk, 240, HIT_MIN);
    lv_obj_set_pos(s_btn_spk, 396, 400);
    s_btn_spk_lbl = lv_obj_get_child(s_btn_spk, 0);
}

static void build_diag(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "Stage 0 Hardware Self-Test");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 16);

    const char *titles[4] = {"Touch", "Buttons / ADC", "Dual Mic", "Backlight / LED"};
    const int xs[4] = {20, 410, 20, 410};
    const int ys[4] = {60, 60, 250, 250};
    for (int i = 0; i < 4; i++) {
        lv_obj_t *card = lv_obj_create(page);
        lv_obj_set_pos(card, xs[i], ys[i]);
        lv_obj_set_size(card, 370, 170);
        style_card(card);
        lv_obj_t *h = lv_label_create(card);
        lv_label_set_text(h, titles[i]);
        lv_obj_set_style_text_color(h, lv_color_hex(COL_ACCENT), 0);
        lv_obj_set_style_text_font(h, &lv_font_montserrat_18, 0);
        s_diag_lbls[i] = lv_label_create(card);
        lv_obj_set_style_text_font(s_diag_lbls[i], &lv_font_montserrat_14, 0);
        lv_obj_set_style_text_color(s_diag_lbls[i], lv_color_hex(COL_TITLE), 0);
        lv_obj_set_pos(s_diag_lbls[i], 0, 28);
        lv_label_set_text(s_diag_lbls[i], "...");
        if (i == 2) {
            s_diag_bars[0] = lv_bar_create(card);
            lv_obj_set_size(s_diag_bars[0], 330, 12);
            lv_obj_set_pos(s_diag_bars[0], 0, 110);
            lv_bar_set_range(s_diag_bars[0], 0, 100);
            s_diag_bars[1] = lv_bar_create(card);
            lv_obj_set_size(s_diag_bars[1], 330, 12);
            lv_obj_set_pos(s_diag_bars[1], 0, 132);
            lv_bar_set_range(s_diag_bars[1], 0, 100);
        }
    }

    s_touch_dot = lv_obj_create(page);
    lv_obj_set_size(s_touch_dot, 18, 18);
    lv_obj_set_style_radius(s_touch_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_touch_dot, lv_color_hex(0xF06565), 0);
    lv_obj_set_style_border_width(s_touch_dot, 0, 0);
    lv_obj_add_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t *back = make_hit_btn(page, "Back", COL_ACCENT, on_to_settings, NULL);
    lv_obj_set_pos(back, 20, 430);
}

static void refresh_settings(void)
{
    somax_config_t cfg;
    somax_config_get(&cfg);
    char out[512];
    snprintf(out, sizeof(out),
             "Device: %s\nWi-Fi: %s (%s)\nIP: %s  RSSI: %d\nGateway: %s:%u\nWS state: %d  paired=%d\nSession: %s\nToken: %s  Volume: %u\nSoftAP: reserved (D6)",
             cfg.device_id,
             s_net.ssid[0] ? s_net.ssid : cfg.wifi_ssid,
             s_net.state == SOMAX_NET_GOT_IP ? "up" : "down",
             s_net.ip[0] ? s_net.ip : "-",
             s_net.rssi,
             s_net.gateway_host[0] ? s_net.gateway_host : "-",
             (unsigned)s_net.gateway_port,
             (int)s_ws.state, s_ws.paired ? 1 : 0,
             s_ws.session_id[0] ? s_ws.session_id : "-",
             cfg.has_token ? "saved" : "none",
             (unsigned)cfg.volume);
    set_label_if_changed(s_settings_lbl, out);
    if (s_btn_spk && s_btn_spk_lbl) {
        bool spk = somax_audio_get_speaker_enabled();
        set_label_if_changed(s_btn_spk_lbl, spk ? "Speaker: ON" : "Speaker: Muted");
        lv_obj_set_style_bg_color(s_btn_spk, lv_color_hex(spk ? COL_LISTEN : 0x6E6A94), 0);
    }
    if (s_ws.state == SOMAX_WS_PAIRING) {
        char p[32];
        snprintf(p, sizeof(p), "Pair code %s", s_ws.pair_code);
        set_label_if_changed(s_pair_lbl, p);
    } else {
        set_label_if_changed(s_pair_lbl, "");
    }
}

static void refresh_diag(void)
{
    bringup_state_t st;
    bringup_state_get(&st);
    char buf[192];
    snprintf(buf, sizeof(buf), "State: %s\nCoord: (%ld,%ld)\nPresses: %lu",
             st.touch_pressed ? "PRESSED" : "IDLE",
             (long)st.touch_x, (long)st.touch_y, (unsigned long)st.touch_count);
    lv_label_set_text(s_diag_lbls[0], buf);

    snprintf(buf, sizeof(buf), "Last: %s [%s]\n%s\nADC raw=%d  %dmV",
             st.last_btn_name, st.last_btn_event, st.last_btn_d5,
             st.last_btn_adc_raw, st.last_btn_adc_mv);
    lv_label_set_text(s_diag_lbls[1], buf);

    snprintf(buf, sizeof(buf), "ES8389 %s  PA:%s\nL: %.0f (%.1fdB)\nR: %.0f (%.1fdB)",
             st.audio_ok ? "OK" : "ERR", st.pa_muted ? "MUTE" : "ON",
             st.mic_left_rms, st.mic_left_db, st.mic_right_rms, st.mic_right_db);
    lv_label_set_text(s_diag_lbls[2], buf);
    int lb = (int)((st.mic_left_db + 70.0f) * (100.0f / 70.0f));
    int rb = (int)((st.mic_right_db + 70.0f) * (100.0f / 70.0f));
    if (lb < 0) { lb = 0; }
    if (lb > 100) { lb = 100; }
    if (rb < 0) { rb = 0; }
    if (rb > 100) { rb = 100; }
    lv_bar_set_value(s_diag_bars[0], lb, LV_ANIM_OFF);
    lv_bar_set_value(s_diag_bars[1], rb, LV_ANIM_OFF);

    snprintf(buf, sizeof(buf), "BL GPIO=%d (%s)\nProbe: %s\nRGB LED: %s",
             st.backlight_gpio, st.backlight_gpio < 0 ? "NC" : "PIN",
             esp_err_to_name(st.backlight_probe_err), st.led_state);
    lv_label_set_text(s_diag_lbls[3], buf);

    if (s_touch && s_page == SOMAX_PAGE_DIAG) {
        lv_indev_state_t ist = lv_indev_get_state(s_touch);
        bool pressed = (ist == LV_INDEV_STATE_PRESSED);
        lv_point_t pt = {0};
        lv_indev_get_point(s_touch, &pt);
        bool neu = pressed && !s_prev_touch;
        if (pressed || s_prev_touch) {
            bringup_state_set_touch(pressed, pt.x, pt.y, neu);
            if (pressed) {
                lv_obj_clear_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);
                lv_obj_set_pos(s_touch_dot, pt.x - 9, pt.y - 9);
            } else {
                lv_obj_add_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);
            }
        }
        s_prev_touch = pressed;
    }
}

static void ui_timer_cb(lv_timer_t *t)
{
    (void)t;
    s_char_t += 0.10f;
    s_level = (float)somax_audio_level_0_100();
    if (s_page == SOMAX_PAGE_COMPANION) {
        draw_char();
        refresh_companion_labels();
    } else if (s_page == SOMAX_PAGE_SETTINGS) {
        refresh_settings();
    } else if (s_page == SOMAX_PAGE_DIAG) {
        refresh_diag();
    } else if (s_page == SOMAX_PAGE_TASKS) {
        char buf[512];
        if (!s_task_text[0]) {
            lv_label_set_text(s_task_list_lbl, "No background tasks yet.");
        } else {
            snprintf(buf, sizeof(buf), "[%s] %s\n%s\npending=%d",
                     somax_task_status_str(s_task_st), s_task_text,
                     s_task_st == SOMAX_TASK_NEEDS_USER ? "Needs you on the Mac" : "",
                     s_task_pending);
            lv_label_set_text(s_task_list_lbl, buf);
        }
    }
}

esp_err_t somax_ui_start(void)
{
    bsp_display_cfg_t disp_cfg = {
        .lvgl_port_cfg = ESP_LVGL_PORT_INIT_CONFIG(),
        .buffer_size = BSP_LCD_H_RES * 80,
        .double_buffer = true,
        .flags = {
            .buff_dma = false,
            .buff_spiram = true,
            .sw_rotate = false,
        },
    };
    disp_cfg.lvgl_port_cfg.task_affinity = 1;
    disp_cfg.lvgl_port_cfg.timer_period_ms = 10;
    lv_display_t *disp = bsp_display_start_with_config(&disp_cfg);
    if (!disp) return ESP_FAIL;
    s_touch = bsp_display_get_input_dev();
    esp_err_t bl = bsp_display_backlight_on();
    bringup_state_set_backlight((int)BSP_LCD_BACKLIGHT, bl);

    bringup_input_set_led_rgb(0x140824, "Purple (Ready)");

    if (!bsp_display_lock(2000)) return ESP_ERR_TIMEOUT;

    lv_obj_t *scr = lv_scr_act();
    lv_obj_set_style_bg_color(scr, lv_color_hex(COL_BG), 0);
    lv_obj_clear_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    for (int i = 0; i < SOMAX_PAGE_COUNT; i++) {
        s_pages[i] = lv_obj_create(scr);
        lv_obj_set_size(s_pages[i], 800, 480);
        lv_obj_set_pos(s_pages[i], 0, 0);
        lv_obj_set_style_bg_opa(s_pages[i], LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(s_pages[i], 0, 0);
        lv_obj_set_style_pad_all(s_pages[i], 0, 0);
        lv_obj_clear_flag(s_pages[i], LV_OBJ_FLAG_SCROLLABLE);
        if (i != 0) lv_obj_add_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
    }

    build_companion(s_pages[SOMAX_PAGE_COMPANION]);
    build_tasks(s_pages[SOMAX_PAGE_TASKS]);
    build_settings(s_pages[SOMAX_PAGE_SETTINGS]);
    build_diag(s_pages[SOMAX_PAGE_DIAG]);
    refresh_companion_labels();

    lv_timer_create(ui_timer_cb, 100, NULL);
    bsp_display_unlock();
    ESP_LOGI(TAG, "Companion UI ready (4 pages, D9 touch-no-barge-in)");
    return ESP_OK;
}

void somax_ui_set_page(somax_page_t page) { show_page(page); }
somax_page_t somax_ui_page(void) { return s_page; }

void somax_ui_on_net(const somax_net_info_t *info)
{
    if (info) s_net = *info;
    update_led();
}

void somax_ui_on_ws(const somax_ws_info_t *info)
{
    if (info) s_ws = *info;
    update_led();
}

void somax_ui_on_msg(const somax_msg_t *msg)
{
    if (!msg) return;
    switch (msg->type) {
    case SOMAX_MSG_HELLO_ACK:
    case SOMAX_MSG_UI_STATE:
        s_call = msg->state.call;
        s_muted = msg->state.muted;
        s_char_st = call_to_char(s_call);
        s_in_call = (s_call != SOMAX_CALL_IDLE && s_call != SOMAX_CALL_ENDED);
        somax_audio_set_call_active(s_in_call);
        somax_audio_set_muted(s_muted);
        somax_audio_set_playing(s_call == SOMAX_CALL_RESPONDING);
        if (msg->state.reconnecting) s_char_st = CHAR_ERROR;
        break;
    case SOMAX_MSG_UI_USER_TRANSCRIPT:
        snprintf(s_user_text, sizeof(s_user_text), "%s", msg->transcript.text);
        break;
    case SOMAX_MSG_UI_ASSISTANT_CAPTION: {
        static char last_resp[48];
        if (msg->caption.response_id[0] && strcmp(last_resp, msg->caption.response_id) != 0) {
            snprintf(last_resp, sizeof(last_resp), "%s", msg->caption.response_id);
            s_asst_text[0] = 0;
        }
        if (msg->caption.delta[0]) {
            size_t n = strlen(s_asst_text);
            snprintf(s_asst_text + n, sizeof(s_asst_text) - n, "%s", msg->caption.delta);
        }
        break;
    }
    case SOMAX_MSG_UI_TASK:
        snprintf(s_task_text, sizeof(s_task_text), "%s", msg->task.text);
        s_task_st = msg->task.status;
        s_task_pending = msg->task.pending;
        break;
    case SOMAX_MSG_UI_RESULT:
        snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->result_summary);
        break;
    case SOMAX_MSG_UI_ERROR:
        s_char_st = CHAR_ERROR;
        snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->notice.message);
        break;
    case SOMAX_MSG_UI_NOTICE:
        snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->notice.message);
        break;
    case SOMAX_MSG_AUDIO_FLUSH:
        somax_audio_flush(msg->flush_response_id_hash);
        break;
    default:
        break;
    }
    update_led();
}

void somax_ui_on_button(int bsp_btn_id, bool long_press)
{
    /* D5: MODE start/end, SET page/mute, VOL-/+ volume */
    switch (bsp_btn_id) {
    case BSP_BUTTON_MODE:
        if (long_press) end_chat();
        else if (s_in_call) toggle_mute();
        else start_chat();
        break;
    case BSP_BUTTON_SET:
        if (long_press) show_page(SOMAX_PAGE_SETTINGS);
        else show_page((somax_page_t)(((int)s_page + 1) % SOMAX_PAGE_COUNT));
        break;
    case BSP_BUTTON_VOLM:
    case BSP_BUTTON_VOLP: {
        somax_config_t cfg;
        somax_config_get(&cfg);
        int v = cfg.volume + (bsp_btn_id == BSP_BUTTON_VOLP ? 5 : -5);
        if (v < 0) v = 0;
        if (v > 100) v = 100;
        somax_config_set_volume((uint8_t)v);
        char *json = somax_json_volume(v);
        if (json) { somax_ws_send_text(json); free(json); }
        break;
    }
    default:
        break;
    }
}

void somax_ui_tick(void) {}

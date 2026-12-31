#include "lulu_ui.h"
#include "lulu_fonts.h"
#include "lulu_cam.h"
#include "lulu_csi.h"
#include "floorplan_map_img.h"
#include "miniz.h"
#include "lulu_net.h"
#include "esp_http_client.h"
#include "esp_heap_caps.h"
#include "bringup_state.h"
#include "bringup_input.h"
#include "lulu_config.h"
#include "lulu_provisioning.h"
#include "lulu_ws.h"
#include "lulu_audio.h"
#include "sdkconfig.h"
#include "ui/lulu_ui_character.h"
#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
#include "ui/characters/shiba/shiba_mouth_overlays.h"
/* Extra short clips live in the shiba pack; classic lulu_clips.h (via player.h) only declares 01-04. */
extern const lulu_clip_t lulu_clip_05_comfort;
extern const lulu_clip_t lulu_clip_06_pleased;
extern const lulu_clip_t lulu_clip_07_think;
#endif
#if LULU_UI_CHAR_IS_CHRISTMAS
#include "ui/characters/lulu_christmas/xmas_tree_img.h"
#endif

#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include "esp_timer.h"
#include "esp_random.h"
#include "bsp/esp32_s31_korvo_1.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const char *TAG = "lulu_ui";

/* Approved ui-sim soft lavender companion palette (NO soft shadows -> zero WDT) */
#define COL_BG          0xF7F6FC
#define COL_TITLE       0x3D3A5C
#define COL_TEXT        0x504D6D
#define COL_MUTED       0x8A86B8
#define COL_BORDER      0xE6E2F5
#define COL_CARD        0xFFFFFF
#define COL_LISTEN      0x3ECF8E
#define COL_SPEAK       0x3DBDCF
#define COL_WORK        0x8B6CF0
#define COL_END         0xE84545
#define COL_IDLE_BTN    0x56C596
#define COL_ACCENT      0x6F8AF6
#define COL_PILL_SOFT   0xEFEAFF
#define COL_PILL_GRAY   0xEEEDF7
#define COL_BEAR        0xC9B6F2
#define COL_BEAR_LIGHT  0xDDD0FA
#define COL_BEAR_DARK   0xA88DE0
#define COL_BELLY       0xE8F4FF
#define COL_PINK        0xF5B6C8
#define COL_STAR        0xFFD166

#if LULU_UI_CHAR_IS_LULU
/* Approved 3D Soma theme: warm oat-cream canvas, espresso text, tangerine accents */
#undef COL_BG
#undef COL_TITLE
#undef COL_TEXT
#undef COL_MUTED
#undef COL_BORDER
#undef COL_CARD
#undef COL_WORK
#undef COL_END
#undef COL_IDLE_BTN
#undef COL_ACCENT
#undef COL_PILL_SOFT
#undef COL_PILL_GRAY
#define COL_BG          0xFBF6EC
#define COL_TITLE       0x4A3728
#define COL_TEXT        0x4A3728
#define COL_MUTED       0x9A8470
#define COL_BORDER      0xEADFCC
#define COL_CARD        0xFFFDF8
#define COL_WORK        0xC0702A
#define COL_END         0xC9603F
#define COL_IDLE_BTN    0xF39237
#define COL_ACCENT      0xB8702A
#define COL_PILL_SOFT   0xFFF4E3
#define COL_PILL_GRAY   0xF1E8DA
#define COL_TANG        0xF39237
#define COL_TANG_DEEP   0xD9761F
#define COL_MATCHA      0x6EA86B
#define COL_NAV_ON      0xF6EBDD
#define COL_TAG_YOU     0x8A6A4E
#if LULU_UI_CHAR_IS_CHRISTMAS
/* Approved Christmas Soma theme: warm cream #FBF6EC, berry red #C94A38, pine green #2F5D46, warm gold #D8A24A */
#undef COL_WORK
#undef COL_END
#undef COL_IDLE_BTN
#undef COL_ACCENT
#undef COL_PILL_SOFT
#undef COL_TANG
#undef COL_TANG_DEEP
#undef COL_MATCHA
#undef COL_NAV_ON
#define COL_WORK        0xC94A38
#define COL_END         0xC94A38
#define COL_IDLE_BTN    0xC94A38
#define COL_ACCENT      0xC94A38
#define COL_PILL_SOFT   0xFBE9E5
#define COL_TANG        0xC94A38
#define COL_TANG_DEEP   0xA83828
#define COL_MATCHA      0x2F5D46
#define COL_NAV_ON      0xE5EFE9
#define COL_XMAS_BERRY  0xC94A38
#define COL_XMAS_PINE   0x2F5D46
#define COL_XMAS_GOLD   0xD8A24A
#endif
#endif

#define CHAR_SIZE 204
#define HIT_H     54
#define HIST_MAX  8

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

typedef struct {
    bool is_user;
    char text[160];
} hist_entry_t;

static lv_indev_t *s_touch;
static lv_obj_t *s_pages[LULU_PAGE_COUNT];
static lulu_page_t s_page = LULU_PAGE_COMPANION;

static lv_obj_t *s_status_dot;
static lv_obj_t *s_status_lbl;
static lv_obj_t *s_net_lbl;
static lv_obj_t *s_hero_title;
static lv_obj_t *s_hero_sub;
static lv_obj_t *s_task_pill;
static lv_obj_t *s_task_pill_lbl;
static lv_obj_t *s_user_cap;
static lv_obj_t *s_asst_cap;
static lv_obj_t *s_btn_start;
static lv_obj_t *s_btn_end;
static lv_obj_t *s_btn_mute;
static lv_obj_t *s_btn_mute_lbl;

/* Inline camera toggle & preview box below Wi-Fi */
static lv_obj_t *s_btn_cam;
static lv_obj_t *s_btn_cam_lbl;
static lv_obj_t *s_cam_box;
static lv_obj_t *s_cam_img;
static lv_obj_t *s_cam_status_lbl;
static uint16_t *s_cam_disp_buf;
static lv_image_dsc_t s_cam_img_dsc;
static uint32_t s_cam_last_seq;
static volatile int s_cam_test_ticks; /* >0 during cam_test cue */

/* Camera state as the screen should show it: a silent one-shot snapshot (vision watch)
 * must not pop up the preview box, change the layout or freeze the character animation. */
static bool cam_ui_visible(void)
{
    return lulu_cam_is_enabled() && !lulu_cam_is_silent_capture();
}

static void notify_camera_state(void)
{
    char *json = lulu_json_camera_state(lulu_cam_is_enabled());
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
}

static int s_reply_idle_ticks; /* 100ms ticks in CHAR_REPLY with no audio playing */
/* Bounded FIFO for gateway device.control commands. The websocket task pushes,
 * the LVGL timer pops; s_ctrl_mux keeps a command from being read half-written.
 * When full, the newest command is dropped so earlier ones keep their order. */
#define CTRL_QUEUE_LEN 4
typedef struct {
    char action[24];
    int volume;
    char page[24];
    char req_id[48];
    bool keep_on;
    bool enabled;
    bool has_enabled;
    char ann_mode[16];
} ctrl_cmd_t;
static ctrl_cmd_t s_ctrl_q[CTRL_QUEUE_LEN];
static uint8_t s_ctrl_head;
static uint8_t s_ctrl_count;
static portMUX_TYPE s_ctrl_mux = portMUX_INITIALIZER_UNLOCKED;

static lv_obj_t *s_task_list_lbl;
static lv_obj_t *s_settings_lbl;
static lv_obj_t *s_audio_lbl;
static lv_obj_t *s_vol_slider;
static lv_obj_t *s_pair_lbl;
static lv_obj_t *s_diag_lbls[6];
static lv_obj_t *s_diag_bars[2];
static lv_obj_t *s_touch_dot;

#if LULU_UI_CHAR_IS_LULU
static lv_obj_t *s_lulu_img;
#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
static lv_obj_t *s_mouth_img;
static uint8_t s_mouth_level;
#endif
static lv_obj_t *s_prov_banner;
static lv_obj_t *s_prov_banner_lbl;
static lv_obj_t *s_btn_reprov;
static lv_obj_t *s_brand;
static lv_obj_t *s_nav_items[4];
static lv_obj_t *s_status_chip;
static lv_obj_t *s_net_chip;
static lv_obj_t *s_u_tag;
static lv_obj_t *s_a_tag;
static lv_obj_t *s_dock;
static bool s_lulu_cam_layout;
static bool s_lulu_cam_layout_valid;

/* 24fps Continuous JPEG Clip Director state */
static const lulu_clip_t *s_lulu_active_clip;
static uint16_t s_lulu_clip_frame;
static int64_t s_lulu_clip_start_us;
static uint32_t s_lulu_clip_swaps;
#if LULU_UI_CHAR_IS_CHRISTMAS
static lv_obj_t *s_xmas_wave;
static lv_obj_t *s_xmas_bars[9];
static uint32_t s_xmas_wave_tick;
/* Mini 3D Christmas tree on the right of the home screen; hidden while the camera preview is on */
static lv_obj_t *s_xmas_tree;
static int64_t s_xmas_tree_bounce_ms;
static int32_t s_xmas_tree_last_dy;
#endif
static bool s_lulu_fps_logged;
static int64_t s_lulu_next_act_ms;
static uint8_t s_lulu_last_act = 0xFF;
static bool s_lulu_touch_playing;
static int64_t s_lulu_micro_until_ms;
static int64_t s_lulu_micro_next_ms;
static uint8_t s_lulu_micro_kind;
static bool s_lulu_speak_active;

static uint8_t s_lulu_blink_phase;   /* 0=open, 1=blink1, 2=gap, 3=blink2 */
static int64_t s_lulu_blink_ms;

static bool s_lulu_nod_on;
static int64_t s_lulu_nod_ms;

static bool s_lulu_think_ponder;
static int64_t s_lulu_think_ms;
#endif
#if !LULU_UI_CHAR_IS_LULU
static lv_obj_t *s_char_canvas;
#endif
#if !LULU_UI_CHAR_IS_LULU
static lv_draw_buf_t *s_char_buf;
#endif
static char_state_t s_char_st = CHAR_IDLE;
static float s_char_t;
static float s_level;
static bool s_in_call;
static bool s_muted;
static bool s_dnd;
static lv_obj_t *s_btn_dnd;
static lv_obj_t *s_btn_dnd_lbl;
static bool s_prev_touch;
static char s_user_text[256];
static char s_asst_text[320];
static char s_task_text[192];
static char s_worker_name[48] = "Soma Worker";
static lulu_task_status_t s_task_st = LULU_TASK_QUEUED;
static int s_task_pending;
static lulu_call_state_t s_call = LULU_CALL_IDLE;
static lulu_net_info_t s_net;
static lulu_ws_info_t s_ws;
static lv_obj_t *s_btn_spk;
static lv_obj_t *s_btn_spk_lbl;
static lv_obj_t *s_btn_quiet;
static lv_obj_t *s_btn_quiet_lbl;
static lv_obj_t *s_btn_settings_dnd;
static lv_obj_t *s_btn_settings_dnd_lbl;

static hist_entry_t s_hist[HIST_MAX];
static int s_hist_count;


/* ---------- task tab: structured background-task results ---------- */
#define TASK_VIEW_MAX 4

typedef struct {
    char id[48];
    char title[160];
    char progress[96];
    char result[640];
    lulu_task_status_t status;
    bool finished_result;
} task_view_t;

static task_view_t s_tasks[TASK_VIEW_MAX];
static int s_tasks_n;

static task_view_t *task_view_find(const char *id)
{
    if (!id || !id[0]) return NULL;
    for (int i = 0; i < s_tasks_n; i++) {
        if (strcmp(s_tasks[i].id, id) == 0) return &s_tasks[i];
    }
    return NULL;
}

static task_view_t *task_view_upsert(const char *id)
{
    task_view_t *t = task_view_find(id);
    if (t) return t;
    if (s_tasks_n >= TASK_VIEW_MAX) {
        memmove(&s_tasks[0], &s_tasks[1], sizeof(task_view_t) * (TASK_VIEW_MAX - 1));
        s_tasks_n = TASK_VIEW_MAX - 1;
    }
    t = &s_tasks[s_tasks_n++];
    memset(t, 0, sizeof(*t));
    snprintf(t->id, sizeof(t->id), "%s", id && id[0] ? id : "?");
    return t;
}

static void task_view_apply_task(const lulu_ui_task_t *task)
{
    if (!task) return;
    const char *id = task->task_id[0] ? task->task_id : task->text;
    if (!id[0]) return;
    task_view_t *t = task_view_upsert(id);
    if (task->text[0]) snprintf(t->title, sizeof(t->title), "%s", task->text);
    snprintf(t->progress, sizeof(t->progress), "%s", task->progress);
    t->status = task->status;
}

/* Replayed ui.result after reconnect must not duplicate the chat-history line. */
static char s_result_hist_ids[TASK_VIEW_MAX][48];
static int s_result_hist_n;

static bool result_history_seen(const char *id)
{
    if (!id || !id[0]) return false;
    for (int i = 0; i < s_result_hist_n; i++) {
        if (strcmp(s_result_hist_ids[i], id) == 0) return true;
    }
    if (s_result_hist_n >= TASK_VIEW_MAX) {
        memmove(s_result_hist_ids[0], s_result_hist_ids[1], sizeof(s_result_hist_ids[0]) * (TASK_VIEW_MAX - 1));
        s_result_hist_n = TASK_VIEW_MAX - 1;
    }
    snprintf(s_result_hist_ids[s_result_hist_n++], sizeof(s_result_hist_ids[0]), "%s", id);
    return false;
}

static void task_view_apply_result(const char *id, const char *summary, const char *detail)
{
    const char *body = (detail && detail[0]) ? detail : summary;
    if (!body || !body[0]) return;
    task_view_t *t = NULL;
    if (id && id[0]) {
        t = task_view_upsert(id);
    } else if (s_tasks_n > 0) {
        t = &s_tasks[s_tasks_n - 1];
    } else {
        t = task_view_upsert("?");
    }
    snprintf(t->result, sizeof(t->result), "%s", body);
    t->finished_result = true;
}

static void push_history(bool is_user, const char *text)
{
    if (!text || !text[0]) return;
    if (s_hist_count > 0 && s_hist[s_hist_count - 1].is_user == is_user &&
        strcmp(s_hist[s_hist_count - 1].text, text) == 0) {
        return;
    }
    if (s_hist_count >= HIST_MAX) {
        memmove(&s_hist[0], &s_hist[1], sizeof(hist_entry_t) * (HIST_MAX - 1));
        s_hist_count = HIST_MAX - 1;
    }
    s_hist[s_hist_count].is_user = is_user;
    snprintf(s_hist[s_hist_count].text, sizeof(s_hist[s_hist_count].text), "%s", text);
    s_hist_count++;
}

static void set_label_if_changed(lv_obj_t *lbl, const char *txt)
{
    if (!lbl || !txt) return;
    const char *cur = lv_label_get_text(lbl);
    if (cur && strcmp(cur, txt) == 0) return;
    lv_label_set_text(lbl, txt);
}

#if LULU_UI_CHAR_IS_LULU
/* LVGL 9 re-invalidates an object on every lv_obj_set_style_* call, even when the
 * value is unchanged. The UI timer runs every 100 ms, so only write a style when
 * it actually differs; otherwise the screen is redrawn 10x per second. */
static bool same_rgb(lv_color_t a, uint32_t hex)
{
    lv_color_t b = lv_color_hex(hex);
    return a.red == b.red && a.green == b.green && a.blue == b.blue;
}
static void set_bg_color_if_changed(lv_obj_t *o, uint32_t hex)
{
    if (o && !same_rgb(lv_obj_get_style_bg_color(o, LV_PART_MAIN), hex))
        lv_obj_set_style_bg_color(o, lv_color_hex(hex), 0);
}
static void set_text_color_if_changed(lv_obj_t *o, uint32_t hex)
{
    if (o && !same_rgb(lv_obj_get_style_text_color(o, LV_PART_MAIN), hex))
        lv_obj_set_style_text_color(o, lv_color_hex(hex), 0);
}
static void set_border_color_if_changed(lv_obj_t *o, uint32_t hex)
{
    if (o && !same_rgb(lv_obj_get_style_border_color(o, LV_PART_MAIN), hex))
        lv_obj_set_style_border_color(o, lv_color_hex(hex), 0);
}
#endif

static void style_card(lv_obj_t *o)
{
    lv_obj_set_style_bg_color(o, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(o, 18, 0);
    lv_obj_set_style_border_width(o, 1, 0);
    lv_obj_set_style_border_color(o, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_shadow_width(o, 0, 0);
    lv_obj_set_style_pad_all(o, 12, 0);
    lv_obj_clear_flag(o, LV_OBJ_FLAG_SCROLLABLE);
}

static lv_obj_t *make_pill_btn(lv_obj_t *parent, const char *txt, uint32_t bg, uint32_t fg,
                               int w, int h, lv_event_cb_t cb, void *ud)
{
    lv_obj_t *b = lv_button_create(parent);
    lv_obj_set_size(b, w, h);
    lv_obj_set_style_radius(b, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(b, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(b, 0, 0);
    lv_obj_set_style_shadow_width(b, 0, 0);
    lv_obj_add_event_cb(b, cb, LV_EVENT_CLICKED, ud);
    lv_obj_t *l = lv_label_create(b);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, h <= 38 ? lulu_font_14 : lulu_font_18, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(fg), 0);
    lv_obj_center(l);
    return b;
}

static char_state_t call_to_char(lulu_call_state_t c)
{
    switch (c) {
    case LULU_CALL_CONNECTING:    return CHAR_READY;
    case LULU_CALL_LISTENING:     return CHAR_LISTEN;
    case LULU_CALL_USER_SPEAKING: return CHAR_USER;
    case LULU_CALL_RESPONDING:    return CHAR_REPLY;
    case LULU_CALL_ENDED:         return CHAR_ENDED;
    default:                       return CHAR_IDLE;
    }
}

#if !LULU_UI_CHAR_IS_LULU
static uint32_t status_color(void)
{
    if (s_char_st == CHAR_ERROR) return COL_END;
    if (s_char_st == CHAR_REPLY) return COL_SPEAK;
    if (s_task_pending > 0 && s_in_call) return COL_WORK;
    switch (s_call) {
    case LULU_CALL_CONNECTING:    return COL_ACCENT;
    case LULU_CALL_LISTENING:     return COL_LISTEN;
    case LULU_CALL_USER_SPEAKING: return COL_LISTEN;
    case LULU_CALL_RESPONDING:    return COL_SPEAK;
    case LULU_CALL_ENDED:         return COL_MUTED;
    default:                       return COL_ACCENT;
    }
}

#endif

static const char *status_text(void)
{
    if (s_ws.state == LULU_WS_PAIRING) return "等待配对";
    if (s_char_st == CHAR_ERROR) return "出错了";
    if (s_muted && s_in_call) return "已闭麦";
    if (s_char_st == CHAR_REPLY) return "在回答";
    if (s_task_pending > 0 && s_in_call) return "在忙";
    switch (s_call) {
    case LULU_CALL_CONNECTING:    return "准备中";
    case LULU_CALL_LISTENING:     return "在听";
    case LULU_CALL_USER_SPEAKING: return "你在说";
    case LULU_CALL_RESPONDING:    return "在回答";
    case LULU_CALL_ENDED:         return "聊完啦";
    default:                       return "待机";
    }
}

static int s_local_hour = -1;          /* from gateway ui.mood.hour; -1 = unknown (no clock on board) */

static void update_led(void)
{
    uint32_t rgb = 0x0C0516;
    const char *name = "Purple (Idle)";
    lulu_config_t led_cfg;
    lulu_config_get(&led_cfg);
    bool quiet_night = led_cfg.quiet_hours_enabled && (s_local_hour >= 23 || (s_local_hour >= 0 && s_local_hour < 7));
    if (s_dnd) { rgb = 0x000000; name = "Off (DND)"; }
    else if (s_char_st == CHAR_ERROR) { rgb = 0x240606; name = "Red (Error)"; }
    else if (s_net.state != LULU_NET_GOT_IP) { rgb = 0x040E22; name = "Blue (Wi-Fi)"; }
    else if (s_ws.state == LULU_WS_PAIRING) { rgb = 0x1E1200; name = "Amber (Pair)"; }
    else if (s_ws.state != LULU_WS_READY) { rgb = 0x0B0B24; name = "Indigo (GW)"; }
    else if (s_muted && s_in_call) { rgb = 0x1A0E02; name = "Amber (Muted)"; }
    else if (s_call == LULU_CALL_USER_SPEAKING) { rgb = 0x062C1A; name = "Mint (User)"; }
    else if (s_call == LULU_CALL_LISTENING) { rgb = 0x031E12; name = "Green (Listen)"; }
    else if (s_char_st == CHAR_REPLY || s_call == LULU_CALL_RESPONDING) {
        if (!s_in_call) { rgb = 0x041A20; name = "Teal (Announce)"; }
        else { rgb = 0x042028; name = "Cyan (Speak)"; }
    }
    else if (s_task_pending > 0 || s_char_st == CHAR_WORK) { rgb = 0x160A28; name = "Violet (Work)"; }
    else if (quiet_night) { rgb = 0x000000; name = "Off (Night)"; }
    bringup_input_set_led_rgb(rgb, name);
}

#if LULU_UI_CHAR_IS_LULU
static void lulu_apply_layout(bool cam);
static void lulu_fit_chips(void);
static void lulu_tap_fx_tick(int64_t now_ms);
#endif

#if LULU_UI_CHAR_IS_LULU
static uint32_t lulu_rand_range(uint32_t lo, uint32_t hi)
{
    if (hi <= lo) return lo;
    return lo + (esp_random() % (hi - lo + 1U));
}

static void lulu_begin_clip(const lulu_clip_t *clip, int64_t now_us)
{
    s_lulu_active_clip = clip;
    s_lulu_clip_frame = 0;
    s_lulu_clip_start_us = now_us;
    s_lulu_clip_swaps = 0;
    lulu_player_request(clip, 0);
}

static volatile bool s_lulu_mood_clip_pending;

static void lulu_start_random_idle_clip(int64_t now_us)
{
    static const lulu_clip_t *const idle_clips[3] = {
        &lulu_clip_01_scratch_head,
        &lulu_clip_02_yawn_stretch,
        &lulu_clip_03_look_around,
    };
    uint8_t act = (uint8_t)(esp_random() % 3U);
    if (act == s_lulu_last_act) act = (uint8_t)((act + 1U + (esp_random() % 2U)) % 3U);
    s_lulu_last_act = act;
    lulu_begin_clip(idle_clips[act], now_us);
}

static void __attribute__((unused)) lulu_trigger_touch_react(void)
{
    static const lulu_clip_t *const touch_clips[4] = {
        &lulu_clip_01_scratch_head,
        &lulu_clip_02_yawn_stretch,
        &lulu_clip_03_look_around,
        &lulu_clip_04_happy_speak,
    };
    uint8_t act = (uint8_t)(esp_random() % 4U);
    if (act == s_lulu_last_act) act = (uint8_t)((act + 1U) % 4U);
    s_lulu_last_act = act;
    s_lulu_touch_playing = true;
    lulu_begin_clip(touch_clips[act], esp_timer_get_time());
}

static bool lulu_tick_blink(int64_t now_ms)
{
    if (s_lulu_blink_ms == 0) {
        s_lulu_blink_phase = 0;
        s_lulu_blink_ms = now_ms + (int64_t)lulu_rand_range(2200, 4800);
        return false;
    }
    if (now_ms >= s_lulu_blink_ms) {
        if (s_lulu_blink_phase == 0) {
            bool dbl = (esp_random() % 100U) < 20U;
            s_lulu_blink_phase = dbl ? 1 : 3;
            s_lulu_blink_ms = now_ms + (int64_t)(dbl ? 120 : lulu_rand_range(130, 180));
        } else if (s_lulu_blink_phase == 1) {
            s_lulu_blink_phase = 2;
            s_lulu_blink_ms = now_ms + 110;
        } else if (s_lulu_blink_phase == 2) {
            s_lulu_blink_phase = 3;
            s_lulu_blink_ms = now_ms + 120;
        } else {
            s_lulu_blink_phase = 0;
            s_lulu_blink_ms = now_ms + (int64_t)lulu_rand_range(2200, 5500);
        }
    }
    return (s_lulu_blink_phase == 1 || s_lulu_blink_phase == 3);
}

/* Context for person-like reactions (tap context + expression from ui.mood) */
static int64_t s_chat_ended_ms = 0;    /* when the last chat ended; 0 = none */
static lulu_call_state_t s_prev_call_for_end = LULU_CALL_IDLE;
static uint8_t s_mood = 0;             /* 0 none, 1 happy, 2 curious, 3 sleepy, 4 comfort, 5 pleased */
static int64_t s_mood_until_ms = 0;
#define LULU_MOOD_HOLD_MS 20000
#define LULU_JUST_ENDED_MS 90000

static void lulu_note_call_transition(lulu_call_state_t next)
{
    if (next == LULU_CALL_ENDED && s_prev_call_for_end != LULU_CALL_ENDED) {
        s_chat_ended_ms = esp_timer_get_time() / 1000;
        if (s_chat_ended_ms == 0) s_chat_ended_ms = 1;
    } else if (next != LULU_CALL_ENDED && next != LULU_CALL_IDLE) {
        s_chat_ended_ms = 0; /* a new chat started */
    }
    s_prev_call_for_end = next;
}

static bool lulu_is_late(void)
{
    return s_local_hour >= 0 && (s_local_hour >= 22 || s_local_hour < 7);
}

static bool lulu_chat_just_ended(int64_t now_ms)
{
    return s_chat_ended_ms != 0 && (now_ms - s_chat_ended_ms) < LULU_JUST_ENDED_MS;
}

static bool lulu_mood_active(int64_t now_ms)
{
    return s_mood != 0 && now_ms < s_mood_until_ms;
}

static void lulu_start_scene_idle_clip(int64_t now_us, int64_t now_ms)
{
    if (lulu_mood_active(now_ms)) {
        if (s_mood == 3) { /* sleepy */
            lulu_begin_clip(&lulu_clip_02_yawn_stretch, now_us);
            return;
        }
        if (s_mood == 4) { /* comfort: soft lean / smile, not yawn */
            lulu_begin_clip(&lulu_clip_05_comfort, now_us);
            return;
        }
        if (s_mood == 2) { /* curious */
            lulu_begin_clip(&lulu_clip_03_look_around, now_us);
            return;
        }
        if (s_mood == 5) { /* pleased: squint/nod, not speaking loop */
            lulu_begin_clip(&lulu_clip_06_pleased, now_us);
            return;
        }
        if (s_mood == 1) { /* happy */
            lulu_begin_clip(&lulu_clip_04_happy_speak, now_us);
            return;
        }
    }
    if (lulu_is_late()) {
        lulu_begin_clip(&lulu_clip_02_yawn_stretch, now_us);
        return;
    }
    lulu_start_random_idle_clip(now_us);
}

#if LULU_UI_CHAR_IS_CHRISTMAS
/*
 * Mouth openness of each frame of the Christmas speaking clip (xmas_04_happy_wave),
 * measured from the dark mouth pixels: 0 = closed smile, 1 = small, 2 = open, 3 = wide open.
 * Frames 19-23 and 51-53 are closed; e.g. 9-13, 27-30, 36-40 and 57-64 are wide open.
 */
static const uint8_t __attribute__((unused)) s_xmas_mouth_open[73] = {
    2, 2, 1, 1, 1, 1, 1, 2, 3, 3, 3, 3, 3, 3, 2, 2, 1, 1, 1, 0, 0, 0, 0, 0,
    1, 2, 3, 3, 3, 3, 3, 2, 1, 1, 1, 2, 3, 3, 3, 3, 3, 2, 2, 2, 1, 1, 1, 1,
    1, 1, 1, 0, 0, 0, 1, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2
};

/* Speaking playback is strictly sequential: show the time-based frame as is.
 * (The old version picked a "mouth match" within the next 6 frames, which jumped
 * backward when the level fluctuated and made the wave jitter.) The clip itself
 * opens and closes the mouth as it plays, so the motion stays smooth. */
static uint16_t lulu_mouth_frame_for_level(uint16_t f, uint8_t lvl)
{
    (void)lvl;
    return f;
}
#endif

/* Expression from ui.mood, using only existing static frames. Returns true if it drew. */
static bool lulu_mood_draw_idle(int64_t now_ms)
{
    if (!lulu_mood_active(now_ms)) return false;
    bool blink = lulu_tick_blink(now_ms);
    uint16_t st;
#if LULU_UI_CHAR_IS_CHRISTMAS
    if (s_mood == 1 || s_mood == 5) {
        st = blink ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_IDLE_NEUTRAL;   /* happy / pleased */
#else
    if (s_mood == 1 || s_mood == 5) {
        st = blink ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_LISTEN_SMILE;   /* happy / pleased */
#endif
    } else if (s_mood == 2) {
        st = blink ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_THINK_PONDER;   /* curious */
    } else if (s_mood == 4) {
        st = blink ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_LISTEN_SMILE;   /* comfort */
    } else {
        st = blink ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_IDLE_NEUTRAL;   /* sleepy */
    }
    lulu_player_request(&lulu_clip_statics, st);
    return true;
}


#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
static void lulu_mouth_sync_to_playback(void)
{
    if (!s_mouth_img || !s_lulu_img) return;
    if (!lulu_audio_is_speaking()) {
        lv_obj_add_flag(s_mouth_img, LV_OBJ_FLAG_HIDDEN);
        s_mouth_level = 0;
        return;
    }
    uint8_t lvl = lulu_audio_get_play_level();
    uint8_t idx;
    if (lvl < 18) idx = SHIBA_MOUTH_CLOSED;
    else if (lvl < 70) idx = SHIBA_MOUTH_SLIGHT;
    else if (lvl < 150) idx = SHIBA_MOUTH_OPEN;
    else idx = SHIBA_MOUTH_WIDE;
    if (idx != s_mouth_level) {
        s_mouth_level = idx;
        lv_image_set_src(s_mouth_img, shiba_mouth_overlays[idx]);
    }
    lv_coord_t x = lv_obj_get_x(s_lulu_img) + SHIBA_MOUTH_ROI_X;
    lv_coord_t y = lv_obj_get_y(s_lulu_img) + SHIBA_MOUTH_ROI_Y;
    int32_t scale = lv_image_get_scale(s_lulu_img);
    if (scale != 256 && scale > 0) {
        x = lv_obj_get_x(s_lulu_img) + (SHIBA_MOUTH_ROI_X * scale) / 256;
        y = lv_obj_get_y(s_lulu_img) + (SHIBA_MOUTH_ROI_Y * scale) / 256;
        lv_image_set_scale(s_mouth_img, scale);
    } else {
        lv_image_set_scale(s_mouth_img, 256);
    }
    lv_obj_set_pos(s_mouth_img, x, y);
    lv_obj_clear_flag(s_mouth_img, LV_OBJ_FLAG_HIDDEN);
}
#endif

static void lulu_anim_timer_cb(lv_timer_t *t)
{
    (void)t;
    lulu_tap_fx_tick(esp_timer_get_time() / 1000);
    lulu_net_info_t neti;
    lulu_net_get(&neti);
    lulu_provisioning_poll_boot_gate(neti.state == LULU_NET_GOT_IP);
    if (s_prov_banner && s_prov_banner_lbl) {
        if (lulu_provisioning_is_active()) {
            char buf[96];
            snprintf(buf, sizeof(buf), "配网热点 %s · 手机打开 192.168.4.1",
                     lulu_provisioning_ap_ssid());
            set_label_if_changed(s_prov_banner_lbl, buf);
            lv_obj_clear_flag(s_prov_banner, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_prov_banner, LV_OBJ_FLAG_HIDDEN);
        }
    }
#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
    if (s_lulu_img) lulu_mouth_sync_to_playback();
#endif
    if (!s_lulu_img || s_page != LULU_PAGE_COMPANION) return;

    /* Swap in any newly decoded PSRAM RGB565 frame from CPU0 decode task */
    const lv_image_dsc_t *ready = lulu_player_poll_ready();
    if (ready) {
        lv_image_set_src(s_lulu_img, ready);
        if (s_lulu_active_clip) s_lulu_clip_swaps++;
    }

    int64_t now_us = esp_timer_get_time();
    int64_t now_ms = now_us / 1000;

    /* Camera preview owns CPU0: keep character on cheap static frames (blink/smile)
     * so JPEG clip decode does not starve the camera downscale/preview path. */
    if (cam_ui_visible()) {
        s_lulu_touch_playing = false;
        s_lulu_speak_active = false;
        s_lulu_active_clip = NULL;
        uint16_t st;
        if (s_char_st == CHAR_REPLY) {
            st = LULU_STATIC_LISTEN_SMILE;
        } else if (s_char_st == CHAR_LISTEN || s_char_st == CHAR_USER || (s_char_st == CHAR_READY && s_in_call)) {
            st = lulu_tick_blink(now_ms) ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_LISTEN_SMILE;
        } else if (s_char_st == CHAR_ERROR || s_char_st == CHAR_WORK || (s_task_pending > 0 && s_in_call)) {
            st = s_lulu_think_ponder ? LULU_STATIC_THINK_PONDER : LULU_STATIC_THINK_CHIN;
        } else {
            st = lulu_tick_blink(now_ms) ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_IDLE_NEUTRAL;
        }
        lulu_player_request(&lulu_clip_statics, st);
        return;
    }

    /* 1. Tap-triggered playful continuous clip (non-disruptive to calls) */
    if (s_lulu_touch_playing && s_lulu_active_clip) {
        int64_t elapsed_us = now_us - s_lulu_clip_start_us;
        uint32_t f = (uint32_t)((elapsed_us * (int64_t)s_lulu_active_clip->fps) / 1000000LL);
        if (f >= s_lulu_active_clip->frame_count) {
            /* Clip over: fall through so this same tick draws the right face
             * (mood expression, listening smile, ...) instead of flashing neutral. */
            s_lulu_touch_playing = false;
            s_lulu_active_clip = NULL;
            s_lulu_next_act_ms = now_ms + (int64_t)lulu_rand_range(2000, 4200);
        } else {
            s_lulu_clip_frame = (uint16_t)f;
            lulu_player_request(s_lulu_active_clip, s_lulu_clip_frame);
            return;
        }
    }

#if LULU_UI_CHAR_IS_CHRISTMAS
    if (s_xmas_wave) {
        if (s_char_st == CHAR_REPLY) {
            if (lv_obj_has_flag(s_xmas_wave, LV_OBJ_FLAG_HIDDEN)) {
                lv_obj_clear_flag(s_xmas_wave, LV_OBJ_FLAG_HIDDEN);
                if (s_task_pill) lv_obj_add_flag(s_task_pill, LV_OBJ_FLAG_HIDDEN);
            }
            s_xmas_wave_tick++;
            static const uint8_t base_h[9] = { 10, 18, 28, 36, 26, 34, 24, 16, 10 };
            for (int i = 0; i < 9; i++) {
                if (!s_xmas_bars[i]) continue;
                int ph = (int)((s_xmas_wave_tick * 3 + i * 5) & 31);
                int tri = (ph < 16) ? ph : (32 - ph); /* 0..16 */
                int h = (int)base_h[i] + ((tri - 8) * 14) / 16;
                if (h < 8) h = 8;
                if (h > 40) h = 40;
                lv_obj_set_height(s_xmas_bars[i], h);
                lv_obj_set_y(s_xmas_bars[i], (40 - h) / 2);
            }
        } else if (!lv_obj_has_flag(s_xmas_wave, LV_OBJ_FLAG_HIDDEN)) {
            lv_obj_add_flag(s_xmas_wave, LV_OBJ_FLAG_HIDDEN);
            if (s_task_pill) lv_obj_clear_flag(s_task_pill, LV_OBJ_FLAG_HIDDEN);
        }
    }
#endif
    /* 2. Speaking: continuous 24fps 04_happy_speak synced to playback audio */
    if (s_char_st == CHAR_REPLY) {
        uint8_t lvl = lulu_audio_get_play_level();
        if (!s_lulu_speak_active) {
            s_lulu_speak_active = true;
            lulu_begin_clip(&lulu_clip_04_happy_speak, now_us);
        }
        int64_t elapsed_us = now_us - s_lulu_clip_start_us;
        uint32_t f = (uint32_t)((elapsed_us * (int64_t)lulu_clip_04_happy_speak.fps) / 1000000LL);
        /* Loop the whole clip: last frame -> frame 0 is seamless (both neutral), unlike 60 -> 12.
         * Rebase the start time on each wrap so the end-of-speech tail still plays out. */
        if (lulu_clip_04_happy_speak.frame_count > 0 && f >= lulu_clip_04_happy_speak.frame_count) {
            uint32_t n = lulu_clip_04_happy_speak.frame_count;
            uint32_t wraps = f / n;
            int64_t loop_us = ((int64_t)n * 1000000LL) / (int64_t)lulu_clip_04_happy_speak.fps;
            s_lulu_clip_start_us += (int64_t)wraps * loop_us;
            f %= n;
        }
        s_lulu_clip_frame = (uint16_t)f;
#if LULU_UI_CHAR_IS_CHRISTMAS
        {
            uint16_t shown = lulu_mouth_frame_for_level((uint16_t)f, lvl);
            s_lulu_clip_frame = shown;
            lulu_player_request(&lulu_clip_04_happy_speak, shown);
        }
#elif defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
        /* Shiba lip-sync: stable face + small mouth overlay driven by playback RMS. */
        (void)lvl;
        (void)f;
        lulu_player_request(&lulu_clip_statics, LULU_STATIC_LISTEN_SMILE);
#else
        lulu_player_request(&lulu_clip_04_happy_speak, s_lulu_clip_frame);
#endif
        return;
    } else if (s_lulu_speak_active) {
        /* Finish 04_happy_speak smoothly back to neutral frame 72 */
        int64_t elapsed_us = now_us - s_lulu_clip_start_us;
        uint32_t f = (uint32_t)((elapsed_us * (int64_t)lulu_clip_04_happy_speak.fps) / 1000000LL);
        if (f < lulu_clip_04_happy_speak.frame_count) {
            lulu_player_request(&lulu_clip_04_happy_speak, (uint16_t)f);
            return;
        }
        s_lulu_speak_active = false;
        s_lulu_active_clip = NULL;
    }

    /* 3. Thinking / Working: play scratch_head clip for active thinking; static for error */
    if (s_char_st == CHAR_ERROR) {
        s_lulu_active_clip = NULL;
        if (s_lulu_think_ms == 0 || now_ms >= s_lulu_think_ms) {
            s_lulu_think_ponder = !s_lulu_think_ponder;
            s_lulu_think_ms = now_ms + (int64_t)lulu_rand_range(1600, 2600);
        }
        lulu_player_request(&lulu_clip_statics, s_lulu_think_ponder ? LULU_STATIC_THINK_PONDER : LULU_STATIC_THINK_CHIN);
        return;
    }
    if (s_char_st == CHAR_WORK || (s_task_pending > 0 && s_in_call)) {
        const lulu_clip_t *think_clip = &lulu_clip_07_think;
        if (s_lulu_active_clip != think_clip) {
            lulu_begin_clip(think_clip, now_us);
        }
        int64_t elapsed_us = now_us - s_lulu_clip_start_us;
        uint32_t f = (uint32_t)((elapsed_us * (int64_t)think_clip->fps) / 1000000LL);
        if (f < think_clip->frame_count) {
            s_lulu_clip_frame = (uint16_t)f;
            lulu_player_request(think_clip, s_lulu_clip_frame);
        } else {
            /* Brief ponder beat (~0.9s) before repeating the think clip */
            int64_t pause_us = elapsed_us - ((int64_t)think_clip->frame_count * 1000000LL) / (int64_t)think_clip->fps;
            if (pause_us > 900000LL) {
                lulu_begin_clip(think_clip, now_us);
            } else {
                lulu_player_request(&lulu_clip_statics, LULU_STATIC_THINK_PONDER);
            }
        }
        return;
    }

    /* 4. Listening: warm smile + blinks + attentive nod */
    if (s_char_st == CHAR_LISTEN || s_char_st == CHAR_USER || (s_char_st == CHAR_READY && s_in_call)) {
        s_lulu_active_clip = NULL;
        if (s_lulu_nod_ms == 0) {
            s_lulu_nod_on = false;
            s_lulu_nod_ms = now_ms + (int64_t)lulu_rand_range(3000, 5000);
        } else if (now_ms >= s_lulu_nod_ms) {
            s_lulu_nod_on = !s_lulu_nod_on;
            s_lulu_nod_ms = now_ms + (int64_t)(s_lulu_nod_on ? lulu_rand_range(550, 750) : lulu_rand_range(3200, 5400));
        }
        uint16_t listen_base = LULU_STATIC_LISTEN_SMILE;
        if (lulu_mood_active(now_ms) && s_mood == 2) listen_base = LULU_STATIC_THINK_PONDER;
        else if (lulu_mood_active(now_ms) && s_mood == 3) listen_base = LULU_STATIC_IDLE_NEUTRAL;
        uint16_t st = s_lulu_nod_on ? LULU_STATIC_LISTEN_NOD
                                    : (lulu_tick_blink(now_ms) ? LULU_STATIC_IDLE_BLINK : listen_base);
        lulu_player_request(&lulu_clip_statics, st);
        return;
    }

    /* 5. Idle: neutral + randomized blinks + 24fps continuous playful clips every 5-10s */
    if (s_lulu_active_clip) {
        int64_t elapsed_us = now_us - s_lulu_clip_start_us;
        uint32_t f = (uint32_t)((elapsed_us * (int64_t)s_lulu_active_clip->fps) / 1000000LL);
        if (f >= s_lulu_active_clip->frame_count) {
            if (!s_lulu_fps_logged && elapsed_us > 1000000LL) {
                s_lulu_fps_logged = true;
                double secs = (double)elapsed_us / 1000000.0;
                double achieved = (double)s_lulu_clip_swaps / secs;
                double avg_ms = (double)lulu_player_avg_decode_us() / 1000.0;
                ESP_LOGI(TAG, "lulu 24fps clip verified: %lu/%u frames displayed in %.2fs -> achieved=%.1f fps, avg_jpeg_decode=%.2f ms",
                         (unsigned long)s_lulu_clip_swaps, (unsigned)s_lulu_active_clip->frame_count,
                         secs, achieved, avg_ms);
            }
            s_lulu_active_clip = NULL;
            bool calm_pace = (lulu_mood_active(now_ms) && s_mood == 3) ||
                             (s_local_hour >= 22 || (s_local_hour >= 0 && s_local_hour < 7));
            s_lulu_next_act_ms = now_ms + (int64_t)(calm_pace ? lulu_rand_range(9000, 14000) : lulu_rand_range(2200, 4200));
            /* Keep the mood expression instead of flashing neutral for one tick. */
            if (!lulu_mood_draw_idle(now_ms)) {
                lulu_player_request(&lulu_clip_statics, LULU_STATIC_IDLE_NEUTRAL);
            }
        } else {
            s_lulu_clip_frame = (uint16_t)f;
            lulu_player_request(s_lulu_active_clip, s_lulu_clip_frame);
        }
    } else {
        if (s_lulu_mood_clip_pending && s_lulu_blink_phase == 0) {
            s_lulu_mood_clip_pending = false;
            lulu_start_scene_idle_clip(now_us, now_ms);
            return;
        }
        if (s_lulu_next_act_ms == 0) {
            /* First clip plays ~2.2s after boot for immediate liveliness & telemetry */
            s_lulu_next_act_ms = now_ms + 2200;
        } else if (now_ms >= s_lulu_next_act_ms && s_lulu_blink_phase == 0) {
            lulu_start_scene_idle_clip(now_us, now_ms);
            return;
        }
        if (lulu_mood_draw_idle(now_ms)) {
            /* expression follows the tone of what was said */
        } else {
            /* Occasional tiny ear/head motion between blinks (nod or ponder flash). */
            if (s_lulu_micro_next_ms == 0) {
                s_lulu_micro_next_ms = now_ms + (int64_t)lulu_rand_range(4500, 8000);
            } else if (now_ms >= s_lulu_micro_next_ms && s_lulu_blink_phase == 0) {
                s_lulu_micro_kind = (uint8_t)(esp_random() % 2U);
                s_lulu_micro_until_ms = now_ms + (int64_t)lulu_rand_range(280, 420);
                s_lulu_micro_next_ms = now_ms + (int64_t)lulu_rand_range(5000, 9000);
            }
            uint16_t st;
            if (s_lulu_micro_until_ms && now_ms < s_lulu_micro_until_ms) {
                st = s_lulu_micro_kind ? LULU_STATIC_LISTEN_NOD : LULU_STATIC_THINK_PONDER;
            } else {
                s_lulu_micro_until_ms = 0;
                st = lulu_tick_blink(now_ms) ? LULU_STATIC_IDLE_BLINK : LULU_STATIC_IDLE_NEUTRAL;
            }
            lulu_player_request(&lulu_clip_statics, st);
        }
    }
}
#endif

static void draw_char(void)
{
#if LULU_UI_CHAR_IS_LULU
    bool cam = cam_ui_visible();
    if (!s_lulu_cam_layout_valid || cam != s_lulu_cam_layout) lulu_apply_layout(cam);
    return;
#else
    if (!s_char_canvas) return;
    lv_canvas_fill_bg(s_char_canvas, lv_color_hex(COL_BG), LV_OPA_COVER);

    float t = s_char_t;
    float bob = sinf(t * 2.0f * (float)M_PI) * 4.5f;
    float tilt = 0.0f;
    float mouth = 0.18f;
    float arm_l = sinf(t * 2.0f * (float)M_PI) * 7.0f;
    float arm_r = -arm_l;
    bool blink = (fmodf(t, 3.4f) < 0.14f);

    switch (s_char_st) {
    case CHAR_READY:
        bob = fabsf(sinf(t * 2.4f * (float)M_PI)) * -7.0f;
        arm_r = -18.0f + sinf(t * 6.0f * (float)M_PI) * 14.0f;
        mouth = 0.42f;
        break;
    case CHAR_LISTEN:
        tilt = 8.0f + 5.0f * sinf(t * 2.0f * (float)M_PI);
        mouth = 0.15f;
        arm_l = 5.0f;
        arm_r = -8.0f + sinf(t * 3.0f * (float)M_PI) * 6.0f;
        break;
    case CHAR_USER:
        bob = sinf(t * 4.0f * (float)M_PI) * 5.5f;
        mouth = 0.35f + s_level * 0.003f;
        arm_l = -10.0f;
        arm_r = -10.0f;
        break;
    case CHAR_WORK:
        tilt = 4.0f * sinf(t * 2.0f * (float)M_PI);
        mouth = 0.10f;
        arm_r = -16.0f + fabsf(sinf(t * 3.0f * (float)M_PI)) * 8.0f;
        break;
    case CHAR_REPLY:
        bob = sinf(t * 3.5f * (float)M_PI) * 3.5f;
        mouth = 0.25f + 0.40f * (0.5f + 0.5f * sinf(t * 9.0f * (float)M_PI)) + s_level * 0.0025f;
        if (mouth > 1.0f) mouth = 1.0f;
        arm_l = sinf(t * 4.5f * (float)M_PI) * 14.0f;
        arm_r = -arm_l;
        break;
    case CHAR_ERROR:
        tilt = 10.0f * sinf(t * 5.0f * (float)M_PI);
        mouth = 0.14f;
        break;
    case CHAR_ENDED:
        bob = sinf(t * 1.2f * (float)M_PI) * 2.5f;
        blink = true;
        arm_r = -12.0f + sinf(t * 2.5f * (float)M_PI) * 6.0f;
        mouth = 0.16f;
        break;
    default:
        break;
    }

    lv_layer_t layer;
    lv_canvas_init_layer(s_char_canvas, &layer);

    const int cx = CHAR_SIZE / 2;
    const int cy = CHAR_SIZE / 2 + 6 + (int)bob;
    const int tx = (int)(tilt * 0.35f);

    lv_draw_rect_dsc_t d;
    lv_draw_rect_dsc_init(&d);
    lv_area_t a;

    /* Soft ambient halo behind Xiaoban */
    d.bg_color = lv_color_hex(status_color());
    d.bg_opa = LV_OPA_10;
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 88, cy - 88, cx + 88, cy + 88 };
    lv_draw_rect(&layer, &d, &a);
    d.bg_opa = LV_OPA_COVER;

    /* Feet */
    d.bg_color = lv_color_hex(COL_BEAR_DARK);
    d.radius = 16;
    a = (lv_area_t){ cx - 38, cy + 56, cx - 10, cy + 78 };
    lv_draw_rect(&layer, &d, &a);
    a = (lv_area_t){ cx + 10, cy + 56, cx + 38, cy + 78 };
    lv_draw_rect(&layer, &d, &a);

    /* Body */
    d.bg_color = lv_color_hex(COL_BEAR);
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 56, cy - 34, cx + 56, cy + 68 };
    lv_draw_rect(&layer, &d, &a);

    /* Belly patch */
    d.bg_color = lv_color_hex(COL_BELLY);
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 30, cy + 4, cx + 30, cy + 50 };
    lv_draw_rect(&layer, &d, &a);

    /* Tiny sparkle star on belly */
    d.bg_color = lv_color_hex(COL_STAR);
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 5, cy + 22, cx + 5, cy + 32 };
    lv_draw_rect(&layer, &d, &a);

    /* Short expressive arms */
    d.bg_color = lv_color_hex(COL_BEAR_DARK);
    d.radius = 15;
    int ly = cy + 6 + (int)(arm_l * 0.45f);
    int ry = cy + 6 + (int)(arm_r * 0.55f);
    a = (lv_area_t){ cx - 80, ly - 10, cx - 50, ly + 18 };
    lv_draw_rect(&layer, &d, &a);
    a = (lv_area_t){ cx + 50, ry - 10, cx + 80, ry + 18 };
    lv_draw_rect(&layer, &d, &a);

    /* Ears */
    d.bg_color = lv_color_hex(COL_BEAR_DARK);
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 64 + tx, cy - 88, cx - 26 + tx, cy - 50 };
    lv_draw_rect(&layer, &d, &a);
    a = (lv_area_t){ cx + 26 + tx, cy - 88, cx + 64 + tx, cy - 50 };
    lv_draw_rect(&layer, &d, &a);
    d.bg_color = lv_color_hex(COL_PINK);
    a = (lv_area_t){ cx - 54 + tx, cy - 78, cx - 36 + tx, cy - 60 };
    lv_draw_rect(&layer, &d, &a);
    a = (lv_area_t){ cx + 36 + tx, cy - 78, cx + 54 + tx, cy - 60 };
    lv_draw_rect(&layer, &d, &a);

    /* Head */
    d.bg_color = lv_color_hex(COL_BEAR);
    d.radius = LV_RADIUS_CIRCLE;
    a = (lv_area_t){ cx - 52 + tx, cy - 80, cx + 52 + tx, cy + 8 };
    lv_draw_rect(&layer, &d, &a);

    /* Soft forehead highlight */
    d.bg_color = lv_color_hex(COL_BEAR_LIGHT);
    d.bg_opa = LV_OPA_50;
    a = (lv_area_t){ cx - 26 + tx, cy - 72, cx + 18 + tx, cy - 56 };
    lv_draw_rect(&layer, &d, &a);
    d.bg_opa = LV_OPA_COVER;

    /* Eyes */
    d.bg_color = lv_color_hex(0x2B2945);
    d.radius = LV_RADIUS_CIRCLE;
    if (blink) {
        a = (lv_area_t){ cx - 26 + tx, cy - 38, cx - 8 + tx, cy - 33 };
        lv_draw_rect(&layer, &d, &a);
        a = (lv_area_t){ cx + 8 + tx, cy - 38, cx + 26 + tx, cy - 33 };
        lv_draw_rect(&layer, &d, &a);
    } else {
        a = (lv_area_t){ cx - 26 + tx, cy - 46, cx - 8 + tx, cy - 26 };
        lv_draw_rect(&layer, &d, &a);
        a = (lv_area_t){ cx + 8 + tx, cy - 46, cx + 26 + tx, cy - 26 };
        lv_draw_rect(&layer, &d, &a);
        /* Glossy eye highlights */
        d.bg_color = lv_color_hex(0xFFFFFF);
        a = (lv_area_t){ cx - 22 + tx, cy - 43, cx - 15 + tx, cy - 36 };
        lv_draw_rect(&layer, &d, &a);
        a = (lv_area_t){ cx + 12 + tx, cy - 43, cx + 19 + tx, cy - 36 };
        lv_draw_rect(&layer, &d, &a);
        a = (lv_area_t){ cx - 14 + tx, cy - 33, cx - 11 + tx, cy - 30 };
        lv_draw_rect(&layer, &d, &a);
        a = (lv_area_t){ cx + 20 + tx, cy - 33, cx + 23 + tx, cy - 30 };
        lv_draw_rect(&layer, &d, &a);
    }

    /* Rosy blush */
    d.bg_color = lv_color_hex(COL_PINK);
    d.bg_opa = LV_OPA_70;
    a = (lv_area_t){ cx - 44 + tx, cy - 24, cx - 26 + tx, cy - 12 };
    lv_draw_rect(&layer, &d, &a);
    a = (lv_area_t){ cx + 26 + tx, cy - 24, cx + 44 + tx, cy - 12 };
    lv_draw_rect(&layer, &d, &a);
    d.bg_opa = LV_OPA_COVER;

    /* Cute nose */
    d.bg_color = lv_color_hex(0x6E5696);
    a = (lv_area_t){ cx - 4 + tx, cy - 24, cx + 4 + tx, cy - 18 };
    lv_draw_rect(&layer, &d, &a);

    /* Expressive mouth */
    d.bg_color = lv_color_hex(0x5A4570);
    d.radius = 9;
    int mh = 5 + (int)(mouth * 18.0f);
    int mw = 11 + (int)(mouth * 5.0f);
    a = (lv_area_t){ cx - mw + tx, cy - 14, cx + mw + tx, cy - 14 + mh };
    lv_draw_rect(&layer, &d, &a);
    if (mh > 11) {
        d.bg_color = lv_color_hex(COL_PINK);
        a = (lv_area_t){ cx - mw / 2 + tx, cy - 14 + mh - 6, cx + mw / 2 + tx, cy - 14 + mh - 1 };
        lv_draw_rect(&layer, &d, &a);
    }

    lv_canvas_finish_layer(s_char_canvas, &layer);
#endif
}


/* ---------- camera snapshot upload (HTTP POST to Mac Gateway) ---------- */
typedef struct {
    char request_id[48];
    bool keep_on;
} snap_req_t;

static volatile bool s_snap_busy;

static void snapshot_post(const char *req_id, const uint8_t *data, size_t len,
                          uint16_t w, uint16_t h, const char *err)
{
    lulu_net_info_t net;
    lulu_net_get(&net);
    if (!net.gateway_found || net.gateway_host[0] == '\0') {
        ESP_LOGW(TAG, "snapshot: no gateway host");
        return;
    }
    char url[256];
    snprintf(url, sizeof(url),
             "http://%s:%u/device/snapshot?req_id=%s&w=%u&h=%u&fmt=rgb565be%s%s",
             net.gateway_host, (unsigned)(net.gateway_port ? net.gateway_port : 8765),
             req_id, (unsigned)w, (unsigned)h, err ? "&error=" : "", err ? err : "");
    esp_http_client_config_t cfg = {
        .url = url,
        .method = HTTP_METHOD_POST,
        .timeout_ms = 5000,
    };
    esp_http_client_handle_t cli = esp_http_client_init(&cfg);
    if (!cli) return;
    esp_http_client_set_header(cli, "Content-Type", "application/octet-stream");
    int64_t t0 = esp_timer_get_time();
    esp_err_t e = esp_http_client_open(cli, (int)len);
    if (e == ESP_OK && len > 0) {
        size_t off = 0;
        while (off < len) {
            int n = esp_http_client_write(cli, (const char *)data + off, (int)(len - off));
            if (n <= 0) { e = ESP_FAIL; break; }
            off += (size_t)n;
        }
    }
    int status = -1;
    if (e == ESP_OK) {
        esp_http_client_fetch_headers(cli);
        status = esp_http_client_get_status_code(cli);
    }
    esp_http_client_close(cli);
    esp_http_client_cleanup(cli);
    ESP_LOGI(TAG, "snapshot upload req=%s %ux%u bytes=%u err=%s -> %s status=%d (%lld ms)",
             req_id, (unsigned)w, (unsigned)h, (unsigned)len, err ? err : "-",
             esp_err_to_name(e), status, (long long)((esp_timer_get_time() - t0) / 1000));
}

static void snapshot_task(void *arg)
{
    snap_req_t *rq = (snap_req_t *)arg;
    uint8_t *buf = NULL;
    uint16_t w = 0, h = 0;
    esp_err_t e = lulu_cam_snapshot(&buf, &w, &h, rq->keep_on);
    if (e == ESP_OK && buf) {
        snapshot_post(rq->request_id, buf, (size_t)w * h * 2, w, h, NULL);
    } else {
        snapshot_post(rq->request_id, NULL, 0, 0, 0, e == ESP_ERR_NO_MEM ? "no_mem" : "capture_failed");
    }
    free(buf);
    free(rq);
    s_snap_busy = false;
    vTaskDelete(NULL);
}

static void snapshot_start(const char *req_id, bool keep_on)
{
    if (s_snap_busy) {
        ESP_LOGW(TAG, "snapshot busy, ignoring req=%s", req_id);
        return;
    }
    snap_req_t *rq = calloc(1, sizeof(snap_req_t));
    if (!rq) return;
    snprintf(rq->request_id, sizeof(rq->request_id), "%s", req_id && req_id[0] ? req_id : "none");
    for (char *c = rq->request_id; *c; c++) {
        if (!(isalnum((unsigned char)*c) || *c == '_' || *c == '-')) *c = '_';
    }
    rq->keep_on = keep_on;
    s_snap_busy = true;
    if (xTaskCreatePinnedToCore(snapshot_task, "lulu_snap", 6144, rq, 3, NULL, 0) != pdPASS) {
        s_snap_busy = false;
        free(rq);
    }
}

static void refresh_camera_ui(void)
{
    bool en = cam_ui_visible();
    if (s_btn_cam && s_btn_cam_lbl) {
        set_label_if_changed(s_btn_cam_lbl, en ? "相机: 开" : "相机: 关");
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_btn_cam, en ? COL_TANG : COL_CARD);
        set_border_color_if_changed(s_btn_cam, en ? COL_TANG : COL_BORDER);
        set_text_color_if_changed(s_btn_cam_lbl, en ? 0xFFFFFF : 0x6E5744);
#else
        lv_obj_set_style_bg_color(s_btn_cam, lv_color_hex(en ? COL_LISTEN : COL_PILL_SOFT), 0);
        lv_obj_set_style_text_color(s_btn_cam_lbl, lv_color_hex(en ? 0xFFFFFF : COL_TITLE), 0);
#endif
    }
    if (!s_cam_box) return;

#if LULU_UI_CHAR_IS_CHRISTMAS
    if (s_xmas_tree) {
        if (en) lv_obj_add_flag(s_xmas_tree, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_clear_flag(s_xmas_tree, LV_OBJ_FLAG_HIDDEN);
    }
#endif

    if (!en) {
        lv_obj_add_flag(s_cam_box, LV_OBJ_FLAG_HIDDEN);
        return;
    }

    lv_obj_clear_flag(s_cam_box, LV_OBJ_FLAG_HIDDEN);

    if (s_cam_disp_buf && lulu_cam_copy_latest(s_cam_disp_buf, &s_cam_last_seq)) {
        lv_obj_clear_flag(s_cam_img, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_cam_status_lbl, LV_OBJ_FLAG_HIDDEN);
        lv_obj_invalidate(s_cam_img);
    } else {
        lulu_cam_stats_t st;
        lulu_cam_get_stats(&st);
        if (st.error || st.frames == 0) {
            if (st.error) lv_obj_add_flag(s_cam_img, LV_OBJ_FLAG_HIDDEN);
            lv_obj_clear_flag(s_cam_status_lbl, LV_OBJ_FLAG_HIDDEN);
            set_label_if_changed(s_cam_status_lbl, st.status[0] ? st.status : "正在启动相机…");
        }
    }
}

static void refresh_companion_labels(void)
{
#if LULU_UI_CHAR_IS_LULU
    set_bg_color_if_changed(s_status_dot, s_char_st == CHAR_ERROR ? COL_END : COL_MATCHA);
#else
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(status_color()), 0);
#endif
    set_label_if_changed(s_status_lbl, status_text());

    char netbuf[96];
    const char *offline_title = NULL;
    const char *offline_sub = NULL;
    if (s_net.state == LULU_NET_GOT_IP) {
        if (s_ws.state == LULU_WS_READY) {
            snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 网关在线");
        } else if (s_ws.state == LULU_WS_PAIRING) {
            snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 等待配对");
        } else {
            int64_t disc_ms = (s_ws.disconnected_since_ms > 0)
                                  ? (esp_timer_get_time() / 1000 - s_ws.disconnected_since_ms)
                                  : 0;
            bool repeated_fail = (s_ws.reconnect_attempt >= 3 || disc_ms >= 15000);
            if (!s_net.gateway_found || s_net.gateway_host[0] == '\0') {
                if (repeated_fail) {
                    snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 找不到网关");
                    offline_title = "找不到网关";
                    offline_sub = "Wi-Fi 已连，但局域网里没有发现 Soma 网关";
                } else {
                    snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 正在重新连接…");
                    offline_title = "正在重新连接…";
                    offline_sub = "正在局域网里重新发现 Soma 网关";
                }
            } else if (repeated_fail) {
                snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · Mac 休眠或网关不可达");
                offline_title = "Mac 休眠或网关不可达";
                offline_sub = "Wi-Fi 已连，但连不上 Mac 上的 Soma 网关";
            } else if (s_ws.ever_ready || s_ws.state == LULU_WS_RECONNECTING ||
                       s_ws.state == LULU_WS_FAILED || s_ws.reconnect_attempt >= 1) {
                snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 正在重新连接…");
                offline_title = "正在重新连接…";
                offline_sub = "正在重新连接 Mac 上的 Soma 网关";
            } else {
                snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已连 · 网关连接中…");
            }
        }
    } else if (s_net.state == LULU_NET_DISCONNECTED || s_net.state == LULU_NET_FAILED) {
        snprintf(netbuf, sizeof(netbuf), "Wi-Fi 已断开");
        offline_title = "Wi-Fi 已断开";
        offline_sub = "设备没有连上 Wi-Fi，正在重新连接";
    } else {
        snprintf(netbuf, sizeof(netbuf), "Wi-Fi 连接中…");
    }
    set_label_if_changed(s_net_lbl, netbuf);

    /* Hero title & subtitle */
    const char *hero_t = "Soma 在线";
    char hero_s[128] = "轻触开始聊天，或喊“Soma / 你好 Soma”";

    if (s_ws.state == LULU_WS_PAIRING) {
        hero_t = "等待配对";
        snprintf(hero_s, sizeof(hero_s), "请在电脑端确认配对码：%s", s_ws.pair_code);
    } else if (s_char_st == CHAR_ERROR) {
        hero_t = "出错了";
        snprintf(hero_s, sizeof(hero_s), "连接异常，正在尝试恢复…");
    } else if (s_muted && s_in_call) {
        hero_t = "已闭麦";
        snprintf(hero_s, sizeof(hero_s), "麦克风已暂停，轻触「开麦」继续");
    } else if (s_char_st == CHAR_REPLY) {
        hero_t = "在回答…";
        snprintf(hero_s, sizeof(hero_s), "开口插话可打断播报");
    } else if (s_task_pending > 0 && s_in_call) {
        hero_t = "在忙…";
        snprintf(hero_s, sizeof(hero_s), "我在想呢，还可以继续聊");
    } else {
        switch (s_call) {
        case LULU_CALL_CONNECTING:
            hero_t = "正在准备…";
            snprintf(hero_s, sizeof(hero_s), "请稍等一下");
            break;
        case LULU_CALL_LISTENING:
            hero_t = "在听，可以说了";
            snprintf(hero_s, sizeof(hero_s), "说“拜拜”即可自动结束聊天");
            break;
        case LULU_CALL_USER_SPEAKING:
            hero_t = "你在说…";
            snprintf(hero_s, sizeof(hero_s), "我在认真听");
            break;
        case LULU_CALL_ENDED:
            hero_t = "聊完啦";
            snprintf(hero_s, sizeof(hero_s), "轻触开始聊天，或喊“Soma / 你好 Soma”");
            break;
        default:
            hero_t = "Soma 在线";
            snprintf(hero_s, sizeof(hero_s), "轻触开始聊天，或喊“Soma / 你好 Soma”");
            break;
        }
    }
    if (offline_title && s_ws.state != LULU_WS_PAIRING) {
        hero_t = offline_title;
        snprintf(hero_s, sizeof(hero_s), "%s", offline_sub);
    }
    set_label_if_changed(s_hero_title, hero_t);
    set_label_if_changed(s_hero_sub, hero_s);

    /* Worker / Task badge */
    if (s_task_pending > 0 || s_task_text[0]) {
        char pill[220];
        snprintf(pill, sizeof(pill), "任务：%s", s_task_text[0] ? s_task_text : lulu_task_status_str(s_task_st));
        set_label_if_changed(s_task_pill_lbl, pill);
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_task_pill, COL_PILL_SOFT);
        set_text_color_if_changed(s_task_pill_lbl, COL_WORK);
#else
        lv_obj_set_style_bg_color(s_task_pill, lv_color_hex(COL_PILL_SOFT), 0);
        lv_obj_set_style_text_color(s_task_pill_lbl, lv_color_hex(COL_WORK), 0);
#endif
    } else {
#if LULU_UI_CHAR_IS_CHRISTMAS
        set_label_if_changed(s_task_pill_lbl, "圣诞 Soma 戴好帽子，等你来聊～");
        set_bg_color_if_changed(s_task_pill, COL_PILL_SOFT);
        set_text_color_if_changed(s_task_pill_lbl, COL_XMAS_BERRY);
#else
        char pill[96];
        snprintf(pill, sizeof(pill), "Soma 在想事情");
        set_label_if_changed(s_task_pill_lbl, pill);
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_task_pill, COL_PILL_GRAY);
        set_text_color_if_changed(s_task_pill_lbl, COL_MUTED);
#else
        lv_obj_set_style_bg_color(s_task_pill, lv_color_hex(COL_PILL_GRAY), 0);
        lv_obj_set_style_text_color(s_task_pill_lbl, lv_color_hex(COL_MUTED), 0);
#endif
#endif
    }

    set_label_if_changed(s_user_cap, s_user_text[0] ? s_user_text : "……");
#if LULU_UI_CHAR_IS_CHRISTMAS
    set_label_if_changed(s_asst_cap, s_asst_text[0] ? s_asst_text : "圣诞快乐～叫我 Soma 就行");
#else
    set_label_if_changed(s_asst_cap, s_asst_text[0] ? s_asst_text : "轻触「开始聊天」或喊「Soma / 你好 Soma」");
#endif

    if (s_btn_mute_lbl) {
        set_label_if_changed(s_btn_mute_lbl, s_muted ? "开麦" : "闭麦");
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_btn_mute, s_muted ? COL_TANG_DEEP : COL_CARD);
        set_text_color_if_changed(s_btn_mute_lbl, s_muted ? 0xFFFFFF : COL_TITLE);
#else
        lv_obj_set_style_bg_color(s_btn_mute, lv_color_hex(s_muted ? 0xE6A23C : COL_PILL_GRAY), 0);
        lv_obj_set_style_text_color(s_btn_mute_lbl, lv_color_hex(s_muted ? 0xFFFFFF : COL_TITLE), 0);
#endif
    }

    if (s_in_call) {
        lv_obj_add_flag(s_btn_start, LV_OBJ_FLAG_HIDDEN);
#if LULU_UI_CHAR_IS_LULU
        if (s_btn_dnd) lv_obj_add_flag(s_btn_dnd, LV_OBJ_FLAG_HIDDEN);
#endif
        lv_obj_clear_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_clear_flag(s_btn_start, LV_OBJ_FLAG_HIDDEN);
#if LULU_UI_CHAR_IS_LULU
        if (s_btn_dnd) lv_obj_clear_flag(s_btn_dnd, LV_OBJ_FLAG_HIDDEN);
#endif
        lv_obj_add_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);
    }

    refresh_camera_ui();
#if LULU_UI_CHAR_IS_LULU
    lulu_fit_chips();
#endif
}

static void show_page(lulu_page_t p)
{
    if (p >= LULU_PAGE_COUNT) return;
    s_page = p;
    for (int i = 0; i < LULU_PAGE_COUNT; i++) {
        if (i == (int)p) lv_obj_clear_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
        else lv_obj_add_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
    }
}

static void start_chat(void)
{
    if (s_in_call) return;
    if (!lulu_ws_is_ready()) {
        ESP_LOGW(TAG, "Cannot start chat: gateway not ready");
        return;
    }
    char *json = lulu_json_call_start("touch");
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
    lulu_note_call_transition(LULU_CALL_CONNECTING);
    s_call = LULU_CALL_CONNECTING;
    s_char_st = CHAR_READY;
    s_in_call = true;
}

static void end_chat(void)
{
    if (!s_in_call) return;
    char *json = lulu_json_call_hangup("user");
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
    s_in_call = false;
    lulu_note_call_transition(LULU_CALL_ENDED);
    s_call = LULU_CALL_ENDED;
    s_char_st = CHAR_ENDED;
    lulu_audio_set_call_active(false);
}

static void toggle_mute(void)
{
    s_muted = !s_muted;
    lulu_audio_set_muted(s_muted);
    char *json = lulu_json_audio_mute(s_muted);
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
}

static void on_start(lv_event_t *e) { (void)e; start_chat(); }
static void on_end(lv_event_t *e) { (void)e; end_chat(); }

static void refresh_dnd_btn(void)
{
    if (s_btn_dnd && s_btn_dnd_lbl) {
        set_label_if_changed(s_btn_dnd_lbl, s_dnd ? "勿扰中" : "勿扰");
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_btn_dnd, s_dnd ? COL_TITLE : COL_CARD);
        set_border_color_if_changed(s_btn_dnd, s_dnd ? COL_TITLE : COL_BORDER);
#else
        set_bg_color_if_changed(s_btn_dnd, s_dnd ? 0x7A6BB5 : COL_PILL_SOFT);
#endif
        set_text_color_if_changed(s_btn_dnd_lbl, s_dnd ? 0xFFFFFF : COL_TITLE);
    }
    if (s_btn_settings_dnd && s_btn_settings_dnd_lbl) {
        set_label_if_changed(s_btn_settings_dnd_lbl, s_dnd ? "已开启" : "已关闭");
        set_bg_color_if_changed(s_btn_settings_dnd, s_dnd ? COL_TITLE : COL_PILL_GRAY);
        set_text_color_if_changed(s_btn_settings_dnd_lbl, s_dnd ? 0xFFFFFF : COL_MUTED);
    }
}

static void notify_dnd_state(void)
{
    char *json = lulu_json_ui_dnd(s_dnd);
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
}

/* Report Settings > 音频 state (主动开口 mode, speaker on/off, volume) to the gateway,
 * like ui.dnd: on connect/reconnect and whenever the user changes one of them. */
static void notify_audio_settings(void)
{
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    char *json = lulu_json_ui_audio(lulu_announce_mode_str(cfg.announce_mode),
                                    lulu_audio_get_speaker_enabled(), (int)cfg.volume,
                                    cfg.quiet_hours_enabled);
    if (json) {
        lulu_ws_send_text(json);
        free(json);
    }
}

static void toggle_dnd(void)
{
    s_dnd = !s_dnd;
    lulu_config_set_dnd(s_dnd);
    refresh_dnd_btn();
    update_led();
    char *json = lulu_json_ui_dnd(s_dnd);
    if (json) { lulu_ws_send_text(json); free(json); }
    ESP_LOGI(TAG, "dnd enabled=%d", (int)s_dnd);
}

static void on_dnd(lv_event_t *e) { (void)e; toggle_dnd(); }

static void on_mute(lv_event_t *e) { (void)e; toggle_mute(); }
static void on_to_tasks(lv_event_t *e) { (void)e; show_page(LULU_PAGE_TASKS); }
static void on_to_settings(lv_event_t *e) { (void)e; show_page(LULU_PAGE_SETTINGS); }

static void on_reprovision(lv_event_t *e)
{
    (void)e;
    ESP_LOGW(TAG, "user requested SoftAP reprovisioning");
    esp_err_t err = lulu_provisioning_start_softap();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "provisioning start failed: %s", esp_err_to_name(err));
    }
    show_page(LULU_PAGE_COMPANION);
}
static void on_to_diag(lv_event_t *e) { (void)e; show_page(LULU_PAGE_DIAG); }
static void on_to_home(lv_event_t *e) { (void)e; show_page(LULU_PAGE_COMPANION); }
static void on_to_map(lv_event_t *e);

static void on_toggle_camera(lv_event_t *e)
{
    (void)e;
    bool next = !cam_ui_visible();
    s_cam_last_seq = 0;
    lulu_cam_set_enabled(next);
    if (next) lulu_cam_claim_preview();
    refresh_camera_ui();
    notify_camera_state();
}

static void on_toggle_speaker(lv_event_t *e)
{
    (void)e;
    bool next = !lulu_audio_get_speaker_enabled();
    lulu_audio_set_speaker_enabled(next);
    lulu_config_set_speaker_enabled(next);
    notify_audio_settings();
}

#if LULU_UI_CHAR_IS_LULU

/* ---------- Full-screen tap reactions (ripple + Lulu poke + speech bubble) ---------- */
static lv_obj_t *s_tap_ripple;
static lv_obj_t *s_tap_bubble;
static lv_obj_t *s_tap_bubble_lbl;
static lv_point_t s_tap_ripple_pt;
static int64_t s_tap_bubble_hide_ms;
static int64_t s_tap_bounce_start_ms;
static int32_t s_tap_bounce_last_dy;
static uint8_t s_tap_head_idx;
static uint8_t s_tap_body_idx;

static bool lulu_voice_busy(void)
{
    if (!s_in_call) return false;
    return s_char_st == CHAR_LISTEN || s_char_st == CHAR_USER || s_char_st == CHAR_READY ||
           s_char_st == CHAR_WORK || s_char_st == CHAR_REPLY;
}

static void tap_ripple_exec(void *var, int32_t v)
{
    lv_obj_t *o = (lv_obj_t *)var;
    int32_t size = 18 + (76 - 18) * v / 1000;
    int32_t opa = 230 - 230 * v / 1000;
    lv_obj_set_size(o, size, size);
    lv_obj_set_pos(o, s_tap_ripple_pt.x - size / 2, s_tap_ripple_pt.y - size / 2);
    lv_obj_set_style_border_opa(o, (lv_opa_t)opa, 0);
}

static void tap_ripple_done(lv_anim_t *a)
{
    (void)a;
    if (s_tap_ripple) lv_obj_add_flag(s_tap_ripple, LV_OBJ_FLAG_HIDDEN);
}

static void tap_ripple_show(const lv_point_t *pt)
{
    if (!s_tap_ripple) return;
    s_tap_ripple_pt = *pt;
    lv_anim_delete(s_tap_ripple, tap_ripple_exec);
    lv_obj_clear_flag(s_tap_ripple, LV_OBJ_FLAG_HIDDEN);
    lv_obj_move_foreground(s_tap_ripple);
    tap_ripple_exec(s_tap_ripple, 0);
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, s_tap_ripple);
    lv_anim_set_exec_cb(&a, tap_ripple_exec);
    lv_anim_set_values(&a, 0, 1000);
    lv_anim_set_duration(&a, 320);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_set_completed_cb(&a, tap_ripple_done);
    lv_anim_start(&a);
}

static void tap_bubble_show(const char *txt, int64_t now_ms)
{
    if (!s_tap_bubble) return;
    lv_label_set_text(s_tap_bubble_lbl, txt);
    bool cam = cam_ui_visible();
    lv_area_t ic;
    lv_obj_get_coords(s_lulu_img, &ic);
    lv_obj_update_layout(s_tap_bubble);
    int32_t bw = lv_obj_get_width(s_tap_bubble);
    int32_t x = cam ? (ic.x2 - 30) : (ic.x2 - 46);
    if (x + bw > 790) x = 790 - bw;
    lv_obj_set_pos(s_tap_bubble, x, cam ? 44 : 36);
    lv_obj_clear_flag(s_tap_bubble, LV_OBJ_FLAG_HIDDEN);
    lv_obj_move_foreground(s_tap_bubble);
    s_tap_bubble_hide_ms = now_ms + 2200;
}

static void tap_bubble_hide(void)
{
    if (s_tap_bubble && !lv_obj_has_flag(s_tap_bubble, LV_OBJ_FLAG_HIDDEN)) {
        lv_obj_add_flag(s_tap_bubble, LV_OBJ_FLAG_HIDDEN);
    }
    s_tap_bubble_hide_ms = 0;
}

/* Runs every 20 ms from lulu_anim_timer_cb; touches objects only while a reaction is active. */
static void lulu_tap_fx_tick(int64_t now_ms)
{
    if (s_tap_bubble_hide_ms && now_ms >= s_tap_bubble_hide_ms) {
        tap_bubble_hide();
    }
    if (!s_lulu_img) return;
    int32_t dy = 0;
    if (s_tap_bounce_start_ms) {
        int64_t dt = now_ms - s_tap_bounce_start_ms;
        if (dt >= 220) {
            s_tap_bounce_start_ms = 0;
        } else {
            /* down 4 px quickly, spring back */
            float u = (float)dt / 220.0f;
            dy = (int32_t)lroundf(4.0f * sinf(u * (float)M_PI) * (1.0f - 0.35f * u));
        }
    } else if (!s_lulu_active_clip && !s_lulu_touch_playing && s_page == LULU_PAGE_COMPANION) {
        /* Subtle breathing while parked on a static pose (~3.2s period, 0..-2 px). */
        float u = (float)(now_ms % 3200) / 3200.0f;
        dy = -(int32_t)lroundf(1.0f + sinf(u * 2.0f * (float)M_PI));
    }
    if (dy != s_tap_bounce_last_dy) {
        s_tap_bounce_last_dy = dy;
        lv_obj_set_style_translate_y(s_lulu_img, dy, 0);
    }
#if LULU_UI_CHAR_IS_CHRISTMAS
    if (s_xmas_tree) {
        int32_t tdy = 0;
        if (s_xmas_tree_bounce_ms) {
            int64_t tdt = now_ms - s_xmas_tree_bounce_ms;
            if (tdt >= 360) {
                s_xmas_tree_bounce_ms = 0;
            } else {
                /* little hop: up 6 px and settle */
                float u = (float)tdt / 360.0f;
                tdy = -(int32_t)lroundf(6.0f * sinf(u * (float)M_PI) * (1.0f - 0.3f * u));
            }
        }
        if (tdy != s_xmas_tree_last_dy) {
            s_xmas_tree_last_dy = tdy;
            lv_obj_set_style_translate_y(s_xmas_tree, tdy, 0);
        }
    }
#endif
}

static bool tap_target_is_control(lv_obj_t *obj)
{
    for (lv_obj_t *o = obj; o; o = lv_obj_get_parent(o)) {
        if (lv_obj_check_type(o, &lv_button_class)) return true;
        if (o == s_task_pill) return true;
        if (o == s_pages[LULU_PAGE_COMPANION]) break;
    }
    return false;
}

static void on_screen_pressed(lv_event_t *e)
{
    if (s_page != LULU_PAGE_COMPANION || !s_lulu_img) return;
    lv_indev_t *indev = lv_indev_active();
    if (!indev) return;
    lv_obj_t *target = (lv_obj_t *)lv_event_get_param(e);
    lv_point_t pt;
    lv_indev_get_point(indev, &pt);

    if (tap_target_is_control(target)) {
        ESP_LOGI(TAG, "screen tap (%d,%d) on control -> no character reaction", (int)pt.x, (int)pt.y);
        return;
    }

    /* Idle announcement playing (no call): a tap stops it, without a tap bubble or a call. */
    if (!s_in_call && lulu_audio_idle_speech_active()) {
        lulu_audio_stop_idle_playback();
        char *json = lulu_json_announce_stop();
        if (json) {
            lulu_ws_send_text(json);
            free(json);
        }
        ESP_LOGI(TAG, "screen tap (%d,%d) -> stopped idle announcement", (int)pt.x, (int)pt.y);
        return;
    }

    int64_t now_ms = esp_timer_get_time() / 1000;
    tap_ripple_show(&pt);

    /* Head / tangerine zone: inside Lulu image, upper ~40% */
    lv_area_t ic;
    lv_obj_get_coords(s_lulu_img, &ic);
    bool in_lulu = pt.x >= ic.x1 && pt.x <= ic.x2 && pt.y >= ic.y1 && pt.y <= ic.y2;
    bool head = in_lulu && pt.y <= ic.y1 + (ic.y2 - ic.y1) * 40 / 100;
    const char *zone = head ? "head" : (in_lulu ? "body" : "screen");

    const char *ctx = "normal";
    if (s_dnd) {
        ctx = "dnd";
    } else if (lulu_voice_busy() || s_task_pending > 0) {
        ctx = "busy";
    } else if (lulu_chat_just_ended(now_ms)) {
        ctx = "just_ended";
    } else if (lulu_is_late()) {
        ctx = "late";
    }

#if LULU_UI_CHAR_IS_CHRISTMAS
    static const char *const head_txt[2] = { "别碰我的圣诞帽～", "小橘子要掉啦～" };
    static const char *const body_txt[5] = {
        "圣诞快乐～叫我 Soma 就行",
        "礼盒里藏着小橘子～",
        "圣诞 Soma 在呢～",
        "嘿嘿～圣诞快乐～",
        "叫我 Soma 就行"
    };
#else
    static const char *const head_txt[2] = { "橘子要掉啦～", "别戳橘子～" };
    static const char *const body_txt[5] = { "在呢～", "嘿嘿～", "嗯？找我呀", "叫我 Soma 就行", "戳我干嘛～" };
#endif
    static const lulu_clip_t *const body_clips[4] = {
        &lulu_clip_04_happy_speak, &lulu_clip_01_scratch_head,
        &lulu_clip_02_yawn_stretch, &lulu_clip_03_look_around,
    };
    const lulu_clip_t *clip;
    const char *txt;
    int clip_no;
    if (head) {
#if LULU_UI_CHAR_IS_CHRISTMAS
        clip = &lulu_clip_02_yawn_stretch; /* xmas_clip_02_hat_adjust */
        clip_no = 2;
#else
        clip = &lulu_clip_01_scratch_head;
        clip_no = 1;
#endif
        txt = head_txt[s_tap_head_idx++ % 2];
    } else {
        /* Body tap: pick a clip that fits the current mood when one is active. */
        if (lulu_mood_active(now_ms)) {
            if (s_mood == 4) { clip = &lulu_clip_05_comfort; clip_no = 5; }
            else if (s_mood == 5) { clip = &lulu_clip_06_pleased; clip_no = 6; }
            else if (s_mood == 3) { clip = &lulu_clip_02_yawn_stretch; clip_no = 2; }
            else if (s_mood == 2) { clip = &lulu_clip_03_look_around; clip_no = 3; }
            else if (s_mood == 1) { clip = &lulu_clip_06_pleased; clip_no = 6; }
            else { clip = &lulu_clip_03_look_around; clip_no = 3; }
        } else {
            /* Avoid random yawn / full speak loop on a casual tap. */
            static const lulu_clip_t *const calm_body[3] = {
                &lulu_clip_01_scratch_head,
                &lulu_clip_03_look_around,
                &lulu_clip_06_pleased,
            };
            uint8_t i = s_tap_body_idx++ % 3;
            clip = calm_body[i];
            clip_no = (clip == &lulu_clip_06_pleased) ? 6 : (clip == &lulu_clip_03_look_around) ? 3 : 1;
        }
        txt = body_txt[(s_tap_body_idx) % 5];
    }

    bool play_clip = true;
    if (!strcmp(ctx, "dnd")) {
        /* Do-not-disturb: quiet acknowledgement, gentle look-around */
        clip = &lulu_clip_03_look_around;
        clip_no = 3;
        txt = "嘘～我安静待着，有事轻轻叫我";
    } else if (!strcmp(ctx, "busy")) {
        if (lulu_voice_busy()) {
            /* Do not cut off listening / speaking animation: bounce + short line only */
            play_clip = false;
            clip_no = 0;
            txt = (s_char_st == CHAR_REPLY) ? "等我说完这句哦～" : "我在听呢，稍等一下～";
        } else {
            clip = &lulu_clip_07_think;
            clip_no = 7;
            txt = "我在想事情，等会儿陪你～";
        }
    } else if (!strcmp(ctx, "just_ended")) {
        clip = &lulu_clip_06_pleased;
        clip_no = 6;
        txt = "刚才聊得挺开心～还想聊就叫我";
    } else if (!strcmp(ctx, "late")) {
        clip = &lulu_clip_02_yawn_stretch;
        clip_no = 2;
        txt = "这么晚啦，要不要早点休息～";
    }

    /* Start (or restart) the reaction clip immediately */
    if (play_clip) {
        s_lulu_touch_playing = true;
        s_lulu_speak_active = false;
        lulu_begin_clip(clip, esp_timer_get_time());
    }
    s_tap_bounce_start_ms = now_ms ? now_ms : 1;
#if LULU_UI_CHAR_IS_CHRISTMAS
    if (s_xmas_tree && !lv_obj_has_flag(s_xmas_tree, LV_OBJ_FLAG_HIDDEN)) {
        lv_area_t tc;
        lv_obj_get_coords(s_xmas_tree, &tc);
        if (pt.x >= tc.x1 && pt.x <= tc.x2 && pt.y >= tc.y1 && pt.y <= tc.y2) {
            s_xmas_tree_bounce_ms = now_ms ? now_ms : 1;
        }
    }
#endif
    tap_bubble_show(txt, now_ms);

    ESP_LOGI(TAG, "screen tap (%d,%d) zone=%s ctx=%s hour=%d -> clip=%d bubble=\"%s\"", (int)pt.x, (int)pt.y, zone, ctx, s_local_hour, clip_no, txt);
}

static void lulu_tap_fx_create(lv_obj_t *page)
{
    s_tap_ripple = lv_obj_create(page);
    lv_obj_remove_style_all(s_tap_ripple);
    lv_obj_set_size(s_tap_ripple, 18, 18);
    lv_obj_set_style_radius(s_tap_ripple, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_opa(s_tap_ripple, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(s_tap_ripple, 3, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_border_color(s_tap_ripple, lv_color_hex(COL_XMAS_BERRY), 0);
#else
    lv_obj_set_style_border_color(s_tap_ripple, lv_color_hex(0xF28C38), 0);
#endif
    lv_obj_set_style_border_opa(s_tap_ripple, LV_OPA_TRANSP, 0);
    lv_obj_clear_flag(s_tap_ripple, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_clear_flag(s_tap_ripple, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_tap_ripple, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_obj_add_flag(s_tap_ripple, LV_OBJ_FLAG_HIDDEN);

    s_tap_bubble = lv_obj_create(page);
    lv_obj_remove_style_all(s_tap_bubble);
    lv_obj_set_size(s_tap_bubble, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_radius(s_tap_bubble, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_tap_bubble, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_bg_opa(s_tap_bubble, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(s_tap_bubble, 2, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_border_color(s_tap_bubble, lv_color_hex(COL_XMAS_GOLD), 0);
#else
    lv_obj_set_style_border_color(s_tap_bubble, lv_color_hex(0xF6C58A), 0);
#endif
    lv_obj_set_style_pad_hor(s_tap_bubble, 16, 0);
    lv_obj_set_style_pad_ver(s_tap_bubble, 8, 0);
    lv_obj_clear_flag(s_tap_bubble, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_clear_flag(s_tap_bubble, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_tap_bubble, LV_OBJ_FLAG_HIDDEN);
    s_tap_bubble_lbl = lv_label_create(s_tap_bubble);
    lv_obj_set_style_text_font(s_tap_bubble_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_tap_bubble_lbl, lv_color_hex(COL_TITLE), 0);
    lv_label_set_text(s_tap_bubble_lbl, "");
    lv_obj_clear_flag(s_tap_bubble_lbl, LV_OBJ_FLAG_CLICKABLE);
}
#endif

/* D9: tapping character starts chat when idle; never triggers barge-in. */
static void on_char_click(lv_event_t *e)
{
    (void)e;
#if LULU_UI_CHAR_IS_LULU
    /* handled by on_screen_pressed (whole companion screen) */
#else
    if (!s_in_call) start_chat();
#endif
}


#if LULU_UI_CHAR_IS_LULU
/* ---------- 3D Soma layout (approved ui-sim/lulu-prototype) ---------- */

static lv_obj_t *lulu_chip(lv_obj_t *parent)
{
    lv_obj_t *c = lv_obj_create(parent);
    lv_obj_set_style_bg_color(c, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_bg_opa(c, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(c, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(c, 1, 0);
    lv_obj_set_style_border_color(c, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_pad_all(c, 0, 0);
    lv_obj_set_style_shadow_width(c, 0, 0);
    lv_obj_clear_flag(c, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(c, LV_OBJ_FLAG_CLICKABLE);
    return c;
}

static lv_obj_t *lulu_tag(lv_obj_t *parent, const char *txt, uint32_t bg, uint32_t fg)
{
    lv_obj_t *t = lv_obj_create(parent);
    lv_obj_set_size(t, 54, 28);
    lv_obj_set_style_bg_color(t, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(t, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(t, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(t, 0, 0);
    lv_obj_set_style_pad_all(t, 0, 0);
    lv_obj_clear_flag(t, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_t *l = lv_label_create(t);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, lulu_font_14, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(fg), 0);
    lv_obj_center(l);
    return t;
}

static lv_obj_t *lulu_nav_btn(lv_obj_t *parent, const char *txt, int x, int w, lv_event_cb_t cb, bool on)
{
    lv_obj_t *b = lv_button_create(parent);
    lv_obj_set_size(b, w, 42);
    lv_obj_set_pos(b, x, 5);
    lv_obj_set_style_radius(b, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(b, lv_color_hex(COL_NAV_ON), 0);
    lv_obj_set_style_bg_opa(b, on ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(b, 0, 0);
    lv_obj_set_style_shadow_width(b, 0, 0);
    lv_obj_add_event_cb(b, cb, LV_EVENT_CLICKED, NULL);
    lv_obj_t *l = lv_label_create(b);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, lulu_font_18, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_text_color(l, lv_color_hex(on ? COL_XMAS_PINE : COL_MUTED), 0);
#else
    lv_obj_set_style_text_color(l, lv_color_hex(on ? COL_TITLE : COL_MUTED), 0);
#endif
    lv_obj_center(l);
    return b;
}

/* Place character + hero text; camera-on moves Lulu left/smaller so the
 * 200x150 preview on the right never overlaps it. */
static void lulu_apply_layout(bool cam)
{
    s_lulu_cam_layout = cam;
    s_lulu_cam_layout_valid = true;
    if (!s_lulu_img) return;
    if (cam) {
        lv_image_set_scale(s_lulu_img, 226);            /* 200x200 -> ~176x176 */
        lv_obj_set_pos(s_lulu_img, 14, 52);
        lv_obj_set_pos(s_hero_title, 224, 88);
        lv_obj_set_width(s_hero_title, 330);
        lv_obj_set_pos(s_hero_sub, 224, 130);
        lv_obj_set_width(s_hero_sub, 330);
        lv_obj_set_pos(s_task_pill, 224, 188);
        lv_obj_set_width(s_task_pill, 330);
#if LULU_UI_CHAR_IS_CHRISTMAS
        if (s_xmas_wave) lv_obj_set_pos(s_xmas_wave, 224, 186);
#endif
    } else {
        lv_image_set_scale(s_lulu_img, 256);
        lv_obj_set_pos(s_lulu_img, 56, 46);
        lv_obj_set_pos(s_hero_title, 308, 86);
        lv_obj_set_width(s_hero_title, 460);
        lv_obj_set_pos(s_hero_sub, 308, 128);
        lv_obj_set_width(s_hero_sub, 460);
        lv_obj_set_pos(s_task_pill, 308, 188);
        lv_obj_set_width(s_task_pill, 380);
#if LULU_UI_CHAR_IS_CHRISTMAS
        if (s_xmas_wave) lv_obj_set_pos(s_xmas_wave, 308, 186);
#endif
    }
}

static void lulu_restyle_companion(lv_obj_t *page)
{
    /* ---- top bar: "Soma" brand left, status + Wi-Fi chips, camera toggle right ---- */
    lv_obj_t *brand = lv_label_create(page);
    lv_label_set_text(brand, "Soma");
    lv_obj_set_style_text_font(brand, lulu_font_24, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_text_color(brand, lv_color_hex(COL_XMAS_BERRY), 0);
#else
    lv_obj_set_style_text_color(brand, lv_color_hex(COL_TITLE), 0);
#endif
    lv_obj_set_pos(brand, 24, 10);
    s_brand = brand;
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_t *xmas_badge = lv_obj_create(page);
    lv_obj_set_size(xmas_badge, 78, 26);
    lv_obj_set_pos(xmas_badge, 98, 13);
    lv_obj_set_style_radius(xmas_badge, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(xmas_badge, lv_color_hex(0xE5EFE9), 0);
    lv_obj_set_style_bg_opa(xmas_badge, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(xmas_badge, 1, 0);
    lv_obj_set_style_border_color(xmas_badge, lv_color_hex(0xC7DCCE), 0);
    lv_obj_set_style_pad_all(xmas_badge, 0, 0);
    lv_obj_set_style_shadow_width(xmas_badge, 0, 0);
    lv_obj_clear_flag(xmas_badge, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(xmas_badge, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_t *xb_lbl = lv_label_create(xmas_badge);
    lv_label_set_text(xb_lbl, "圣诞限定");
    lv_obj_set_style_text_font(xb_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(xb_lbl, lv_color_hex(COL_XMAS_PINE), 0);
    lv_obj_center(xb_lbl);
#endif

    lv_obj_t *bar = lv_obj_get_parent(s_status_lbl);

    s_net_chip = lulu_chip(bar);
    lv_obj_set_height(s_net_chip, 32);
    lv_obj_align(s_net_chip, LV_ALIGN_TOP_RIGHT, -142, 11);
    lv_obj_set_style_text_font(s_net_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_net_lbl, lv_color_hex(0x6E5744), 0);
    lv_obj_set_parent(s_net_lbl, s_net_chip);
    lv_obj_align(s_net_lbl, LV_ALIGN_LEFT_MID, 12, 0);

    s_status_chip = lulu_chip(bar);
    lv_obj_set_height(s_status_chip, 32);
    lv_obj_set_style_text_font(s_status_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_status_lbl, lv_color_hex(0x6E5744), 0);
    lv_obj_set_parent(s_status_lbl, s_status_chip);
    lv_obj_align(s_status_lbl, LV_ALIGN_LEFT_MID, 26, 0);
    lv_obj_set_parent(s_status_dot, s_status_chip);
    lv_obj_set_size(s_status_dot, 8, 8);
    lv_obj_align(s_status_dot, LV_ALIGN_LEFT_MID, 12, 0);
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(COL_MATCHA), 0);

    /* camera toggle sits at the far right of the top bar, matching 32px pill height */
    lv_obj_set_size(s_btn_cam, 112, 32);
    lv_obj_set_pos(s_btn_cam, 668, 11);
    lv_obj_set_style_bg_color(s_btn_cam, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_border_width(s_btn_cam, 1, 0);
    lv_obj_set_style_border_color(s_btn_cam, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_text_color(s_btn_cam_lbl, lv_color_hex(0x6E5744), 0);

    /* preview: white photo frame with cream border */
    lv_obj_set_size(s_cam_box, LULU_CAM_PREVIEW_W + 10, LULU_CAM_PREVIEW_H + 10);
    lv_obj_set_pos(s_cam_box, 570, 78);
    lv_obj_set_style_bg_color(s_cam_box, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_radius(s_cam_box, 20, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_border_width(s_cam_box, 3, 0);
    lv_obj_set_style_border_color(s_cam_box, lv_color_hex(COL_XMAS_BERRY), 0);
    lv_obj_set_style_outline_width(s_cam_box, 2, 0);
    lv_obj_set_style_outline_color(s_cam_box, lv_color_hex(COL_XMAS_GOLD), 0);
    lv_obj_set_style_outline_pad(s_cam_box, 1, 0);
#else
    lv_obj_set_style_border_width(s_cam_box, 2, 0);
    lv_obj_set_style_border_color(s_cam_box, lv_color_hex(COL_BORDER), 0);
#endif
    lv_obj_set_style_radius(s_cam_img, 14, 0);
    lv_obj_set_style_clip_corner(s_cam_img, true, 0);

    /* ---- hero ---- */
    lv_obj_set_style_text_font(s_hero_title, lulu_font_24, 0);
    lv_obj_set_style_text_color(s_hero_title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_style_text_font(s_hero_sub, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_hero_sub, lv_color_hex(COL_MUTED), 0);
    lv_obj_set_style_bg_color(s_task_pill, lv_color_hex(COL_PILL_SOFT), 0);
    lv_obj_set_style_border_width(s_task_pill, 1, 0);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_set_style_border_color(s_task_pill, lv_color_hex(0xF0CFC6), 0);
    lv_obj_set_height(s_task_pill, 34);
    /* Berry-red speaking waveform shown during CHAR_REPLY */
    s_xmas_wave = lv_obj_create(page);
    lv_obj_remove_style_all(s_xmas_wave);
    lv_obj_set_size(s_xmas_wave, 134, 40);
    lv_obj_set_pos(s_xmas_wave, 330, 188);
    lv_obj_clear_flag(s_xmas_wave, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_clear_flag(s_xmas_wave, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_xmas_wave, LV_OBJ_FLAG_HIDDEN);
    for (int i = 0; i < 9; i++) {
        lv_obj_t *b = lv_obj_create(s_xmas_wave);
        lv_obj_remove_style_all(b);
        lv_obj_set_size(b, 8, 16);
        lv_obj_set_pos(b, i * 15, 12);
        lv_obj_set_style_radius(b, LV_RADIUS_CIRCLE, 0);
        uint32_t c = (i == 0 || i == 8) ? 0xE8A095 : ((i == 1 || i == 7) ? 0xDA7465 : COL_XMAS_BERRY);
        lv_obj_set_style_bg_color(b, lv_color_hex(c), 0);
        lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
        lv_obj_clear_flag(b, LV_OBJ_FLAG_CLICKABLE);
        s_xmas_bars[i] = b;
    }
#else
    lv_obj_set_style_border_color(s_task_pill, lv_color_hex(0xF3DFC2), 0);
    lv_obj_set_height(s_task_pill, 34);
#endif

    /* ---- captions: pill tags for 你 / Soma with subtle warm divider ---- */
    lv_obj_t *cap = lv_obj_get_parent(s_user_cap);
    lv_obj_set_size(cap, 760, 130);
    lv_obj_set_pos(cap, 20, 258);
    lv_obj_set_style_radius(cap, 22, 0);
    lv_obj_set_style_pad_all(cap, 16, 0);
    lv_obj_add_flag(s_u_tag, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(s_a_tag, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *ut = lulu_tag(cap, "你", 0xF1E8DA, COL_TAG_YOU);
    lv_obj_set_pos(ut, 0, 0);
    lv_obj_t *cap_div = lv_obj_create(cap);
    lv_obj_remove_style_all(cap_div);
    lv_obj_set_size(cap_div, 724, 1);
    lv_obj_set_pos(cap_div, 0, 38);
    lv_obj_set_style_bg_color(cap_div, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_bg_opa(cap_div, LV_OPA_COVER, 0);
    lv_obj_clear_flag(cap_div, LV_OBJ_FLAG_CLICKABLE);
#if LULU_UI_CHAR_IS_CHRISTMAS
    lv_obj_t *at = lulu_tag(cap, "Soma", 0xFBE9E5, COL_XMAS_BERRY);
    lv_obj_set_pos(at, 0, 48);
    /* Thin red-green-cream candy-cane top stripe along the caption card */
    lv_obj_t *stripe = lv_obj_create(page);
    lv_obj_remove_style_all(stripe);
    lv_obj_set_size(stripe, 720, 5);
    lv_obj_set_pos(stripe, 40, 258);
    lv_obj_set_style_radius(stripe, 3, 0);
    lv_obj_set_style_clip_corner(stripe, true, 0);
    lv_obj_clear_flag(stripe, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_clear_flag(stripe, LV_OBJ_FLAG_SCROLLABLE);
    static const uint32_t cc_cols[4] = { 0xC94A38, 0xFFFDF8, 0x2F5D46, 0xFFFDF8 };
    for (int i = 0; i < 36; i++) {
        lv_obj_t *seg = lv_obj_create(stripe);
        lv_obj_remove_style_all(seg);
        lv_obj_set_size(seg, 20, 5);
        lv_obj_set_pos(seg, i * 20, 0);
        lv_obj_set_style_bg_color(seg, lv_color_hex(cc_cols[i & 3]), 0);
        lv_obj_set_style_bg_opa(seg, LV_OPA_COVER, 0);
        lv_obj_clear_flag(seg, LV_OBJ_FLAG_CLICKABLE);
    }
#else
    lv_obj_t *at = lulu_tag(cap, "Soma", 0xFDE7CC, COL_TANG_DEEP);
    lv_obj_set_pos(at, 0, 48);
#endif
    lv_obj_set_pos(s_user_cap, 72, 2);
    lv_obj_set_size(s_user_cap, 652, 28);
    lv_obj_set_pos(s_asst_cap, 72, 48);
    lv_obj_set_size(s_asst_cap, 652, 50);

    /* ---- bottom: light nav pill (首页 / 任务 / 地图 / 设置) + unified action cluster on right ---- */
    lv_obj_set_size(s_dock, 392, 54);
    lv_obj_set_pos(s_dock, 20, 404);
    lv_obj_set_style_radius(s_dock, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_dock, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_pad_all(s_dock, 0, 0);
    uint32_t n = lv_obj_get_child_count(s_dock);
    for (uint32_t i = 0; i < n; i++) {
        lv_obj_t *c = lv_obj_get_child(s_dock, i);
        if (c != s_btn_start && c != s_btn_end && c != s_btn_mute) lv_obj_add_flag(c, LV_OBJ_FLAG_HIDDEN);
    }
    /* 首页 / 任务 / 地图 / 设置: four 90 px items, 6 px outer pad, 6 px gaps */
    s_nav_items[0] = lulu_nav_btn(s_dock, "首页", 6, 90, on_to_home, true);
    s_nav_items[1] = lulu_nav_btn(s_dock, "任务", 102, 90, on_to_tasks, false);
    s_nav_items[2] = lulu_nav_btn(s_dock, "地图", 198, 90, on_to_map, false);
    s_nav_items[3] = lulu_nav_btn(s_dock, "设置", 294, 90, on_to_settings, false);

    /* Right cluster: [勿扰 / 闭麦] (466..580) + [开始聊天 / 结束聊天] (592..780) */
    lv_obj_set_parent(s_btn_start, page);
    lv_obj_set_parent(s_btn_end, page);
    lv_obj_set_parent(s_btn_mute, page);
    lv_obj_set_size(s_btn_dnd, 114, 54);
    lv_obj_set_pos(s_btn_dnd, 466, 404);
    lv_obj_set_style_border_width(s_btn_dnd, 1, 0);
    lv_obj_set_style_text_font(s_btn_dnd_lbl, lulu_font_18, 0);
    refresh_dnd_btn();

    lv_obj_set_size(s_btn_start, 188, 54);
    lv_obj_set_pos(s_btn_start, 592, 404);
    lv_obj_set_style_bg_color(s_btn_start, lv_color_hex(COL_TANG), 0);

    lv_obj_set_size(s_btn_end, 188, 54);
    lv_obj_set_pos(s_btn_end, 592, 404);
    lv_obj_set_style_bg_color(s_btn_end, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_border_width(s_btn_end, 1, 0);
    lv_obj_set_style_border_color(s_btn_end, lv_color_hex(0xE8B8AA), 0);
    lv_obj_set_style_text_color(lv_obj_get_child(s_btn_end, 0), lv_color_hex(COL_END), 0);

    lv_obj_set_size(s_btn_mute, 114, 54);
    lv_obj_set_pos(s_btn_mute, 466, 404);
    lv_obj_set_style_bg_color(s_btn_mute, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_border_width(s_btn_mute, 1, 0);
    lv_obj_set_style_border_color(s_btn_mute, lv_color_hex(COL_BORDER), 0);

#if LULU_UI_CHAR_IS_CHRISTMAS
    /* Mini 3D Christmas tree (96x146 RGB565, #FBF6EC background) on the right,
     * vertically centered between the top bar and the caption card. */
    s_xmas_tree = lv_image_create(page);
    lv_image_set_src(s_xmas_tree, &xmas_tree_img);
    lv_obj_set_pos(s_xmas_tree, 672, 92);
    lv_obj_clear_flag(s_xmas_tree, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_clear_flag(s_xmas_tree, LV_OBJ_FLAG_SCROLLABLE);
    if (cam_ui_visible()) lv_obj_add_flag(s_xmas_tree, LV_OBJ_FLAG_HIDDEN);
#endif

    lulu_apply_layout(cam_ui_visible());
}

/* chips hug their labels; called after label text updates.
 * lv_obj_align() re-sets the align style every call, which invalidates the chip,
 * so only touch the chips when their size actually changed. */
static void lulu_fit_chips(void)
{
    if (s_net_chip) {
        lv_obj_update_layout(s_net_lbl);
        int32_t w = lv_obj_get_width(s_net_lbl) + 24;
        if (lv_obj_get_width(s_net_chip) != w) {
            lv_obj_set_width(s_net_chip, w);
            lv_obj_align(s_net_chip, LV_ALIGN_TOP_RIGHT, -142, 11);
        }
    }
    if (s_status_chip) {
        lv_obj_update_layout(s_status_lbl);
        int32_t w = lv_obj_get_width(s_status_lbl) + 40;
        if (lv_obj_get_width(s_status_chip) != w) {
            lv_obj_set_width(s_status_chip, w);
            lv_obj_align_to(s_status_chip, s_net_chip, LV_ALIGN_OUT_LEFT_MID, -10, 0);
        } else if (s_net_chip) {
            /* keep the status chip glued to the net chip if the net chip moved */
            lv_area_t a, b;
            lv_obj_get_coords(s_status_chip, &a);
            lv_obj_get_coords(s_net_chip, &b);
            if (a.x2 != b.x1 - 1 - 10) {
                lv_obj_align_to(s_status_chip, s_net_chip, LV_ALIGN_OUT_LEFT_MID, -10, 0);
            }
        }
    }
}
#endif /* LULU_UI_CHAR_IS_LULU */

static void build_top_bar(lv_obj_t *parent)
{
    lv_obj_t *bar = lv_obj_create(parent);
    lv_obj_set_size(bar, 800, 48);
    lv_obj_set_pos(bar, 0, 0);
    lv_obj_set_style_bg_opa(bar, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(bar, 0, 0);
    lv_obj_set_style_pad_all(bar, 0, 0);
    lv_obj_clear_flag(bar, LV_OBJ_FLAG_SCROLLABLE);

    s_status_dot = lv_obj_create(bar);
    lv_obj_set_size(s_status_dot, 12, 12);
    lv_obj_set_pos(s_status_dot, 22, 18);
    lv_obj_set_style_radius(s_status_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(s_status_dot, 0, 0);
    lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(COL_ACCENT), 0);

    s_status_lbl = lv_label_create(bar);
    lv_obj_set_style_text_font(s_status_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_status_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(s_status_lbl, 42, 12);
    lv_label_set_text(s_status_lbl, "待机");

    s_net_lbl = lv_label_create(bar);
    lv_obj_set_style_text_font(s_net_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_net_lbl, lv_color_hex(COL_MUTED), 0);
    lv_obj_align(s_net_lbl, LV_ALIGN_TOP_RIGHT, -20, 14);
    lv_label_set_text(s_net_lbl, "Wi-Fi 连接中…");
}

static void build_companion(lv_obj_t *page)
{
    build_top_bar(page);

    /* Left: character (compile-time choice: 3D Lulu sprite or live lavender bear Xiaoban) */
#if LULU_UI_CHAR_IS_LULU
    s_lulu_img = lv_image_create(page);
    lv_image_set_src(s_lulu_img, lulu_player_current_dsc());
    lv_image_set_pivot(s_lulu_img, 0, 0);
    lv_obj_set_pos(s_lulu_img, 61, 40);
    lv_obj_add_flag(s_lulu_img, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_lulu_img, on_char_click, LV_EVENT_CLICKED, NULL);
#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
    s_mouth_img = lv_image_create(page);
    lv_image_set_src(s_mouth_img, shiba_mouth_overlays[SHIBA_MOUTH_CLOSED]);
    lv_image_set_pivot(s_mouth_img, 0, 0);
    lv_obj_set_pos(s_mouth_img, 61 + SHIBA_MOUTH_ROI_X, 40 + SHIBA_MOUTH_ROI_Y);
    lv_obj_add_flag(s_mouth_img, LV_OBJ_FLAG_HIDDEN);
    lv_obj_clear_flag(s_mouth_img, LV_OBJ_FLAG_CLICKABLE);
#endif
    s_prov_banner = lv_obj_create(page);
    lv_obj_set_size(s_prov_banner, 760, 44);
    lv_obj_set_pos(s_prov_banner, 20, 8);
    lv_obj_set_style_bg_color(s_prov_banner, lv_color_hex(0x3D2B1F), 0);
    lv_obj_set_style_bg_opa(s_prov_banner, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(s_prov_banner, 12, 0);
    lv_obj_set_style_border_width(s_prov_banner, 0, 0);
    lv_obj_set_style_pad_all(s_prov_banner, 8, 0);
    lv_obj_add_flag(s_prov_banner, LV_OBJ_FLAG_HIDDEN);
    lv_obj_clear_flag(s_prov_banner, LV_OBJ_FLAG_SCROLLABLE);
    s_prov_banner_lbl = lv_label_create(s_prov_banner);
    lv_label_set_text(s_prov_banner_lbl, "配网热点");
    lv_obj_set_style_text_font(s_prov_banner_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_prov_banner_lbl, lv_color_hex(0xFFFFFF), 0);
#else
    s_char_buf = lv_draw_buf_create(CHAR_SIZE, CHAR_SIZE, LV_COLOR_FORMAT_RGB565, LV_STRIDE_AUTO);
    s_char_canvas = lv_canvas_create(page);
    lv_canvas_set_draw_buf(s_char_canvas, s_char_buf);
    lv_obj_set_size(s_char_canvas, CHAR_SIZE, CHAR_SIZE);
    lv_obj_set_pos(s_char_canvas, 22, 54);
    lv_obj_add_flag(s_char_canvas, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_char_canvas, on_char_click, LV_EVENT_CLICKED, NULL);
    draw_char();
#endif

    /* Center: Hero Chinese title + subtitle + worker/task badge */
    s_hero_title = lv_label_create(page);
    lv_obj_set_style_text_font(s_hero_title, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_hero_title, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_hero_title, LV_LABEL_LONG_DOT);
    lv_obj_set_width(s_hero_title, 326);
    lv_obj_set_pos(s_hero_title, 238, 74);
    lv_label_set_text(s_hero_title, "Soma 在线");

    s_hero_sub = lv_label_create(page);
    lv_obj_set_style_text_font(s_hero_sub, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_hero_sub, lv_color_hex(COL_MUTED), 0);
    lv_label_set_long_mode(s_hero_sub, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_hero_sub, 326);
    lv_obj_set_pos(s_hero_sub, 238, 110);
    lv_label_set_text(s_hero_sub, "轻触开始聊天，或喊“Soma / 你好 Soma”");

    s_task_pill = lv_obj_create(page);
    lv_obj_set_size(s_task_pill, 316, 36);
    lv_obj_set_pos(s_task_pill, 238, 168);
    lv_obj_set_style_bg_color(s_task_pill, lv_color_hex(COL_PILL_GRAY), 0);
    lv_obj_set_style_bg_opa(s_task_pill, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(s_task_pill, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(s_task_pill, 0, 0);
    lv_obj_set_style_pad_hor(s_task_pill, 14, 0);
    lv_obj_set_style_pad_ver(s_task_pill, 0, 0);
    lv_obj_clear_flag(s_task_pill, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_task_pill, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_task_pill, on_to_tasks, LV_EVENT_CLICKED, NULL);

    s_task_pill_lbl = lv_label_create(s_task_pill);
    lv_obj_set_style_text_font(s_task_pill_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_task_pill_lbl, lv_color_hex(COL_MUTED), 0);
    lv_label_set_long_mode(s_task_pill_lbl, LV_LABEL_LONG_SCROLL_CIRCULAR);
    lv_obj_set_width(s_task_pill_lbl, 286);
    lv_obj_center(s_task_pill_lbl);
    lv_label_set_text(s_task_pill_lbl, "Soma 在想事情");

    /* Right below Wi-Fi: compact Camera ON/OFF toggle + inline 200x150 RGB565 preview box */
    s_btn_dnd = make_pill_btn(page, "勿扰", COL_PILL_SOFT, COL_TITLE, 96, 34, on_dnd, NULL);
    lv_obj_set_pos(s_btn_dnd, 548, 48);
    s_btn_dnd_lbl = lv_obj_get_child(s_btn_dnd, 0);
    refresh_dnd_btn();

    s_btn_cam = make_pill_btn(page, "相机: 关", COL_PILL_SOFT, COL_TITLE, 128, 34, on_toggle_camera, NULL);
    lv_obj_set_pos(s_btn_cam, 652, 48);
    s_btn_cam_lbl = lv_obj_get_child(s_btn_cam, 0);

    s_cam_box = lv_obj_create(page);
    lv_obj_set_size(s_cam_box, LULU_CAM_PREVIEW_W + 4, LULU_CAM_PREVIEW_H + 4);
    lv_obj_set_pos(s_cam_box, 576, 88);
    lv_obj_set_style_bg_color(s_cam_box, lv_color_hex(0x232036), 0);
    lv_obj_set_style_bg_opa(s_cam_box, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(s_cam_box, 12, 0);
    lv_obj_set_style_border_width(s_cam_box, 2, 0);
    lv_obj_set_style_border_color(s_cam_box, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_pad_all(s_cam_box, 0, 0);
    lv_obj_set_style_clip_corner(s_cam_box, true, 0);
    lv_obj_clear_flag(s_cam_box, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_cam_box, LV_OBJ_FLAG_HIDDEN);

    s_cam_disp_buf = heap_caps_calloc(1, LULU_CAM_PREVIEW_W * LULU_CAM_PREVIEW_H * sizeof(uint16_t),
                                      MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    memset(&s_cam_img_dsc, 0, sizeof(s_cam_img_dsc));
    s_cam_img_dsc.header.cf = LV_COLOR_FORMAT_RGB565;
    s_cam_img_dsc.header.w = LULU_CAM_PREVIEW_W;
    s_cam_img_dsc.header.h = LULU_CAM_PREVIEW_H;
    s_cam_img_dsc.header.stride = LULU_CAM_PREVIEW_W * 2;
    s_cam_img_dsc.data_size = LULU_CAM_PREVIEW_W * LULU_CAM_PREVIEW_H * 2;
    s_cam_img_dsc.data = (const uint8_t *)s_cam_disp_buf;

    s_cam_img = lv_image_create(s_cam_box);
    lv_image_set_src(s_cam_img, &s_cam_img_dsc);
    lv_obj_center(s_cam_img);
    lv_obj_add_flag(s_cam_img, LV_OBJ_FLAG_HIDDEN);

    s_cam_status_lbl = lv_label_create(s_cam_box);
    lv_obj_set_style_text_font(s_cam_status_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_cam_status_lbl, lv_color_hex(0xFFFFFF), 0);
    lv_obj_center(s_cam_status_lbl);
    lv_label_set_text(s_cam_status_lbl, "正在启动相机…");

    /* Captions card */
    lv_obj_t *cap = lv_obj_create(page);
    lv_obj_set_size(cap, 760, 122);
    lv_obj_set_pos(cap, 20, 266);
    style_card(cap);

    lv_obj_t *u_tag = lv_label_create(cap);
#if LULU_UI_CHAR_IS_LULU
    s_u_tag = u_tag;
#endif
    lv_label_set_text(u_tag, "你");
    lv_obj_set_style_text_font(u_tag, lulu_font_14, 0);
    lv_obj_set_style_text_color(u_tag, lv_color_hex(COL_ACCENT), 0);
    lv_obj_set_pos(u_tag, 0, 4);

    s_user_cap = lv_label_create(cap);
    lv_obj_set_style_text_font(s_user_cap, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_user_cap, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_user_cap, LV_LABEL_LONG_DOT);
    lv_obj_set_size(s_user_cap, 666, 28);
    lv_obj_set_pos(s_user_cap, 64, 0);
    lv_label_set_text(s_user_cap, "……");

    lv_obj_t *a_tag = lv_label_create(cap);
#if LULU_UI_CHAR_IS_LULU
    s_a_tag = a_tag;
#endif
    lv_label_set_text(a_tag, "Soma");
    lv_obj_set_style_text_font(a_tag, lulu_font_14, 0);
    lv_obj_set_style_text_color(a_tag, lv_color_hex(COL_WORK), 0);
    lv_obj_set_pos(a_tag, 0, 46);

    s_asst_cap = lv_label_create(cap);
    lv_obj_set_style_text_font(s_asst_cap, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_asst_cap, lv_color_hex(COL_TEXT), 0);
    lv_label_set_long_mode(s_asst_cap, LV_LABEL_LONG_WRAP);
    lv_obj_set_size(s_asst_cap, 666, 52);
    lv_obj_set_pos(s_asst_cap, 64, 42);
    lv_label_set_text(s_asst_cap, "轻触「开始聊天」或喊「Soma / 你好 Soma」");

    /* Bottom capsule dock */
    lv_obj_t *dock = lv_obj_create(page);
#if LULU_UI_CHAR_IS_LULU
    s_dock = dock;
#endif
    lv_obj_set_size(dock, 760, 68);
    lv_obj_set_pos(dock, 20, 400);
    style_card(dock);
    lv_obj_set_style_radius(dock, 24, 0);
    lv_obj_set_style_pad_all(dock, 7, 0);

    s_btn_start = make_pill_btn(dock, "开始聊天", COL_IDLE_BTN, 0xFFFFFF, 180, HIT_H, on_start, NULL);
    lv_obj_set_pos(s_btn_start, 8, 0);

    s_btn_end = make_pill_btn(dock, "结束聊天", COL_END, 0xFFFFFF, 168, HIT_H, on_end, NULL);
    lv_obj_set_pos(s_btn_end, 8, 0);
    lv_obj_add_flag(s_btn_end, LV_OBJ_FLAG_HIDDEN);

    s_btn_mute = make_pill_btn(dock, "闭麦", COL_PILL_GRAY, COL_TITLE, 136, HIT_H, on_mute, NULL);
    lv_obj_set_pos(s_btn_mute, 190, 0);
    lv_obj_add_flag(s_btn_mute, LV_OBJ_FLAG_HIDDEN);
    s_btn_mute_lbl = lv_obj_get_child(s_btn_mute, 0);

    lv_obj_t *btn_hist = make_pill_btn(dock, "这次的聊天", COL_PILL_SOFT, COL_TITLE, 160, HIT_H, on_to_tasks, NULL);
    lv_obj_set_pos(btn_hist, 444, 0);

    lv_obj_t *btn_set = make_pill_btn(dock, "设置", COL_PILL_GRAY, COL_TITLE, 118, HIT_H, on_to_settings, NULL);
    lv_obj_set_pos(btn_set, 616, 0);

#if LULU_UI_CHAR_IS_LULU
    lulu_restyle_companion(page);
#endif
}

static void build_tasks(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "任务");
    lv_obj_set_style_text_font(title, lulu_font_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 18);

    lv_obj_t *card = lv_obj_create(page);
    lv_obj_set_size(card, 752, 330);
    lv_obj_set_pos(card, 24, 62);
    style_card(card);
    lv_obj_add_flag(card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(card, LV_DIR_VER);
    s_task_list_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_task_list_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_task_list_lbl, lv_color_hex(COL_TITLE), 0);
    lv_label_set_long_mode(s_task_list_lbl, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_task_list_lbl, 720);
    lv_label_set_text(s_task_list_lbl, "还没有聊天记录，轻触「开始聊天」或喊「Soma / 你好 Soma」吧。");

    lv_obj_t *back = make_pill_btn(page, "返回", COL_ACCENT, 0xFFFFFF, 140, HIT_H, on_to_home, NULL);
    lv_obj_set_pos(back, 24, 410);
}

/* Settings > 音频: volume slider / -/+ buttons. Live while dragging, saved to
 * NVS and reported to the gateway once on release (same report as VOL-/+ keys). */
static void settings_apply_volume(int v, bool persist)
{
    if (v < 0) v = 0;
    if (v > 100) v = 100;
    lulu_audio_set_volume((uint8_t)v);
    if (persist) {
        lulu_config_set_volume((uint8_t)v);
        char *json = lulu_json_volume(v);
        if (json) {
            lulu_ws_send_text(json);
            free(json);
        }
        notify_audio_settings();
    }
    if (s_vol_slider && lv_slider_get_value(s_vol_slider) != v) {
        lv_slider_set_value(s_vol_slider, v, LV_ANIM_OFF);
    }
}

static void on_volume_slider(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    int v = lv_slider_get_value(s_vol_slider);
    settings_apply_volume(v, code == LV_EVENT_RELEASED || code == LV_EVENT_PRESS_LOST);
}

static void on_volume_step(lv_event_t *e)
{
    int step = (int)(intptr_t)lv_event_get_user_data(e);
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    settings_apply_volume((int)cfg.volume + step, true);
}

static lv_obj_t *settings_section_title(lv_obj_t *card, const char *txt)
{
    lv_obj_t *h = lv_label_create(card);
    lv_label_set_text(h, txt);
    lv_obj_set_style_text_font(h, lulu_font_24, 0);
    lv_obj_set_style_text_color(h, lv_color_hex(COL_ACCENT), 0);
    lv_obj_set_pos(h, 0, 0);
    return h;
}

static lv_obj_t *s_btn_ann[3];
static lv_obj_t *s_btn_ann_lbl[3];

static void refresh_announce_btns(void)
{
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    for (int i = 0; i < 3; i++) {
        if (!s_btn_ann[i]) continue;
        bool sel = (cfg.announce_mode == (uint8_t)i);
        set_bg_color_if_changed(s_btn_ann[i], sel ? COL_ACCENT : COL_PILL_SOFT);
        if (s_btn_ann_lbl[i]) set_text_color_if_changed(s_btn_ann_lbl[i], sel ? 0xFFFFFF : COL_TITLE);
    }
}

static void on_announce_mode(lv_event_t *e)
{
    uint8_t mode = (uint8_t)(intptr_t)lv_event_get_user_data(e);
    lulu_config_set_announce_mode(mode);
    refresh_announce_btns();
    notify_audio_settings();
    ESP_LOGI(TAG, "announce mode=%s", lulu_announce_mode_str(mode));
}

static void refresh_quiet_btn(void)
{
    if (!s_btn_quiet || !s_btn_quiet_lbl) return;
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    bool en = cfg.quiet_hours_enabled;
    set_label_if_changed(s_btn_quiet_lbl, en ? "已开启" : "已关闭");
#if LULU_UI_CHAR_IS_LULU
    set_bg_color_if_changed(s_btn_quiet, en ? COL_MATCHA : COL_PILL_GRAY);
#else
    set_bg_color_if_changed(s_btn_quiet, en ? COL_LISTEN : COL_PILL_GRAY);
#endif
    set_text_color_if_changed(s_btn_quiet_lbl, en ? 0xFFFFFF : COL_MUTED);
}

static void on_toggle_quiet_hours(lv_event_t *e)
{
    (void)e;
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    bool next = !cfg.quiet_hours_enabled;
    lulu_config_set_quiet_hours_enabled(next);
    refresh_quiet_btn();
    update_led();
    notify_audio_settings();
    ESP_LOGI(TAG, "quiet_hours_enabled=%d", (int)next);
}

static void build_settings(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "设置");
    lv_obj_set_style_text_font(title, lulu_font_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 16);

    /* Left card: 音频与陪伴 (428x334, pad 16 -> 396x302 inner) */
    lv_obj_t *acard = lv_obj_create(page);
    lv_obj_set_size(acard, 428, 334);
    lv_obj_set_pos(acard, 20, 58);
    style_card(acard);
    lv_obj_set_style_pad_all(acard, 16, 0);
    settings_section_title(acard, "音频与陪伴");

    s_audio_lbl = lv_label_create(acard);
    lv_obj_set_style_text_font(s_audio_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_audio_lbl, lv_color_hex(COL_MUTED), 0);
    lv_label_set_long_mode(s_audio_lbl, LV_LABEL_LONG_DOT);
    lv_obj_set_width(s_audio_lbl, 396);
    lv_obj_set_pos(s_audio_lbl, 0, 38);
    lv_label_set_text(s_audio_lbl, "音量：--");

    /* Row 1: Volume slider + inline 播报音 toggle */
    lv_obj_t *vol_minus = make_pill_btn(acard, "-", COL_PILL_GRAY, COL_TITLE, 46, 44,
                                       on_volume_step, (void *)(intptr_t)-5);
    lv_obj_set_pos(vol_minus, 0, 64);
    lv_obj_t *vol_plus = make_pill_btn(acard, "+", COL_PILL_GRAY, COL_TITLE, 46, 44,
                                      on_volume_step, (void *)(intptr_t)5);
    lv_obj_set_pos(vol_plus, 218, 64);

    s_vol_slider = lv_slider_create(acard);
    lv_obj_set_size(s_vol_slider, 152, 16);
    lv_obj_set_pos(s_vol_slider, 56, 78);
    lv_slider_set_range(s_vol_slider, 0, 100);
    lv_obj_set_ext_click_area(s_vol_slider, 16);
    lv_obj_set_style_bg_color(s_vol_slider, lv_color_hex(COL_PILL_GRAY), LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_vol_slider, lv_color_hex(COL_ACCENT), LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(s_vol_slider, lv_color_hex(COL_ACCENT), LV_PART_KNOB);
    lv_obj_set_style_pad_all(s_vol_slider, 7, LV_PART_KNOB);
    {
        lulu_config_t cfg;
        lulu_config_get(&cfg);
        lv_slider_set_value(s_vol_slider, cfg.volume, LV_ANIM_OFF);
    }
    lv_obj_add_event_cb(s_vol_slider, on_volume_slider, LV_EVENT_VALUE_CHANGED, NULL);
    lv_obj_add_event_cb(s_vol_slider, on_volume_slider, LV_EVENT_RELEASED, NULL);
    lv_obj_add_event_cb(s_vol_slider, on_volume_slider, LV_EVENT_PRESS_LOST, NULL);

    s_btn_spk = make_pill_btn(acard, "播报音 开", COL_LISTEN, 0xFFFFFF, 120, 44, on_toggle_speaker, NULL);
    lv_obj_set_pos(s_btn_spk, 276, 64);
    s_btn_spk_lbl = lv_obj_get_child(s_btn_spk, 0);
    lv_obj_set_style_text_font(s_btn_spk_lbl, lulu_font_14, 0);

    /* Subtle warm divider */
    lv_obj_t *sdiv = lv_obj_create(acard);
    lv_obj_remove_style_all(sdiv);
    lv_obj_set_size(sdiv, 396, 1);
    lv_obj_set_pos(sdiv, 0, 120);
    lv_obj_set_style_bg_color(sdiv, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_bg_opa(sdiv, LV_OPA_COVER, 0);
    lv_obj_clear_flag(sdiv, LV_OBJ_FLAG_CLICKABLE);

    /* Row 2: 主动开口 (off / results / auto) */
    lv_obj_t *ann_lbl = lv_label_create(acard);
    lv_label_set_text(ann_lbl, "主动开口");
    lv_obj_set_style_text_font(ann_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(ann_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(ann_lbl, 0, 144);
    static const char *const ann_txt[3] = { "关", "仅结果", "自动" };
    for (int i = 0; i < 3; i++) {
        s_btn_ann[i] = make_pill_btn(acard, ann_txt[i], COL_PILL_SOFT, COL_TITLE, 88, 42,
                                     on_announce_mode, (void *)(intptr_t)i);
        lv_obj_set_pos(s_btn_ann[i], 116 + i * 96, 134);
        s_btn_ann_lbl[i] = lv_obj_get_child(s_btn_ann[i], 0);
        lv_obj_set_style_text_font(s_btn_ann_lbl[i], lulu_font_14, 0);
    }
    refresh_announce_btns();

    /* Row 3: 夜间静音 (23:00-07:00) */
    lv_obj_t *q_lbl = lv_label_create(acard);
    lv_label_set_text(q_lbl, "夜间静音");
    lv_obj_set_style_text_font(q_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(q_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(q_lbl, 0, 192);
    lv_obj_t *q_sub = lv_label_create(acard);
    lv_label_set_text(q_sub, "23:00–07:00");
    lv_obj_set_style_text_font(q_sub, lulu_font_14, 0);
    lv_obj_set_style_text_color(q_sub, lv_color_hex(COL_MUTED), 0);
    lv_obj_set_pos(q_sub, 0, 216);
    s_btn_quiet = make_pill_btn(acard, "已开启", COL_LISTEN, 0xFFFFFF, 120, 42, on_toggle_quiet_hours, NULL);
    lv_obj_set_pos(s_btn_quiet, 276, 190);
    s_btn_quiet_lbl = lv_obj_get_child(s_btn_quiet, 0);
    lv_obj_set_style_text_font(s_btn_quiet_lbl, lulu_font_14, 0);
    refresh_quiet_btn();

    /* Row 4: 勿扰模式 shortcut (synced with Home 勿扰) */
    lv_obj_t *d_lbl = lv_label_create(acard);
    lv_label_set_text(d_lbl, "勿扰模式");
    lv_obj_set_style_text_font(d_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(d_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(d_lbl, 0, 256);
    s_btn_settings_dnd = make_pill_btn(acard, "已关闭", COL_PILL_GRAY, COL_MUTED, 120, 42, on_dnd, NULL);
    lv_obj_set_pos(s_btn_settings_dnd, 276, 246);
    s_btn_settings_dnd_lbl = lv_obj_get_child(s_btn_settings_dnd, 0);
    lv_obj_set_style_text_font(s_btn_settings_dnd_lbl, lulu_font_14, 0);
    refresh_dnd_btn();

    /* Right card: 设备与网络 (318x334, pad 16 -> 286x302 inner) */
    lv_obj_t *card = lv_obj_create(page);
    lv_obj_set_size(card, 318, 334);
    lv_obj_set_pos(card, 462, 58);
    style_card(card);
    lv_obj_set_style_pad_all(card, 16, 0);
    settings_section_title(card, "设备与网络");
    s_settings_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_settings_lbl, lulu_font_14, 0);
    lv_obj_set_style_text_color(s_settings_lbl, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_style_text_line_space(s_settings_lbl, 8, 0);
    lv_label_set_long_mode(s_settings_lbl, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(s_settings_lbl, 286);
    lv_obj_set_pos(s_settings_lbl, 0, 44);
    lv_label_set_text(s_settings_lbl, "正在读取连接状态…");

    s_pair_lbl = lv_label_create(card);
    lv_obj_set_style_text_font(s_pair_lbl, lulu_font_24, 0);
    lv_obj_set_style_text_color(s_pair_lbl, lv_color_hex(COL_WORK), 0);
    lv_obj_set_pos(s_pair_lbl, 0, 210);
    set_label_if_changed(s_pair_lbl, "");

    s_btn_reprov = make_pill_btn(card, "重新配网", COL_TANG, 0xFFFFFF, 160, 44, on_reprovision, NULL);
    lv_obj_set_pos(s_btn_reprov, 0, 260);
    lv_obj_set_style_text_font(lv_obj_get_child(s_btn_reprov, 0), lulu_font_14, 0);

#if LULU_UI_CHAR_IS_LULU
    lv_obj_t *back = make_pill_btn(page, "返回", COL_TANG, 0xFFFFFF, 140, 52, on_to_home, NULL);
#else
    lv_obj_t *back = make_pill_btn(page, "返回", COL_ACCENT, 0xFFFFFF, 140, 52, on_to_home, NULL);
#endif
    lv_obj_set_pos(back, 20, 406);
    lv_obj_t *diag = make_pill_btn(page, "自测", COL_CARD, COL_TITLE, 140, 52, on_to_diag, NULL);
    lv_obj_set_pos(diag, 176, 406);
    lv_obj_set_style_border_width(diag, 1, 0);
    lv_obj_set_style_border_color(diag, lv_color_hex(COL_BORDER), 0);
}


static void refresh_map_page(void);

/* ============ 书房 · 实时感知 (floor plan + single-node live Wi-Fi CSI overlay) ============ */
#define MAP_WAVE_COL    0xE08A3C   /* warm amber */
#define MAP_MOVE_COL    0xE08A3C   /* 活动 */
#define MAP_STILL_COL   0x6EA86B   /* 静坐 */
#define MAP_EMPTY_COL   0xD9CFC2   /* 无人 */
#define MAP_CAL_COL     0xD8A24A   /* 校准中 */

/* Korvo-1 sits on the right side of the study desk in the floor plan. */
#define MAP_KORVO_X     FLOORPLAN_MAP_KORVO_X
#define MAP_KORVO_Y     FLOORPLAN_MAP_KORVO_Y
#define MAP_RING_N      3
#define MAP_RING_MIN    30     /* ring diameter at the start of a pulse */
#define MAP_RING_MAX    112    /* ring diameter at the end of a pulse */

static lv_obj_t *s_map_img;
static lv_image_dsc_t s_map_img_dsc;
static uint8_t *s_map_px;                       /* 800x480 RGB565 in PSRAM */
static lv_obj_t *s_map_ring[MAP_RING_N];
static lv_obj_t *s_map_core;
static lv_obj_t *s_map_d_badge;
static lv_obj_t *s_map_d_badge_lbl;
static lv_obj_t *s_map_d_score;
static lv_obj_t *s_map_d_rssi;
static lv_obj_t *s_map_d_rate;
static lv_obj_t *s_map_btn_recal;
static uint8_t s_map_tick;
static uint32_t s_map_ring_col = MAP_CAL_COL;
static int s_map_ring_speed = 1;               /* 0 calm, 1 normal, 2 active */

static const char *map_state_cn(lulu_csi_state_t st)
{
    switch (st) {
    case LULU_CSI_EMPTY:  return "无人";
    case LULU_CSI_STILL:  return "静坐";
    case LULU_CSI_MOVING: return "活动中";
    case LULU_CSI_CALIBRATING:
    default:              return "校准中";
    }
}

static uint32_t map_state_color(lulu_csi_state_t st)
{
    switch (st) {
    case LULU_CSI_EMPTY:  return COL_MUTED;
    case LULU_CSI_STILL:  return 0x4F8A4C;
    case LULU_CSI_MOVING: return 0xC9701F;
    case LULU_CSI_CALIBRATING:
    default:              return 0xB0842A;
    }
}

static uint32_t map_state_tint(lulu_csi_state_t st)
{
    switch (st) {
    case LULU_CSI_EMPTY:  return 0xF4F1EA;
    case LULU_CSI_STILL:  return 0xE5EFE9;
    case LULU_CSI_MOVING: return 0xFCEBD6;
    case LULU_CSI_CALIBRATING:
    default:              return 0xFBF1DA;
    }
}

static void on_to_map(lv_event_t *e) { (void)e; show_page(LULU_PAGE_MAP); }

static void on_map_recal(lv_event_t *e)
{
    (void)e;
    lulu_csi_recalibrate();
}

static lv_obj_t *map_label(lv_obj_t *parent, const char *txt, const lv_font_t *font, uint32_t col, int x, int y)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, font, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(col), 0);
    lv_obj_set_pos(l, x, y);
    lv_obj_clear_flag(l, LV_OBJ_FLAG_CLICKABLE);
    return l;
}

/* Inflate the zlib-compressed floor plan once into a PSRAM RGB565 buffer. */
static bool map_load_floorplan(void)
{
    if (s_map_px) return true;
    s_map_px = (uint8_t *)heap_caps_malloc(FLOORPLAN_MAP_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!s_map_px) {
        ESP_LOGE(TAG, "floor plan: no PSRAM for %d bytes", FLOORPLAN_MAP_BYTES);
        return false;
    }
    int64_t t0 = esp_timer_get_time();
    /* The ROM tinfl_decompress_mem_to_mem() keeps an ~11 KB tinfl_decompressor on the
     * caller's stack, which overflows the 8 KB main task stack. Keep the state on the heap. */
    size_t n = 0;
    tinfl_decompressor *dec = (tinfl_decompressor *)heap_caps_malloc(sizeof(tinfl_decompressor),
                                                                    MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (dec) {
        tinfl_init(dec);
        size_t in_len = floorplan_map_zlib_len;
        size_t out_len = FLOORPLAN_MAP_BYTES;
        tinfl_status st = tinfl_decompress(dec, floorplan_map_zlib, &in_len,
                                          s_map_px, s_map_px, &out_len,
                                          TINFL_FLAG_PARSE_ZLIB_HEADER |
                                          TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
        if (st == TINFL_STATUS_DONE) n = out_len;
        heap_caps_free(dec);
    }
    if (n != FLOORPLAN_MAP_BYTES) {
        ESP_LOGE(TAG, "floor plan: inflate failed (%u)", (unsigned)n);
        heap_caps_free(s_map_px);
        s_map_px = NULL;
        return false;
    }
    ESP_LOGI(TAG, "floor plan: %u B zlib -> %u B RGB565 in %u us",
             (unsigned)floorplan_map_zlib_len, (unsigned)n, (unsigned)(esp_timer_get_time() - t0));
    memset(&s_map_img_dsc, 0, sizeof(s_map_img_dsc));
    s_map_img_dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
    s_map_img_dsc.header.cf = LV_COLOR_FORMAT_RGB565;
    s_map_img_dsc.header.w = FLOORPLAN_MAP_W;
    s_map_img_dsc.header.h = FLOORPLAN_MAP_H;
    s_map_img_dsc.header.stride = FLOORPLAN_MAP_W * 2;
    s_map_img_dsc.data_size = FLOORPLAN_MAP_BYTES;
    s_map_img_dsc.data = s_map_px;
    return true;
}

static lv_obj_t *map_ring_create(lv_obj_t *page)
{
    lv_obj_t *o = lv_obj_create(page);
    lv_obj_set_size(o, MAP_RING_MIN, MAP_RING_MIN);
    lv_obj_set_style_radius(o, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_opa(o, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(o, 2, 0);
    lv_obj_set_style_border_color(o, lv_color_hex(MAP_CAL_COL), 0);
    lv_obj_set_style_border_opa(o, LV_OPA_TRANSP, 0);
    lv_obj_set_style_pad_all(o, 0, 0);
    lv_obj_clear_flag(o, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(o, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_pos(o, MAP_KORVO_X - MAP_RING_MIN / 2, MAP_KORVO_Y - MAP_RING_MIN / 2);
    return o;
}

/* v: 0..1000 progress of one pulse. Ring grows from the Korvo-1 centre and fades out. */
static void map_ring_exec(void *var, int32_t v)
{
    lv_obj_t *o = (lv_obj_t *)var;
    if (s_page != LULU_PAGE_MAP) return;          /* animate only while the map is shown */
    int d = MAP_RING_MIN + (MAP_RING_MAX - MAP_RING_MIN) * v / 1000;
    lv_obj_set_size(o, d, d);
    lv_obj_set_pos(o, MAP_KORVO_X - d / 2, MAP_KORVO_Y - d / 2);
    lv_opa_t opa = (lv_opa_t)(200 - 190 * v / 1000);
    if (s_map_ring_speed == 0) opa = (lv_opa_t)(opa / 2);
    lv_obj_set_style_border_opa(o, opa, 0);
}

static void map_ring_start(lv_obj_t *o, uint32_t delay_ms)
{
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, o);
    lv_anim_set_exec_cb(&a, map_ring_exec);
    lv_anim_set_values(&a, 0, 1000);
    lv_anim_set_duration(&a, 2400);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_repeat_count(&a, LV_ANIM_REPEAT_INFINITE);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}

static void build_map(lv_obj_t *page)
{
    lv_obj_set_style_pad_all(page, 0, 0);
    lv_obj_clear_flag(page, LV_OBJ_FLAG_SCROLLABLE);

    /* ---- Base: detailed floor plan, full 800x480 ---- */
    if (map_load_floorplan()) {
        s_map_img = lv_image_create(page);
        lv_image_set_src(s_map_img, &s_map_img_dsc);
        lv_obj_set_pos(s_map_img, 0, 0);
        lv_obj_clear_flag(s_map_img, LV_OBJ_FLAG_CLICKABLE);
    }

    /* ---- Live CSI pulse rings anchored on Korvo-1 (right side of the study desk) ---- */
    for (int i = 0; i < MAP_RING_N; i++) {
        s_map_ring[i] = map_ring_create(page);
        map_ring_start(s_map_ring[i], (uint32_t)i * 800);
    }
    s_map_core = lv_obj_create(page);
    lv_obj_set_size(s_map_core, 12, 12);
    lv_obj_set_pos(s_map_core, MAP_KORVO_X - 6, MAP_KORVO_Y - 6);
    lv_obj_set_style_radius(s_map_core, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_map_core, lv_color_hex(MAP_CAL_COL), 0);
    lv_obj_set_style_bg_opa(s_map_core, LV_OPA_70, 0);
    lv_obj_set_style_border_width(s_map_core, 2, 0);
    lv_obj_set_style_border_color(s_map_core, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_pad_all(s_map_core, 0, 0);
    lv_obj_clear_flag(s_map_core, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(s_map_core, LV_OBJ_FLAG_CLICKABLE);

    /* ---- 返回: in the empty gap between the study and living-room panels ---- */
    lv_obj_t *back = make_pill_btn(page, "返回", COL_ACCENT, 0xFFFFFF, 72, 36, on_to_home, NULL);
    lv_obj_set_pos(back, 318, 6);

    /* ---- Compact live status strip over the study's bottom margin ---- */
    lv_obj_t *bar = lv_obj_create(page);
    lv_obj_set_size(bar, 318, 54);
    lv_obj_set_pos(bar, 12, 418);
    lv_obj_set_style_radius(bar, 14, 0);
    lv_obj_set_style_bg_color(bar, lv_color_hex(0xFFFCF6), 0);
    lv_obj_set_style_bg_opa(bar, LV_OPA_90, 0);
    lv_obj_set_style_border_width(bar, 1, 0);
    lv_obj_set_style_border_color(bar, lv_color_hex(COL_BORDER), 0);
    lv_obj_set_style_pad_all(bar, 0, 0);
    lv_obj_clear_flag(bar, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(bar, LV_OBJ_FLAG_CLICKABLE);

    s_map_d_badge = lv_obj_create(bar);
    lv_obj_set_size(s_map_d_badge, 76, 38);
    lv_obj_set_pos(s_map_d_badge, 8, 8);
    lv_obj_set_style_radius(s_map_d_badge, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_map_d_badge, lv_color_hex(0xFBF1DA), 0);
    lv_obj_set_style_bg_opa(s_map_d_badge, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(s_map_d_badge, 0, 0);
    lv_obj_set_style_pad_all(s_map_d_badge, 0, 0);
    lv_obj_clear_flag(s_map_d_badge, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(s_map_d_badge, LV_OBJ_FLAG_CLICKABLE);
    s_map_d_badge_lbl = lv_label_create(s_map_d_badge);
    lv_label_set_text(s_map_d_badge_lbl, "校准中");
    lv_obj_set_style_text_font(s_map_d_badge_lbl, lulu_font_18, 0);
    lv_obj_set_style_text_color(s_map_d_badge_lbl, lv_color_hex(0xB0842A), 0);
    lv_obj_center(s_map_d_badge_lbl);

    s_map_d_score = map_label(bar, "强度 --", lulu_font_14, COL_TITLE, 92, 7);
    s_map_d_rssi = map_label(bar, "RSSI -- dBm", lulu_font_14, COL_TEXT, 92, 29);
    s_map_d_rate = map_label(bar, "CSI -- pkt/s", lulu_font_14, COL_TEXT, 176, 29);

    s_map_btn_recal = make_pill_btn(bar, "重新校准", COL_PILL_SOFT, COL_TITLE, 76, 38, on_map_recal, NULL);
    lv_obj_set_pos(s_map_btn_recal, 234, 8);

    refresh_map_page();
}

static void refresh_map_page(void)
{
    if (!s_map_d_badge_lbl) return;
    lulu_csi_snapshot_t cs;
    lulu_csi_get(&cs);
    bool live = cs.enabled && cs.active;
    lulu_csi_state_t st = cs.state;
    bool scored = live && st != LULU_CSI_CALIBRATING;
    char buf[48];

    /* Status badge */
    if (!cs.enabled) {
        set_label_if_changed(s_map_d_badge_lbl, "未启用");
        set_text_color_if_changed(s_map_d_badge_lbl, COL_MUTED);
        set_bg_color_if_changed(s_map_d_badge, 0xF1E8DA);
    } else if (!live) {
        set_label_if_changed(s_map_d_badge_lbl, "等待信号");
        set_text_color_if_changed(s_map_d_badge_lbl, COL_MUTED);
        set_bg_color_if_changed(s_map_d_badge, 0xF1E8DA);
    } else {
        set_label_if_changed(s_map_d_badge_lbl, map_state_cn(st));
        set_text_color_if_changed(s_map_d_badge_lbl, map_state_color(st));
        set_bg_color_if_changed(s_map_d_badge, map_state_tint(st));
    }
    if (scored) snprintf(buf, sizeof(buf), "强度 %d/100", cs.motion_score);
    else snprintf(buf, sizeof(buf), "强度 --");
    set_label_if_changed(s_map_d_score, buf);
    if (cs.rssi != 0) snprintf(buf, sizeof(buf), "RSSI %d dBm", cs.rssi);
    else snprintf(buf, sizeof(buf), "RSSI -- dBm");
    set_label_if_changed(s_map_d_rssi, buf);
    snprintf(buf, sizeof(buf), "CSI %.0f pkt/s", cs.pkt_rate);
    set_label_if_changed(s_map_d_rate, buf);

    /* Pulse rings follow the live state: colour, and pace by motion intensity. */
    uint32_t col = MAP_EMPTY_COL;
    int speed = 0;
    if (live) {
        switch (st) {
        case LULU_CSI_MOVING: col = MAP_MOVE_COL; break;
        case LULU_CSI_STILL:  col = MAP_STILL_COL; break;
        case LULU_CSI_EMPTY:  col = 0xB9AE9E; break;
        default:              col = MAP_CAL_COL; break;
        }
        speed = (st == LULU_CSI_MOVING) ? 2 : (st == LULU_CSI_STILL) ? 1 : 0;
        if (st == LULU_CSI_MOVING && cs.motion_score < 60) speed = 1;
    }
    s_map_ring_speed = speed;
    if (col != s_map_ring_col) {
        s_map_ring_col = col;
        for (int i = 0; i < MAP_RING_N; i++) {
            if (s_map_ring[i]) lv_obj_set_style_border_color(s_map_ring[i], lv_color_hex(col), 0);
        }
        if (s_map_core) lv_obj_set_style_bg_color(s_map_core, lv_color_hex(col), 0);
    }
    uint32_t dur = (speed == 2) ? 1400 : (speed == 1) ? 2400 : 3600;
    for (int i = 0; i < MAP_RING_N; i++) {
        if (!s_map_ring[i]) continue;
        lv_anim_t *a = lv_anim_get(s_map_ring[i], map_ring_exec);
        if (a && a->duration != dur) {
            lv_anim_set_duration(a, dur);
            lv_anim_set_delay(a, (uint32_t)i * dur / MAP_RING_N);
        }
    }
}

static void build_diag(lv_obj_t *page)
{
    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "硬件自测");
    lv_obj_set_style_text_font(title, lulu_font_24, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_pos(title, 24, 16);

    const char *titles[4] = {"触摸屏", "按键 / ADC", "双麦克风", "背光 / LED"};
    const int xs[4] = {20, 410, 20, 410};
    const int ys[4] = {60, 60, 242, 242};
    for (int i = 0; i < 4; i++) {
        lv_obj_t *card = lv_obj_create(page);
        lv_obj_set_pos(card, xs[i], ys[i]);
        lv_obj_set_size(card, 370, 166);
        style_card(card);
        lv_obj_t *h = lv_label_create(card);
        lv_label_set_text(h, titles[i]);
        lv_obj_set_style_text_color(h, lv_color_hex(COL_ACCENT), 0);
        lv_obj_set_style_text_font(h, lulu_font_18, 0);
        s_diag_lbls[i] = lv_label_create(card);
        lv_obj_set_style_text_font(s_diag_lbls[i], lulu_font_14, 0);
        lv_obj_set_style_text_color(s_diag_lbls[i], lv_color_hex(COL_TITLE), 0);
        lv_obj_set_pos(s_diag_lbls[i], 0, 28);
        lv_label_set_text(s_diag_lbls[i], "...");
        if (i == 2) {
            s_diag_bars[0] = lv_bar_create(card);
            lv_obj_set_size(s_diag_bars[0], 330, 12);
            lv_obj_set_pos(s_diag_bars[0], 0, 108);
            lv_bar_set_range(s_diag_bars[0], 0, 100);
            s_diag_bars[1] = lv_bar_create(card);
            lv_obj_set_size(s_diag_bars[1], 330, 12);
            lv_obj_set_pos(s_diag_bars[1], 0, 128);
            lv_bar_set_range(s_diag_bars[1], 0, 100);
        }
    }

    s_touch_dot = lv_obj_create(page);
    lv_obj_set_size(s_touch_dot, 18, 18);
    lv_obj_set_style_radius(s_touch_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(s_touch_dot, lv_color_hex(0xF06565), 0);
    lv_obj_set_style_border_width(s_touch_dot, 0, 0);
    lv_obj_add_flag(s_touch_dot, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t *back = make_pill_btn(page, "返回", COL_ACCENT, 0xFFFFFF, 140, 48, on_to_settings, NULL);
    lv_obj_set_pos(back, 20, 420);
}

static void refresh_history_page(void)
{
    static char buf[8192];
    size_t pos = 0;
    buf[0] = '\0';

    if (s_tasks_n > 0) {
        pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "我想过的事\n");
        for (int i = s_tasks_n - 1; i >= 0 && pos + 900 < sizeof(buf); i--) {
            const task_view_t *t = &s_tasks[i];
            pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "\n【%s】%s\n",
                                    lulu_task_status_str(t->status),
                                    t->title[0] ? t->title : t->id);
            if (t->progress[0] &&
                (t->status == LULU_TASK_QUEUED || t->status == LULU_TASK_RUNNING ||
                 t->status == LULU_TASK_NEEDS_USER)) {
                pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "进度：%s\n", t->progress);
            }
            if (t->result[0]) {
                pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "结果：%s\n", t->result);
            } else if (t->status == LULU_TASK_DONE || t->status == LULU_TASK_FAILED ||
                       t->status == LULU_TASK_TIMEOUT || t->status == LULU_TASK_CANCELLED ||
                       t->status == LULU_TASK_NEEDS_USER) {
                pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "结果：暂无文字结果\n");
            }
        }
    } else if (s_task_text[0]) {
        pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos,
                                "【我想过的事 · %s】%s\n",
                                lulu_task_status_str(s_task_st), s_task_text);
    }

    if (s_hist_count == 0 && pos == 0) {
        set_label_if_changed(s_task_list_lbl, "我还没有在想什么事情。聊完之后，我想过的结果会显示在这里。");
        return;
    }
    if (s_hist_count > 0 && pos + 32 < sizeof(buf)) {
        pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "%s这次的聊天\n", pos ? "\n" : "");
        for (int i = 0; i < s_hist_count && pos + 200 < sizeof(buf); i++) {
            pos += (size_t)snprintf(buf + pos, sizeof(buf) - pos, "%s：%s\n",
                                    s_hist[i].is_user ? "你" : "Soma", s_hist[i].text);
        }
    }
    if (pos >= sizeof(buf)) {
        buf[sizeof(buf) - 1] = '\0';
    }
    set_label_if_changed(s_task_list_lbl, buf);
}

static void refresh_settings(void)
{
    lulu_config_t cfg;
    lulu_config_get(&cfg);
    lulu_cam_stats_t cam;
    lulu_cam_get_stats(&cam);
    const char *link = "连接正常";
    if (s_net.state == LULU_NET_DISCONNECTED || s_net.state == LULU_NET_FAILED) {
        link = "Wi-Fi 已断开";
    } else if (s_net.state != LULU_NET_GOT_IP) {
        link = "Wi-Fi 连接中";
    } else if (s_ws.state == LULU_WS_PAIRING) {
        link = "等待配对";
    } else if (s_ws.state == LULU_WS_READY) {
        link = "网关在线";
    } else {
        int64_t disc_ms = (s_ws.disconnected_since_ms > 0)
                              ? (esp_timer_get_time() / 1000 - s_ws.disconnected_since_ms)
                              : 0;
        bool repeated_fail = (s_ws.reconnect_attempt >= 3 || disc_ms >= 15000);
        if (!s_net.gateway_found || s_net.gateway_host[0] == '\0') {
            link = repeated_fail ? "找不到网关" : "正在重新连接…";
        } else if (repeated_fail) {
            link = "Mac 休眠或网关不可达";
        } else if (s_ws.ever_ready || s_ws.state == LULU_WS_RECONNECTING ||
                   s_ws.state == LULU_WS_FAILED || s_ws.reconnect_attempt >= 1) {
            link = "正在重新连接…";
        } else {
            link = "网关连接中";
        }
    }
    char out[768];
    snprintf(out, sizeof(out),
             "设备：%s\n"
             "连接：%s\n"
             "Wi-Fi：%s（%s，RSSI %d）\n"
             "IP：%s\n"
             "网关：%s:%u（%s）\n"
             "相机：%s（%lu 帧）",
             cfg.device_id,
             link,
             s_net.ssid[0] ? s_net.ssid : cfg.wifi_ssid,
             s_net.state == LULU_NET_GOT_IP ? "已连接" : "未连接",
             s_net.rssi,
             s_net.ip[0] ? s_net.ip : "-",
             s_net.gateway_host[0] ? s_net.gateway_host : "-",
             (unsigned)s_net.gateway_port,
             s_ws.paired ? "已配对" : "未配对",
             cam.enabled ? cam.status : "已关闭",
             (unsigned long)cam.frames);
    set_label_if_changed(s_settings_lbl, out);

    if (s_audio_lbl) {
        lulu_audio_stats_t au;
        lulu_audio_get_stats(&au);
        char aout[160];
        snprintf(aout, sizeof(aout),
                 "音量：%u%%  ·  麦克风：%s  ·  唤醒：Soma",
                 (unsigned)cfg.volume,
                 au.muted ? "已闭麦" : "开启");
        set_label_if_changed(s_audio_lbl, aout);
    }
    if (s_vol_slider && !lv_slider_is_dragged(s_vol_slider) &&
        lv_slider_get_value(s_vol_slider) != (int32_t)cfg.volume) {
        lv_slider_set_value(s_vol_slider, cfg.volume, LV_ANIM_OFF);
    }

    if (s_btn_spk && s_btn_spk_lbl) {
        bool spk = lulu_audio_get_speaker_enabled();
        set_label_if_changed(s_btn_spk_lbl, spk ? "播报音 开" : "播报音 关");
#if LULU_UI_CHAR_IS_LULU
        set_bg_color_if_changed(s_btn_spk, spk ? COL_MATCHA : COL_PILL_GRAY);
#else
        set_bg_color_if_changed(s_btn_spk, spk ? COL_LISTEN : COL_PILL_GRAY);
#endif
        set_text_color_if_changed(s_btn_spk_lbl, spk ? 0xFFFFFF : COL_MUTED);
    }
    refresh_announce_btns();
    refresh_quiet_btn();
    refresh_dnd_btn();
    if (s_ws.state == LULU_WS_PAIRING) {
        char p[48];
        snprintf(p, sizeof(p), "配对码：%s", s_ws.pair_code);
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
    snprintf(buf, sizeof(buf), "状态: %s\n坐标: (%ld,%ld)\n点击: %lu",
             st.touch_pressed ? "按下" : "空闲",
             (long)st.touch_x, (long)st.touch_y, (unsigned long)st.touch_count);
    lv_label_set_text(s_diag_lbls[0], buf);

    snprintf(buf, sizeof(buf), "最近: %s [%s]\n%s\nADC=%d (%dmV)",
             st.last_btn_name, st.last_btn_event, st.last_btn_d5,
             st.last_btn_adc_raw, st.last_btn_adc_mv);
    lv_label_set_text(s_diag_lbls[1], buf);

    snprintf(buf, sizeof(buf), "ES8389 %s  功放:%s\nL: %.0f (%.1fdB)\nR: %.0f (%.1fdB)",
             st.audio_ok ? "OK" : "ERR", st.pa_muted ? "静音" : "已开",
             st.mic_left_rms, st.mic_left_db, st.mic_right_rms, st.mic_right_db);
    lv_label_set_text(s_diag_lbls[2], buf);
    int lb = (int)((st.mic_left_db + 70.0f) * (100.0f / 70.0f));
    int rb = (int)((st.mic_right_db + 70.0f) * (100.0f / 70.0f));
    if (lb < 0) lb = 0;
    if (lb > 100) lb = 100;
    if (rb < 0) rb = 0;
    if (rb > 100) rb = 100;
    lv_bar_set_value(s_diag_bars[0], lb, LV_ANIM_OFF);
    lv_bar_set_value(s_diag_bars[1], rb, LV_ANIM_OFF);

    snprintf(buf, sizeof(buf), "背光 GPIO=%d (%s)\n检测: %s\nRGB LED: %s",
             st.backlight_gpio, st.backlight_gpio < 0 ? "NC" : "PIN",
             esp_err_to_name(st.backlight_probe_err), st.led_state);
    lv_label_set_text(s_diag_lbls[3], buf);

    if (s_touch && s_page == LULU_PAGE_DIAG) {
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
    lulu_net_get(&s_net);
    lulu_ws_get(&s_ws);
    s_char_t += 0.10f;
    s_level = (float)lulu_audio_level_0_100();

    /* Optional self-test cue countdown for remote hardware verification */
    if (s_cam_test_ticks > 0) {
        s_cam_test_ticks--;
        if (s_cam_test_ticks == 0) {
            lulu_cam_stats_t st;
            lulu_cam_get_stats(&st);
            ESP_LOGI(TAG, "cam_test done: frames=%lu sensor=%lux%lu nonzero=%lu err=%d status=%s",
                     (unsigned long)st.frames, (unsigned long)st.sensor_w, (unsigned long)st.sensor_h,
                     (unsigned long)st.nonzero_pixels, (int)st.error, st.status);
            lulu_cam_set_enabled(false);
        }
    }

    /* Apply queued gateway device.control actions in arrival order on LVGL thread */
    ctrl_cmd_t ctrl_batch[CTRL_QUEUE_LEN];
    uint8_t ctrl_n = 0;
    portENTER_CRITICAL(&s_ctrl_mux);
    while (s_ctrl_count > 0) {
        ctrl_batch[ctrl_n++] = s_ctrl_q[s_ctrl_head];
        s_ctrl_head = (uint8_t)((s_ctrl_head + 1) % CTRL_QUEUE_LEN);
        s_ctrl_count--;
    }
    portEXIT_CRITICAL(&s_ctrl_mux);
    for (uint8_t ctrl_i = 0; ctrl_i < ctrl_n; ctrl_i++) {
        const ctrl_cmd_t *cmd = &ctrl_batch[ctrl_i];
        const char *act = cmd->action;
        const char *pg = cmd->page;
        const char *rid = cmd->req_id;
        const char *ann = cmd->ann_mode;
        bool keep_on = cmd->keep_on;
        bool ctrl_en = cmd->enabled;
        bool ctrl_has_en = cmd->has_enabled;
        int vol = cmd->volume;
        ESP_LOGI(TAG, "device.control apply: action=%s vol=%d page=%s", act, vol, pg);
        if (!strcmp(act, "camera_on")) {
            s_cam_test_ticks = 0;
            s_cam_last_seq = 0;
            lulu_cam_set_enabled(true);
            lulu_cam_claim_preview();
            if (s_page != LULU_PAGE_COMPANION) show_page(LULU_PAGE_COMPANION);
            notify_camera_state();
        } else if (!strcmp(act, "capture_photo")) {
            snapshot_start(rid, keep_on);
        } else if (!strcmp(act, "camera_off")) {
            s_cam_test_ticks = 0;
            lulu_cam_set_enabled(false);
            notify_camera_state();
        } else if (!strcmp(act, "set_volume") && vol >= 0 && vol <= 100) {
            lulu_config_set_volume((uint8_t)vol);
            lulu_audio_set_volume((uint8_t)vol);
        } else if (!strcmp(act, "volume_up") || !strcmp(act, "volume_down")) {
            lulu_config_t cfg;
            lulu_config_get(&cfg);
            int next_v = (int)cfg.volume + (!strcmp(act, "volume_up") ? 10 : -10);
            if (next_v < 0) next_v = 0;
            if (next_v > 100) next_v = 100;
            lulu_config_set_volume((uint8_t)next_v);
            lulu_audio_set_volume((uint8_t)next_v);
        } else if (!strcmp(act, "mute_speaker")) {
            lulu_audio_set_speaker_enabled(false);
            lulu_config_set_speaker_enabled(false);
            notify_audio_settings();
        } else if (!strcmp(act, "unmute_speaker")) {
            lulu_audio_set_speaker_enabled(true);
            lulu_config_set_speaker_enabled(true);
            notify_audio_settings();
        } else if (!strcmp(act, "open_page")) {
            if (!strcmp(pg, "companion")) show_page(LULU_PAGE_COMPANION);
            else if (!strcmp(pg, "history")) show_page(LULU_PAGE_TASKS);
            else if (!strcmp(pg, "settings")) show_page(LULU_PAGE_SETTINGS);
            else if (!strcmp(pg, "map")) show_page(LULU_PAGE_MAP);
            else if (!strcmp(pg, "selftest")) show_page(LULU_PAGE_DIAG);
        } else if (!strcmp(act, "set_dnd") && ctrl_has_en) {
            s_dnd = ctrl_en;
            lulu_config_set_dnd(s_dnd);
            refresh_dnd_btn();
            update_led();
            notify_dnd_state();
            ESP_LOGI(TAG, "device.control set_dnd=%d", (int)s_dnd);
        } else if (!strcmp(act, "set_announce_mode") && ann[0]) {
            uint8_t mode = 2;
            if (!strcmp(ann, "off")) mode = 0;
            else if (!strcmp(ann, "results")) mode = 1;
            else if (!strcmp(ann, "auto")) mode = 2;
            lulu_config_set_announce_mode(mode);
            refresh_announce_btns();
            notify_audio_settings();
            ESP_LOGI(TAG, "device.control set_announce_mode=%s", lulu_announce_mode_str(mode));
        }
    }

    /* Keep speaking animation synced to actual speaker playback, with stuck-reply safety */
    bool playing_now = lulu_audio_is_speaking();
    static bool s_idle_announce_anim;
    static char_state_t s_idle_announce_prev = CHAR_IDLE;
    if (s_in_call && !s_muted && playing_now &&
        (s_call == LULU_CALL_LISTENING || s_call == LULU_CALL_RESPONDING)) {
        s_char_st = CHAR_REPLY;
        s_reply_idle_ticks = 0;
    } else if (s_in_call && s_char_st == CHAR_REPLY && !playing_now) {
        if (s_call == LULU_CALL_LISTENING) {
            s_char_st = CHAR_LISTEN;
            s_reply_idle_ticks = 0;
        } else if (s_call == LULU_CALL_RESPONDING) {
            s_reply_idle_ticks++;
            if (s_reply_idle_ticks >= 60) {
                ESP_LOGW(TAG, "Reply state watchdog: no audio playing for 6s, returning to listening");
                s_call = LULU_CALL_LISTENING;
                s_char_st = CHAR_LISTEN;
                s_reply_idle_ticks = 0;
            }
        }
    } else if (!s_in_call && playing_now && lulu_audio_get_speaker_enabled()) {
        /* Idle announcement: speak along even though no call is active */
        if (!s_idle_announce_anim) {
            s_idle_announce_prev = (s_char_st == CHAR_REPLY) ? CHAR_IDLE : s_char_st;
            s_idle_announce_anim = true;
        }
        s_char_st = CHAR_REPLY;
        s_reply_idle_ticks = 0;
    } else if (!s_in_call && s_idle_announce_anim) {
        s_idle_announce_anim = false;
        if (s_char_st == CHAR_REPLY) s_char_st = s_idle_announce_prev;
        s_reply_idle_ticks = 0;
    } else {
        if (s_in_call) s_idle_announce_anim = false;
        s_reply_idle_ticks = 0;
    }

    if (s_page == LULU_PAGE_COMPANION) {
        draw_char();
        refresh_companion_labels();
    } else if (s_page == LULU_PAGE_SETTINGS) {
        refresh_settings();
    } else if (s_page == LULU_PAGE_DIAG) {
        refresh_diag();
    } else if (s_page == LULU_PAGE_TASKS) {
        refresh_history_page();
    } else if (s_page == LULU_PAGE_MAP) {
        if (++s_map_tick >= 5) { /* ~2 Hz, only while the map is visible */
            s_map_tick = 0;
            refresh_map_page();
        }
    }
}

esp_err_t lulu_ui_start(void)
{
    bsp_display_cfg_t disp_cfg = {
        .lvgl_port_cfg = ESP_LVGL_PORT_INIT_CONFIG(),
#if CONFIG_BSP_DISPLAY_LVGL_AVOID_TEAR
        .buffer_size = BSP_LCD_H_RES * BSP_LCD_V_RES,
#else
        .buffer_size = BSP_LCD_H_RES * 80,
#endif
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

    {
        lulu_config_t init_cfg;
        lulu_config_get(&init_cfg);
        s_dnd = init_cfg.dnd;
    }
    update_led();

    if (!bsp_display_lock(2000)) return ESP_ERR_TIMEOUT;

    lulu_fonts_init();
#if LULU_UI_CHAR_IS_LULU
    lulu_player_init();
#endif

    lv_obj_t *scr = lv_scr_act();
    lv_obj_set_style_bg_color(scr, lv_color_hex(COL_BG), 0);
    lv_obj_clear_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    for (int i = 0; i < LULU_PAGE_COUNT; i++) {
        s_pages[i] = lv_obj_create(scr);
        lv_obj_set_size(s_pages[i], 800, 480);
        lv_obj_set_pos(s_pages[i], 0, 0);
        lv_obj_set_style_bg_opa(s_pages[i], LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(s_pages[i], 0, 0);
        lv_obj_set_style_pad_all(s_pages[i], 0, 0);
        lv_obj_clear_flag(s_pages[i], LV_OBJ_FLAG_SCROLLABLE);
        if (i != 0) lv_obj_add_flag(s_pages[i], LV_OBJ_FLAG_HIDDEN);
    }

    build_companion(s_pages[LULU_PAGE_COMPANION]);
    build_tasks(s_pages[LULU_PAGE_TASKS]);
    build_map(s_pages[LULU_PAGE_MAP]);
    build_settings(s_pages[LULU_PAGE_SETTINGS]);
    build_diag(s_pages[LULU_PAGE_DIAG]);
#if LULU_UI_CHAR_IS_LULU
    lulu_tap_fx_create(s_pages[LULU_PAGE_COMPANION]);
    if (s_touch) lv_indev_add_event_cb(s_touch, on_screen_pressed, LV_EVENT_PRESSED, NULL);
    ESP_LOGI(TAG, "Tap reactions ready (touch indev=%s)", s_touch ? "ok" : "NULL");
#endif
    refresh_companion_labels();

    lv_timer_create(ui_timer_cb, 100, NULL);
#if LULU_UI_CHAR_IS_LULU
    lv_timer_create(lulu_anim_timer_cb, 20, NULL);
#endif
    bsp_display_unlock();
    ESP_LOGI(TAG, "Companion UI ready (Chinese ui-sim style + inline camera toggle)");
    return ESP_OK;
}

void lulu_ui_set_page(lulu_page_t page) { show_page(page); }
lulu_page_t lulu_ui_page(void) { return s_page; }

void lulu_ui_on_net(const lulu_net_info_t *info)
{
    if (info) s_net = *info;
    update_led();
}

void lulu_ui_on_ws(const lulu_ws_info_t *info)
{
    if (info) s_ws = *info;
    update_led();
}

void lulu_ui_on_msg(const lulu_msg_t *msg)
{
    if (!msg) return;
    switch (msg->type) {
    case LULU_MSG_HELLO_ACK: {
        if (msg->task.task_id[0] || msg->task.text[0]) {
            task_view_apply_task(&msg->task);
            snprintf(s_task_text, sizeof(s_task_text), "%s", msg->task.text);
            s_task_st = msg->task.status;
            s_task_pending = msg->task.pending;
        }
        bool was_idle = (s_char_st == CHAR_IDLE || s_char_st == CHAR_ENDED);
        char_state_t next_char = msg->state.reconnecting ? CHAR_ERROR : call_to_char(msg->state.call);
        bool next_idle = (next_char == CHAR_IDLE || next_char == CHAR_ENDED);
        if (!(was_idle && next_idle)) {
            lulu_note_call_transition(msg->state.call);
            s_char_st = next_char;
        }
        s_call = msg->state.call;
        s_muted = msg->state.muted;
        s_in_call = (s_call != LULU_CALL_IDLE && s_call != LULU_CALL_ENDED);
        lulu_audio_set_call_active(s_in_call);
        lulu_audio_set_muted(s_muted);
        lulu_audio_set_playing(s_call == LULU_CALL_RESPONDING);
        notify_camera_state(); /* sync UI camera toggle to gateway after reconnect */
        notify_dnd_state();    /* sync do-not-disturb so gateway does not forget 勿扰 after reconnect */
        notify_audio_settings(); /* sync 主动开口 mode, speaker and volume after reconnect */
        break;
    }
    case LULU_MSG_UI_STATE:
        lulu_note_call_transition(msg->state.call);
        s_call = msg->state.call;
        s_muted = msg->state.muted;
        s_char_st = call_to_char(s_call);
        s_in_call = (s_call != LULU_CALL_IDLE && s_call != LULU_CALL_ENDED);
        lulu_audio_set_call_active(s_in_call);
        lulu_audio_set_muted(s_muted);
        lulu_audio_set_playing(s_call == LULU_CALL_RESPONDING);
        if (msg->state.reconnecting) s_char_st = CHAR_ERROR;
        break;
    case LULU_MSG_UI_MOOD:
        if (msg->mood_hour >= 0) s_local_hour = msg->mood_hour;
        if (msg->mood[0]) {
            if (!strcmp(msg->mood, "calm")) {
                s_mood = 0;
                s_mood_until_ms = 0;
                ESP_LOGI(TAG, "ui.mood mood=calm hour=%d", s_local_hour);
            } else {
                uint8_t m = 0;
                if (!strcmp(msg->mood, "happy")) m = 1;
                else if (!strcmp(msg->mood, "curious")) m = 2;
                else if (!strcmp(msg->mood, "sleepy")) m = 3;
                else if (!strcmp(msg->mood, "comfort")) m = 4;
                else if (!strcmp(msg->mood, "pleased")) m = 5;
                if (m) {
                    s_mood = m;
                    s_mood_until_ms = esp_timer_get_time() / 1000 + LULU_MOOD_HOLD_MS;
#if LULU_UI_CHAR_IS_LULU
                    if (!s_in_call && s_char_st != CHAR_REPLY && !s_lulu_touch_playing) {
                        s_lulu_mood_clip_pending = true;
                    }
#endif
                    ESP_LOGI(TAG, "ui.mood mood=%s hour=%d", msg->mood, s_local_hour);
                }
            }
        }
        break;
    case LULU_MSG_UI_SESSION:
        if (msg->worker[0]) {
            snprintf(s_worker_name, sizeof(s_worker_name), "%s", msg->worker);
        }
        break;
    case LULU_MSG_UI_USER_TRANSCRIPT:
        snprintf(s_user_text, sizeof(s_user_text), "%s", msg->transcript.text);
        push_history(true, msg->transcript.text);
        break;
    case LULU_MSG_UI_ASSISTANT_CAPTION: {
        static char last_resp[48];
        if (msg->caption.response_id[0] && strcmp(last_resp, msg->caption.response_id) != 0) {
            snprintf(last_resp, sizeof(last_resp), "%s", msg->caption.response_id);
            s_asst_text[0] = 0;
        }
        if (msg->caption.delta[0]) {
            size_t n = strlen(s_asst_text);
            snprintf(s_asst_text + n, sizeof(s_asst_text) - n, "%s", msg->caption.delta);
        }
        if (msg->caption.done && s_asst_text[0]) {
            push_history(false, s_asst_text);
        }
        break;
    }
    case LULU_MSG_UI_TASK:
        snprintf(s_task_text, sizeof(s_task_text), "%s", msg->task.text);
        s_task_st = msg->task.status;
        s_task_pending = msg->task.pending;
        task_view_apply_task(&msg->task);
        break;
    case LULU_MSG_UI_RESULT:
        if (!result_history_seen(msg->result_task_id)) {
            snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->result_summary);
            push_history(false, msg->result_summary);
        }
        task_view_apply_result(msg->result_task_id, msg->result_summary, msg->result_detail);
        break;
    case LULU_MSG_UI_ERROR:
        s_char_st = CHAR_ERROR;
        snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->notice.message);
        break;
    case LULU_MSG_UI_NOTICE: {
        const char *code = msg->notice.code;
        bool companion = code && (
            !strcmp(code, "visual") || !strcmp(code, "proactive") ||
            !strcmp(code, "presence") || !strcmp(code, "followup"));
        if (companion && s_dnd) {
            ESP_LOGI(TAG, "ui.notice suppressed by dnd code=%s", code);
            break;
        }
        snprintf(s_asst_text, sizeof(s_asst_text), "%s", msg->notice.message);
        if (companion && msg->notice.message[0]) {
            int64_t now_ms = esp_timer_get_time() / 1000;
            tap_bubble_show(msg->notice.message, now_ms);
        }
        break;
    }
    case LULU_MSG_AUDIO_FLUSH:
        lulu_audio_flush(msg->flush_response_id_hash);
        break;
    case LULU_MSG_CUE:
        if (strcmp(msg->cue_name, "cam_test") == 0) {
            ESP_LOGI(TAG, "cam_test cue received: starting 2.5s OV3660 preview test");
            s_cam_last_seq = 0;
            lulu_cam_set_enabled(true);
            s_cam_test_ticks = 25;
        }
        break;
    case LULU_MSG_DEVICE_CONTROL: {
        ctrl_cmd_t cmd;
        memset(&cmd, 0, sizeof(cmd));
        strncpy(cmd.action, msg->ctrl_action, sizeof(cmd.action) - 1);
        cmd.volume = msg->ctrl_volume;
        strncpy(cmd.page, msg->ctrl_page, sizeof(cmd.page) - 1);
        strncpy(cmd.req_id, msg->ctrl_request_id, sizeof(cmd.req_id) - 1);
        cmd.keep_on = msg->ctrl_keep_camera_on;
        cmd.enabled = msg->ctrl_enabled;
        cmd.has_enabled = msg->ctrl_has_enabled;
        strncpy(cmd.ann_mode, msg->ctrl_announce_mode, sizeof(cmd.ann_mode) - 1);
        bool dropped = false;
        portENTER_CRITICAL(&s_ctrl_mux);
        if (s_ctrl_count >= CTRL_QUEUE_LEN) {
            dropped = true;
        } else {
            s_ctrl_q[(s_ctrl_head + s_ctrl_count) % CTRL_QUEUE_LEN] = cmd;
            s_ctrl_count++;
        }
        portEXIT_CRITICAL(&s_ctrl_mux);
        if (dropped) {
            ESP_LOGW(TAG, "device.control queue full (%d), dropped newest action=%s",
                     CTRL_QUEUE_LEN, cmd.action);
        }
        break;
    }
    default:
        break;
    }
    update_led();
}

void lulu_ui_on_button(int bsp_btn_id, bool long_press)
{
    /* D5: MODE start/end, SET page/mute, VOL-/+ volume */
    switch (bsp_btn_id) {
    case BSP_BUTTON_MODE:
        if (long_press) end_chat();
        else if (s_in_call) toggle_mute();
        else start_chat();
        break;
    case BSP_BUTTON_SET:
        if (long_press) show_page(LULU_PAGE_SETTINGS);
        else show_page((lulu_page_t)(((int)s_page + 1) % LULU_PAGE_COUNT));
        break;
    case BSP_BUTTON_VOLM:
    case BSP_BUTTON_VOLP: {
        lulu_config_t cfg;
        lulu_config_get(&cfg);
        int v = cfg.volume + (bsp_btn_id == BSP_BUTTON_VOLP ? 5 : -5);
        if (v < 0) v = 0;
        if (v > 100) v = 100;
        lulu_config_set_volume((uint8_t)v);
        lulu_audio_set_volume((uint8_t)v);
        char *json = lulu_json_volume(v);
        if (json) { lulu_ws_send_text(json); free(json); }
        notify_audio_settings();
        break;
    }
    default:
        break;
    }
}

void lulu_ui_tick(void) {}

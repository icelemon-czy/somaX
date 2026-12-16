/**
 * voice_ui.c — claudeVoice 拟人角色样例 UI
 * 结构：方案草稿 §6 线框；视觉：精致浅色风 + 卡通陪伴角色（非电话隐喻）
 */
#include "voice_ui.h"
#include "char_live.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>

#include "../assets/spectrum_1.h"

#define W 800
#define H 480
#define TOP_H 52
#define CAP_H 140
#define BOT_H 84
#define MAIN_H (H - TOP_H - CAP_H - BOT_H)

/* Music-demo inspired palette */
#define COL_BG          0xF7F6FC
#define COL_TITLE       0x3D3A5C
#define COL_TEXT        0x504D6D
#define COL_MUTED       0x8A86B8
#define COL_SOFT        0xD8D4EC
#define COL_CARD        0xFFFFFF
#define COL_ACCENT      0x6F8AF6
#define COL_ACCENT2     0xA18CD1
#define COL_LISTEN      0x3ECF8E
#define COL_LISTEN_GLOW 0xA8F0D0
#define COL_SPEAK       0x3DBDCF
#define COL_SPEAK_GLOW  0xA8E8F0
#define COL_WORK        0x8B6CF0
#define COL_WORK_GLOW   0xD4C4FF
#define COL_HANG        0xF06565
#define COL_HANG2       0xE84545
#define COL_ERR         0xE85A6A
#define COL_IDLE_BTN    0x56C596

#define BAR_COLOR1 lv_color_hex(0xE9DBFC)
#define BAR_COLOR2 lv_color_hex(0x6F8AF6)
#define BAR_COLOR3 lv_color_hex(0xFFFFFF)
#define BAR_CNT 20
#define DEG_STEP (180 / BAR_CNT)
#define BAND_CNT 4
#define BAR_PER_BAND_CNT (BAR_CNT / BAND_CNT)

LV_IMAGE_DECLARE(img_lv_demo_music_wave_top);
LV_IMAGE_DECLARE(img_lv_demo_music_wave_bottom);
LV_IMAGE_DECLARE(img_lv_demo_music_corner_left);
LV_IMAGE_DECLARE(img_lv_demo_music_corner_right);

static const lv_font_t * f_display;
static const lv_font_t * f_title;
static const lv_font_t * f_body;
static const lv_font_t * f_small;

static lv_obj_t * root;
static lv_obj_t * top_bar;
static lv_obj_t * status_dot;
static lv_obj_t * status_lbl;
static lv_obj_t * clock_lbl;
static lv_obj_t * page_call;
static lv_obj_t * page_full;
static lv_obj_t * main_area;
static lv_obj_t * caption_area;
static lv_obj_t * cap_card;
static lv_obj_t * cap_user;
static lv_obj_t * cap_asst;
static lv_obj_t * bot_bar;
static lv_obj_t * bot_dock;

static lv_obj_t * hub_host;
static lv_obj_t * hub_glow;
static lv_obj_t * hub_live;
static lv_obj_t * char_park;
static int hub_target_sz = 240;
static void sync_hub_label_pos(void);
static uint32_t live_tween_ms = 420;
static bool live_bootstrapped;
static lv_obj_t * hub_disk;
static lv_obj_t * hub_label;
static lv_obj_t * hub_hint;
static lv_obj_t * todo_badge;
static lv_obj_t * task_card;
static lv_obj_t * wave_bars[12];
static lv_obj_t * result_tag;

static int level = 55;
static uint32_t spectrum_i = 40;
static uint32_t bar_rot = 0;
static bool show_spectrum = false;
static int hub_disk_r = 75;
static const uint16_t rnd_array[30] = {
    994, 285, 553, 11, 792, 707, 966, 641, 852, 827,
    44, 352, 146, 581, 490, 80, 729, 58, 695, 940,
    724, 561, 124, 653, 27, 292, 557, 506, 382, 199
};

void voice_ui_set_fonts(const lv_font_t * title, const lv_font_t * body,
                        const lv_font_t * small, const lv_font_t * display)
{
    f_title = title;
    f_body = body;
    f_small = small;
    f_display = display ? display : title;
}

void voice_ui_set_level(int level_0_100)
{
    if(level_0_100 < 0) level_0_100 = 0;
    if(level_0_100 > 100) level_0_100 = 100;
    level = level_0_100;
    char_live_set_level(level_0_100);
    if(hub_host) lv_obj_invalidate(hub_host);
    for(int i = 0; i < 12; i++) {
        if(!wave_bars[i]) continue;
        int h = 18 + ((i % 6) + 1) * (8 + level / 8);
        if(i % 2) h = h * 3 / 4;
        lv_obj_set_height(wave_bars[i], h);
    }
}

void voice_ui_tick_spectrum(uint32_t frames)
{
    spectrum_i += frames ? frames : 1;
    bar_rot = (bar_rot + 1) % BAR_CNT;
    if(hub_host && show_spectrum) lv_obj_invalidate(hub_host);
}

/* ---------- helpers ---------- */

static void noscroll(lv_obj_t * o)
{
    lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scrollbar_mode(o, LV_SCROLLBAR_MODE_OFF);
}

static void soft_shadow(lv_obj_t * o, int w, int ofs_y, lv_opa_t opa)
{
    lv_obj_set_style_shadow_width(o, w, 0);
    lv_obj_set_style_shadow_ofs_y(o, ofs_y, 0);
    lv_obj_set_style_shadow_ofs_x(o, 0, 0);
    lv_obj_set_style_shadow_spread(o, 0, 0);
    lv_obj_set_style_shadow_color(o, lv_color_hex(0x9090A0), 0);
    lv_obj_set_style_shadow_opa(o, opa, 0);
}

static void style_card(lv_obj_t * o)
{
    noscroll(o);
    lv_obj_set_style_bg_color(o, lv_color_hex(COL_CARD), 0);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(o, 24, 0);
    lv_obj_set_style_border_width(o, 0, 0);
    lv_obj_set_style_pad_all(o, 20, 0);
    soft_shadow(o, 32, 12, LV_OPA_10);
}

static lv_obj_t * make_soft_btn(lv_obj_t * parent, const char * txt,
                                uint32_t bg, uint32_t fg, int w, int h, bool grad_to_accent2)
{
    lv_obj_t * b = lv_button_create(parent);
    noscroll(b);
    lv_obj_set_size(b, w, h);
    lv_obj_set_style_radius(b, h / 2, 0);
    lv_obj_set_style_bg_color(b, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
    if(bg == 0xFFFFFF && !grad_to_accent2) {
        lv_obj_set_style_border_width(b, 1, 0);
        lv_obj_set_style_border_color(b, lv_color_hex(0xE6E2F4), 0);
    } else {
        lv_obj_set_style_border_width(b, 0, 0);
    }
    if(grad_to_accent2) {
        lv_obj_set_style_bg_grad_color(b, lv_color_hex(COL_ACCENT2), 0);
        lv_obj_set_style_bg_grad_dir(b, LV_GRAD_DIR_HOR, 0);
        lv_obj_set_style_border_width(b, 0, 0);
    }
    soft_shadow(b, 22, 8, LV_OPA_30);
    lv_obj_t * lab = lv_label_create(b);
    lv_label_set_text(lab, txt);
    lv_obj_set_style_text_font(lab, f_body, 0);
    lv_obj_set_style_text_color(lab, lv_color_hex(fg), 0);
    lv_obj_center(lab);
    return b;
}

static lv_obj_t * make_icon_circle(lv_obj_t * parent, const char * glyph, int size)
{
    lv_obj_t * b = lv_obj_create(parent);
    noscroll(b);
    lv_obj_set_size(b, size, size);
    lv_obj_set_style_radius(b, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(b, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(b, 0, 0);
    soft_shadow(b, 18, 6, (lv_opa_t)25);
    lv_obj_t * lab = lv_label_create(b);
    lv_label_set_text(lab, glyph);
    lv_obj_set_style_text_font(lab, f_title, 0);
    lv_obj_set_style_text_color(lab, lv_color_hex(COL_TEXT), 0);
    lv_obj_center(lab);
    return b;
}

static void add_signal_bars(lv_obj_t * parent, int filled, int total, uint32_t col)
{
    lv_obj_t * row = lv_obj_create(parent);
    lv_obj_remove_style_all(row);
    noscroll(row);
    lv_obj_set_size(row, total * 8 + 4, 18);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(row, 2, 0);
    for(int i = 0; i < total; i++) {
        int bh = 6 + i * 3;
        lv_obj_t * b = lv_obj_create(row);
        lv_obj_remove_style_all(b);
        noscroll(b);
        lv_obj_set_size(b, 5, bh);
        lv_obj_set_style_radius(b, 2, 0);
        lv_obj_set_style_bg_color(b, lv_color_hex(i < filled ? col : 0xD8D4E8), 0);
        lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
    }
}

static lv_obj_t * make_level_bars(lv_obj_t * parent, int filled, int total, uint32_t col)
{
    lv_obj_t * row = lv_obj_create(parent);
    lv_obj_remove_style_all(row);
    noscroll(row);
    lv_obj_set_height(row, 22);
    lv_obj_set_width(row, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(row, 4, 0);
    for(int i = 0; i < total; i++) {
        lv_obj_t * b = lv_obj_create(row);
        lv_obj_remove_style_all(b);
        noscroll(b);
        lv_obj_set_size(b, 12, 12);
        lv_obj_set_style_radius(b, 4, 0);
        lv_obj_set_style_bg_color(b, lv_color_hex(i < filled ? col : 0xD8D4E8), 0);
        lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
    }
    return row;
}

static void add_waves(lv_obj_t * parent)
{
    /* Large soft washes in corners (Music #7 presence) */
    static const struct { int x, y, s; uint32_t c; lv_opa_t o; } washes[] = {
        { -160, -180, 460, 0xE8E0FF, (lv_opa_t)80 },
        {  480, -200, 500, 0xDCE6FF, (lv_opa_t)75 },
        { -180,  240, 440, 0xE0EAFF, (lv_opa_t)65 },
        {  500,  260, 460, 0xEDE4FF, (lv_opa_t)60 },
        {  280,  -80, 280, 0xF0ECFF, (lv_opa_t)45 },
    };
    for(unsigned i = 0; i < sizeof(washes) / sizeof(washes[0]); i++) {
        lv_obj_t * w = lv_obj_create(parent);
        lv_obj_remove_style_all(w);
        noscroll(w);
        lv_obj_set_size(w, washes[i].s, washes[i].s);
        lv_obj_set_pos(w, washes[i].x, washes[i].y);
        lv_obj_set_style_radius(w, LV_RADIUS_CIRCLE, 0);
        lv_obj_set_style_bg_color(w, lv_color_hex(washes[i].c), 0);
        lv_obj_set_style_bg_opa(w, washes[i].o, 0);
        lv_obj_add_flag(w, LV_OBJ_FLAG_IGNORE_LAYOUT);
        lv_obj_move_background(w);
    }

    lv_obj_t * wave_top = lv_image_create(parent);
    lv_image_set_src(wave_top, &img_lv_demo_music_wave_top);
    lv_image_set_inner_align(wave_top, LV_IMAGE_ALIGN_TILE);
    lv_obj_set_width(wave_top, W + 120);
    lv_obj_align(wave_top, LV_ALIGN_TOP_MID, 0, -10);
    lv_obj_add_flag(wave_top, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_obj_set_style_image_opa(wave_top, LV_OPA_COVER, 0);
    lv_image_set_scale(wave_top, 360);

    lv_obj_t * wave_bottom = lv_image_create(parent);
    lv_image_set_src(wave_bottom, &img_lv_demo_music_wave_bottom);
    lv_image_set_inner_align(wave_bottom, LV_IMAGE_ALIGN_TILE);
    lv_obj_set_width(wave_bottom, W + 120);
    lv_obj_align(wave_bottom, LV_ALIGN_BOTTOM_MID, 0, 24);
    lv_obj_add_flag(wave_bottom, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_obj_set_style_image_opa(wave_bottom, LV_OPA_COVER, 0);
    lv_image_set_scale(wave_bottom, 360);

    lv_obj_t * c = lv_image_create(parent);
    lv_image_set_src(c, &img_lv_demo_music_corner_left);
    lv_obj_align(c, LV_ALIGN_BOTTOM_LEFT, -100, 40);
    lv_obj_add_flag(c, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_image_set_scale(c, 340);
    lv_obj_set_style_image_opa(c, LV_OPA_70, 0);

    c = lv_image_create(parent);
    lv_image_set_src(c, &img_lv_demo_music_corner_right);
    lv_obj_align(c, LV_ALIGN_BOTTOM_RIGHT, 100, 40);
    lv_obj_add_flag(c, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_image_set_scale(c, 340);
    lv_obj_set_style_image_opa(c, LV_OPA_70, 0);

    c = lv_image_create(parent);
    lv_image_set_src(c, &img_lv_demo_music_corner_left);
    lv_obj_align(c, LV_ALIGN_TOP_LEFT, -90, -50);
    lv_obj_add_flag(c, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_image_set_scale(c, 300);
    lv_obj_set_style_image_opa(c, (lv_opa_t)140, 0);

    c = lv_image_create(parent);
    lv_image_set_src(c, &img_lv_demo_music_corner_right);
    lv_obj_align(c, LV_ALIGN_TOP_RIGHT, 90, -50);
    lv_obj_add_flag(c, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_image_set_scale(c, 300);
    lv_obj_set_style_image_opa(c, (lv_opa_t)140, 0);
}

static int32_t get_cos(int32_t deg, int32_t a)
{
    return (int32_t)(a * cosf((float)deg * 3.1415926f / 180.0f));
}
static int32_t get_sin(int32_t deg, int32_t a)
{
    return (int32_t)(a * sinf((float)deg * 3.1415926f / 180.0f));
}

static void spectrum_draw_cb(lv_event_t * e)
{
    (void)e;
    /* Soft halo only — no radial ticks (avoids jagged / scalloped fragments) */
}

static lv_obj_t * make_hub_orig(lv_obj_t * parent, uint32_t color, uint32_t glow,
                           const char * txt, int disk, bool with_spectrum)
{
    hub_disk_r = disk / 2;
    int host = disk + (with_spectrum ? 56 : 48);
    hub_host = lv_obj_create(parent);
    lv_obj_remove_style_all(hub_host);
    noscroll(hub_host);
    lv_obj_set_size(hub_host, host, host);
    lv_obj_set_style_bg_opa(hub_host, LV_OPA_TRANSP, 0);
    (void)with_spectrum;
    show_spectrum = false;
    /* Soft filled blooms only — no border rings (borders alias into scallops) */
    hub_glow = lv_obj_create(hub_host);
    lv_obj_remove_style_all(hub_glow);
    noscroll(hub_glow);
    lv_obj_set_size(hub_glow, disk + (with_spectrum ? 52 : 44), disk + (with_spectrum ? 52 : 44));
    lv_obj_center(hub_glow);
    lv_obj_set_style_radius(hub_glow, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(hub_glow, lv_color_hex(glow), 0);
    lv_obj_set_style_bg_opa(hub_glow, with_spectrum ? (lv_opa_t)70 : (lv_opa_t)50, 0);
    lv_obj_set_style_border_width(hub_glow, 0, 0);

    lv_obj_t * halo = lv_obj_create(hub_host);
    lv_obj_remove_style_all(halo);
    noscroll(halo);
    lv_obj_set_size(halo, disk + 24, disk + 24);
    lv_obj_center(halo);
    lv_obj_set_style_radius(halo, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(halo, lv_color_hex(0xF2EEFF), 0);
    lv_obj_set_style_bg_opa(halo, (lv_opa_t)180, 0);
    lv_obj_set_style_border_width(halo, 0, 0);

    lv_obj_t * rim = lv_obj_create(hub_host);
    lv_obj_remove_style_all(rim);
    noscroll(rim);
    lv_obj_set_size(rim, disk + 12, disk + 12);
    lv_obj_center(rim);
    lv_obj_set_style_radius(rim, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(rim, lv_color_hex(glow), 0);
    lv_obj_set_style_bg_opa(rim, (lv_opa_t)120, 0);
    lv_obj_set_style_border_width(rim, 0, 0);

    hub_disk = lv_obj_create(hub_host);
    lv_obj_remove_style_all(hub_disk);
    noscroll(hub_disk);
    lv_obj_set_size(hub_disk, disk, disk);
    lv_obj_center(hub_disk);
    lv_obj_set_style_radius(hub_disk, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(hub_disk, lv_color_hex(color), 0);
    lv_obj_set_style_bg_grad_color(hub_disk, lv_color_hex(glow), 0);
    lv_obj_set_style_bg_grad_dir(hub_disk, LV_GRAD_DIR_VER, 0);
    lv_obj_set_style_bg_opa(hub_disk, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(hub_disk, 0, 0);
    /* Depth from halo layers only — shadow on circles can look scalloped */

    hub_label = lv_label_create(hub_disk);
    lv_label_set_text(hub_label, txt);
    lv_obj_set_style_text_font(hub_label, f_display, 0);
    lv_obj_set_style_text_color(hub_label, lv_color_hex(0xFFFFFF), 0);
    lv_obj_center(hub_label);

    hub_hint = NULL;
    return hub_host;
}

/* ===== Character companion sample: pastel cartoon ('小伴') stills + RGB565A8 loops.
 * Animation registered from main via voice_ui_orb_set_seq() (API kept for capture helpers). ===== */
extern const lv_image_dsc_t img_char_idle;
extern const lv_image_dsc_t img_char_ready;
extern const lv_image_dsc_t img_char_listening;
extern const lv_image_dsc_t img_char_user_speaking;
extern const lv_image_dsc_t img_char_working;
extern const lv_image_dsc_t img_char_replying;
extern const lv_image_dsc_t img_char_error;
extern const lv_image_dsc_t img_char_ended;

#define ORB_SEQ_MAX_FRAMES 64
typedef struct {
    const lv_image_dsc_t * frames;
    int count;
} orb_seq_t;

static orb_seq_t orb_seq_idle;
static orb_seq_t orb_seq_ready;
static orb_seq_t orb_seq_listening;
static orb_seq_t orb_seq_user_speaking;
static orb_seq_t orb_seq_working;
static orb_seq_t orb_seq_replying;
static orb_seq_t orb_seq_ended;
static orb_seq_t orb_seq_error;

static const lv_image_dsc_t * orb_anim_frames;
static int orb_anim_count;
static int orb_anim_idx;
static bool orb_anim_manual;      /* capture mode: frame driven by voice_ui_orb_set_frame */
static uint32_t orb_anim_accum_ms;
static lv_timer_t * orb_anim_timer;
static const uint32_t ORB_FRAME_MS = 100; /* 10 fps forward loop */

static void orb_anim_stop(void)
{
    if(orb_anim_timer) {
        lv_timer_delete(orb_anim_timer);
        orb_anim_timer = NULL;
    }
    orb_anim_frames = NULL;
    orb_anim_count = 0;
    orb_anim_idx = 0;
    orb_anim_accum_ms = 0;
}

static void orb_anim_apply_frame(void)
{
    if(!hub_glow || !orb_anim_frames || orb_anim_count <= 0) return;
    if(orb_anim_idx < 0) orb_anim_idx = 0;
    if(orb_anim_idx >= orb_anim_count) orb_anim_idx = orb_anim_count - 1;
    lv_image_set_src(hub_glow, &orb_anim_frames[orb_anim_idx]);
}

static void orb_anim_advance(void)
{
    if(!orb_anim_frames || orb_anim_count <= 1) return;
    /* Forward loop. The stored sequence already ends with a crossfade back into
     * its first frame, so wrapping to 0 is continuous and never reverses. */
    orb_anim_idx = (orb_anim_idx + 1) % orb_anim_count;
    orb_anim_apply_frame();
}

static void orb_anim_timer_cb(lv_timer_t * t)
{
    LV_UNUSED(t);
    if(orb_anim_manual) return;
    orb_anim_advance();
}

int voice_ui_orb_frame_count(void)
{
    return orb_anim_frames ? orb_anim_count : 0;
}

int voice_ui_orb_frame_index(void)
{
    return orb_anim_idx;
}

/* Show stored frame idx of the current page's orb sequence directly.
 * Independent of lv_tick, so captures step through every frame in order. */
void voice_ui_orb_set_frame(int idx)
{
    orb_anim_manual = true;
    if(!orb_anim_frames || orb_anim_count <= 0) return;
    orb_anim_idx = ((idx % orb_anim_count) + orb_anim_count) % orb_anim_count;
    orb_anim_apply_frame();
}

void voice_ui_orb_set_seq(const char * key, const lv_image_dsc_t * frames, int count)
{
    if(!key || !frames || count <= 0) return;
    orb_seq_t * dst = NULL;
    if(strcmp(key, "idle") == 0) dst = &orb_seq_idle;
    else if(strcmp(key, "ready") == 0) dst = &orb_seq_ready;
    else if(strcmp(key, "listening") == 0) dst = &orb_seq_listening;
    else if(strcmp(key, "user_speaking") == 0) dst = &orb_seq_user_speaking;
    else if(strcmp(key, "working") == 0 || strcmp(key, "thinking") == 0) dst = &orb_seq_working;
    else if(strcmp(key, "replying") == 0 || strcmp(key, "speaking") == 0) dst = &orb_seq_replying;
    else if(strcmp(key, "ended") == 0) dst = &orb_seq_ended;
    else if(strcmp(key, "error") == 0) dst = &orb_seq_error;
    if(!dst) return;
    dst->frames = frames;
    dst->count = count;
}

void voice_ui_orb_tick(uint32_t dt_ms)
{
    if(!orb_anim_frames || orb_anim_count <= 1) return;
    orb_anim_accum_ms += dt_ms;
    while(orb_anim_accum_ms >= ORB_FRAME_MS) {
        orb_anim_accum_ms -= ORB_FRAME_MS;
        orb_anim_advance();
    }
}

static const orb_seq_t * orb_seq_for_label(const char * txt)
{
    if(!txt) return NULL;
    if(strcmp(txt, "idle") == 0) return orb_seq_idle.count ? &orb_seq_idle : NULL;
    if(strcmp(txt, "我来啦") == 0 || strcmp(txt, "ready") == 0)
        return orb_seq_ready.count ? &orb_seq_ready : NULL;
    if(strcmp(txt, "在听") == 0 || strcmp(txt, "聆听中") == 0)
        return orb_seq_listening.count ? &orb_seq_listening : NULL;
    if(strcmp(txt, "你在说") == 0)
        return orb_seq_user_speaking.count ? &orb_seq_user_speaking :
               (orb_seq_listening.count ? &orb_seq_listening : NULL);
    if(strcmp(txt, "在忙") == 0 || strcmp(txt, "工作中") == 0)
        return orb_seq_working.count ? &orb_seq_working : NULL;
    if(strcmp(txt, "在回答") == 0)
        return orb_seq_replying.count ? &orb_seq_replying : NULL;
    if(strcmp(txt, "聊完啦") == 0 || strcmp(txt, "结束") == 0)
        return orb_seq_ended.count ? &orb_seq_ended : NULL;
    if(strcmp(txt, "!") == 0 || strcmp(txt, "出错了") == 0)
        return orb_seq_error.count ? &orb_seq_error : NULL;
    return NULL;
}

static const lv_image_dsc_t * orb_still_for_label(const char * txt)
{
    if(!txt) return &img_char_idle;
    if(strcmp(txt, "idle") == 0) return &img_char_idle;
    if(strcmp(txt, "我来啦") == 0 || strcmp(txt, "ready") == 0) return &img_char_ready;
    if(strcmp(txt, "在听") == 0 || strcmp(txt, "聆听中") == 0) return &img_char_listening;
    if(strcmp(txt, "你在说") == 0) return &img_char_user_speaking;
    if(strcmp(txt, "在忙") == 0 || strcmp(txt, "工作中") == 0) return &img_char_working;
    if(strcmp(txt, "在回答") == 0) return &img_char_replying;
    if(strcmp(txt, "!") == 0 || strcmp(txt, "出错了") == 0) return &img_char_error;
    if(strcmp(txt, "聊完啦") == 0 || strcmp(txt, "结束") == 0) return &img_char_ended;
    return &img_char_idle;
}

#define CHAR_SRC 320
static int hub_char_scale = 256;

static lv_obj_t * make_hub(lv_obj_t * parent, uint32_t color, uint32_t glow,
                           const char * txt, int disk, bool with_spectrum)
{
    (void)color; (void)glow; (void)with_spectrum;
    orb_anim_stop();
    hub_disk_r = disk / 2;
    show_spectrum = false;

    const orb_seq_t * seq = orb_seq_for_label(txt);
    const lv_image_dsc_t * src_img = orb_still_for_label(txt);
    if(seq && seq->frames && seq->count > 0) {
        orb_anim_frames = seq->frames;
        orb_anim_count = seq->count;
        orb_anim_idx = 0;
        src_img = &orb_anim_frames[0];
    }

    /* Character art is 320x320; 'disk' is the on-screen size it is scaled to. */
    int char_sz = disk > 0 ? disk : 240;
    hub_target_sz = char_sz;
    hub_char_scale = 256 * char_sz / CHAR_SRC;
    const char * lab = txt ? txt : "";
    if(txt && strcmp(txt, "!") == 0) lab = "出错了";
    if(txt && (strcmp(txt, "idle") == 0 || strcmp(txt, "我来啦") == 0)) lab = "";
    bool has_lab = lab[0] != 0;
    int host_w = char_sz + 16;
    int host_h = char_sz + (has_lab ? 44 : 0);
    hub_host = lv_obj_create(parent);
    lv_obj_remove_style_all(hub_host);
    noscroll(hub_host);
    lv_obj_set_size(hub_host, host_w, host_h);
    lv_obj_set_style_bg_opa(hub_host, LV_OPA_TRANSP, 0);
    lv_obj_add_flag(hub_host, LV_OBJ_FLAG_OVERFLOW_VISIBLE);

        /* Persistent live character: reparent + tween, never recreate. */
    {
        char_live_state_t st = CHAR_ST_IDLE;
        if(txt) {
            if(strcmp(txt, "我来啦") == 0 || strcmp(txt, "ready") == 0) st = CHAR_ST_READY;
            else if(strcmp(txt, "在听") == 0 || strcmp(txt, "聆听中") == 0) st = CHAR_ST_LISTENING;
            else if(strcmp(txt, "你在说") == 0) st = CHAR_ST_USER_SPEAKING;
            else if(strcmp(txt, "在忙") == 0 || strcmp(txt, "工作中") == 0) st = CHAR_ST_WORKING;
            else if(strcmp(txt, "在回答") == 0) st = CHAR_ST_REPLYING;
            else if(strcmp(txt, "!") == 0 || strcmp(txt, "出错了") == 0) st = CHAR_ST_ERROR;
            else if(strcmp(txt, "聊完啦") == 0 || strcmp(txt, "结束") == 0) st = CHAR_ST_ENDED;
            else if(strcmp(txt, "idle") == 0) st = CHAR_ST_IDLE;
        }
        if(!hub_live) {
            hub_live = char_live_create(char_park ? char_park : hub_host, char_sz);
            char_live_set_state(st, 0);
            char_live_settle();
            live_bootstrapped = true;
        } else {
            lv_obj_set_parent(hub_live, hub_host);
            lv_obj_remove_flag(hub_live, LV_OBJ_FLAG_HIDDEN);
            char_live_set_display_size(char_sz, live_tween_ms);
            char_live_set_state(st, live_tween_ms);
        }
    }
    lv_obj_align(hub_live, LV_ALIGN_TOP_MID, 0, 0);
    hub_glow = hub_live;

hub_disk = lv_obj_create(hub_host);
    lv_obj_remove_style_all(hub_disk);
    noscroll(hub_disk);
    lv_obj_set_size(hub_disk, disk, 1);
    lv_obj_align(hub_disk, LV_ALIGN_TOP_MID, 0, char_sz - 1);
    lv_obj_set_style_bg_opa(hub_disk, LV_OPA_TRANSP, 0);
    (void)disk;

    /* State word sits under the character — never over the face */
    hub_label = lv_label_create(hub_host);
    lv_label_set_text(hub_label, lab);
    if(!has_lab) lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_style_text_font(hub_label, f_title, 0);
    lv_obj_set_style_text_color(hub_label, lv_color_hex(0x3D3A5C), 0);
    lv_obj_align(hub_label, LV_ALIGN_BOTTOM_MID, 0, -4);
    sync_hub_label_pos();

    /* live character advances via voice_ui_live_tick / scenario loop */

    hub_hint = NULL;
    return hub_host;
}

static void clear_main(void)
{
    orb_anim_stop();
    if(hub_live && char_park) {
        lv_obj_set_parent(hub_live, char_park);
    }
    if(main_area) lv_obj_clean(main_area);
    hub_host = hub_glow = hub_disk = hub_label = hub_hint = NULL;

    todo_badge = task_card = result_tag = NULL;
    for(int i = 0; i < 12; i++) wave_bars[i] = NULL;
    show_spectrum = false;
}

static void clear_full(void)
{
    orb_anim_stop();
    if(page_full) {
        lv_obj_add_flag(page_full, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clean(page_full);
    }
}

static void show_call_chrome(bool show_cap, bool show_bot)
{
    lv_obj_remove_flag(page_call, LV_OBJ_FLAG_HIDDEN);
    clear_full();
    if(show_cap) lv_obj_remove_flag(caption_area, LV_OBJ_FLAG_HIDDEN);
    else lv_obj_add_flag(caption_area, LV_OBJ_FLAG_HIDDEN);
    if(show_bot) lv_obj_remove_flag(bot_bar, LV_OBJ_FLAG_HIDDEN);
    else lv_obj_add_flag(bot_bar, LV_OBJ_FLAG_HIDDEN);
}

static void set_status(uint32_t dot_col, const char * text)
{
    if(status_dot) lv_obj_set_style_bg_color(status_dot, lv_color_hex(dot_col), 0);
    if(status_lbl) lv_label_set_text(status_lbl, text);
}

static void set_captions(const char * user, const char * asst)
{
    if(cap_user) {
        lv_label_set_text(cap_user, user ? user : "");
        if(!user || !user[0]) lv_obj_add_flag(cap_user, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_remove_flag(cap_user, LV_OBJ_FLAG_HIDDEN);
    }
    if(cap_asst) {
        lv_label_set_text(cap_asst, asst ? asst : "");
        if(!asst || !asst[0]) lv_obj_add_flag(cap_asst, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_remove_flag(cap_asst, LV_OBJ_FLAG_HIDDEN);
    }
}

static void build_bot_call(void)
{
    lv_obj_clean(bot_bar);
    bot_dock = lv_obj_create(bot_bar);
    noscroll(bot_dock);
    lv_obj_set_size(bot_dock, W - 36, 68);
    lv_obj_align(bot_dock, LV_ALIGN_CENTER, 0, 0);
    lv_obj_set_style_radius(bot_dock, 34, 0);
    lv_obj_set_style_bg_color(bot_dock, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_bg_opa(bot_dock, LV_OPA_90, 0);
    lv_obj_set_style_border_width(bot_dock, 0, 0);
    soft_shadow(bot_dock, 26, 8, (lv_opa_t)25);
    lv_obj_set_flex_flow(bot_dock, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(bot_dock, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_hor(bot_dock, 14, 0);

    make_soft_btn(bot_dock, "静音", 0xFFFFFF, COL_TEXT, 100, 48, false);
    make_soft_btn(bot_dock, "记录", 0xFFFFFF, COL_TEXT, 100, 48, false);

    lv_obj_t * vol = lv_obj_create(bot_dock);
    noscroll(vol);
    lv_obj_set_size(vol, 250, 48);
    lv_obj_set_style_radius(vol, 24, 0);
    lv_obj_set_style_bg_color(vol, lv_color_hex(0xF3F1FA), 0);
    lv_obj_set_style_bg_opa(vol, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(vol, 0, 0);
    lv_obj_set_flex_flow(vol, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(vol, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_hor(vol, 14, 0);

    lv_obj_t * minus = lv_label_create(vol);
    lv_label_set_text(minus, "-");
    lv_obj_set_style_text_font(minus, f_title, 0);
    lv_obj_set_style_text_color(minus, lv_color_hex(COL_TEXT), 0);

    lv_obj_t * mid = lv_obj_create(vol);
    lv_obj_remove_style_all(mid);
    noscroll(mid);
    lv_obj_set_size(mid, LV_SIZE_CONTENT, 40);
    lv_obj_set_flex_flow(mid, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(mid, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(mid, 8, 0);
    lv_obj_t * vl = lv_label_create(mid);
    lv_label_set_text(vl, "音量");
    lv_obj_set_style_text_font(vl, f_small, 0);
    lv_obj_set_style_text_color(vl, lv_color_hex(COL_MUTED), 0);
    make_level_bars(mid, 4, 5, COL_ACCENT);

    lv_obj_t * plus = lv_label_create(vol);
    lv_label_set_text(plus, "+");
    lv_obj_set_style_text_font(plus, f_title, 0);
    lv_obj_set_style_text_color(plus, lv_color_hex(COL_TEXT), 0);

    make_soft_btn(bot_dock, "结束聊天", COL_HANG, 0xFFFFFF, 130, 48, false);
    /* hangup red gradient */
    lv_obj_t * hang = lv_obj_get_child(bot_dock, lv_obj_get_child_count(bot_dock) - 1);
    lv_obj_set_style_bg_grad_color(hang, lv_color_hex(COL_HANG2), 0);
    lv_obj_set_style_bg_grad_dir(hang, LV_GRAD_DIR_VER, 0);
}

static void add_todo_badge(lv_obj_t * parent, const char * txt)
{
    todo_badge = lv_obj_create(parent);
    noscroll(todo_badge);
    lv_obj_set_size(todo_badge, LV_SIZE_CONTENT, 36);
    lv_obj_set_style_pad_hor(todo_badge, 16, 0);
    lv_obj_set_style_radius(todo_badge, 18, 0);
    lv_obj_set_style_bg_color(todo_badge, lv_color_hex(COL_WORK), 0);
    lv_obj_set_style_bg_grad_color(todo_badge, lv_color_hex(COL_ACCENT), 0);
    lv_obj_set_style_bg_grad_dir(todo_badge, LV_GRAD_DIR_HOR, 0);
    lv_obj_set_style_bg_opa(todo_badge, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(todo_badge, 0, 0);
    soft_shadow(todo_badge, 16, 4, LV_OPA_30);
    lv_obj_align(todo_badge, LV_ALIGN_TOP_RIGHT, -8, 4);
    lv_obj_t * l = lv_label_create(todo_badge);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, f_small, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(0xFFFFFF), 0);
    lv_obj_center(l);
}

static lv_obj_t * plain_box(lv_obj_t * parent)
{
    lv_obj_t * o = lv_obj_create(parent);
    lv_obj_remove_style_all(o);
    noscroll(o);
    lv_obj_set_style_bg_opa(o, LV_OPA_TRANSP, 0);
    lv_obj_add_flag(o, LV_OBJ_FLAG_OVERFLOW_VISIBLE);
    return o;
}

static lv_obj_t * text_label(lv_obj_t * parent, const char * txt, const lv_font_t * f, uint32_t col)
{
    lv_obj_t * l = lv_label_create(parent);
    lv_label_set_text(l, txt);
    lv_obj_set_style_text_font(l, f, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(col), 0);
    return l;
}

/* Side-by-side stage: big character on the left, a text column on the right. */
static lv_obj_t * make_stage_row(lv_obj_t * parent, int h)
{
    lv_obj_t * row = plain_box(parent);
    lv_obj_set_size(row, W, h);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(row, 28, 0);
    return row;
}

static lv_obj_t * make_text_col(lv_obj_t * parent, int w)
{
    lv_obj_t * col = plain_box(parent);
    lv_obj_set_size(col, w, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(col, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(col, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(col, 12, 0);
    return col;
}

/* Move the hub's state word out from under the character into a side column. */
static void hub_label_to(lv_obj_t * col)
{
    if(!hub_label) return;
    lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);
}

/* ---------- pages ---------- */

static void build_idle(void)
{
    clear_main();
    show_call_chrome(false, false);
    set_status(COL_ACCENT, "claudeVoice");
    set_captions("", "");

    lv_obj_set_flex_flow(main_area, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(main_area, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(main_area, 0, 0);
    lv_obj_set_size(main_area, W, H - TOP_H - BOT_H);
    lv_obj_align(main_area, LV_ALIGN_TOP_MID, 0, 0);

    lv_obj_t * row = make_stage_row(main_area, 300);
    lv_obj_set_style_pad_column(row, 36, 0);
    /* Companion character, large, waiting */
    make_hub(row, COL_ACCENT, COL_ACCENT2, "idle", 300, false);

    lv_obj_t * col = make_text_col(row, 400);
    lv_obj_set_style_pad_row(col, 16, 0);
    lv_obj_t * btn = make_soft_btn(col, "开始聊天", COL_IDLE_BTN, 0xFFFFFF, 220, 56, false);
    soft_shadow(btn, 28, 10, LV_OPA_30);

    lv_obj_t * sess = text_label(col, "绑定会话：my-project\n(Claude Code)", f_title, COL_TITLE);
    lv_obj_set_style_text_align(sess, LV_TEXT_ALIGN_CENTER, 0);

    text_label(col, "网关在线 · 轻触我，开始聊天", f_small, COL_MUTED);

    /* bottom floating dock: 记录 / 设置 */
    lv_obj_clean(bot_bar);
    lv_obj_remove_flag(bot_bar, LV_OBJ_FLAG_HIDDEN);
    bot_dock = lv_obj_create(bot_bar);
    noscroll(bot_dock);
    lv_obj_set_size(bot_dock, W - 80, 64);
    lv_obj_align(bot_dock, LV_ALIGN_CENTER, 0, 0);
    lv_obj_set_style_radius(bot_dock, 32, 0);
    lv_obj_set_style_bg_color(bot_dock, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_bg_opa(bot_dock, LV_OPA_90, 0);
    lv_obj_set_style_border_width(bot_dock, 0, 0);
    soft_shadow(bot_dock, 24, 8, (lv_opa_t)25);
    lv_obj_set_flex_flow(bot_dock, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(bot_dock, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_soft_btn(bot_dock, "记录", 0xFFFFFF, COL_TEXT, 160, 48, false);
    make_soft_btn(bot_dock, "设置", COL_ACCENT, 0xFFFFFF, 160, 48, true);
}

static void build_connecting(void)
{
    clear_main();
    show_call_chrome(false, false);
    set_status(COL_ACCENT, "我来啦");
    lv_obj_set_size(main_area, W, H - TOP_H - BOT_H);
    lv_obj_align(main_area, LV_ALIGN_TOP_MID, 0, 0);
    lv_obj_set_flex_flow(main_area, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(main_area, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(main_area, 0, 0);

    lv_obj_t * row = make_stage_row(main_area, 320);
    lv_obj_set_style_pad_column(row, 36, 0);
    /* Companion waking up / waving hello */
    make_hub(row, COL_ACCENT, COL_ACCENT2, "我来啦", 310, true);

    lv_obj_t * col = make_text_col(row, 380);
    lv_obj_set_style_pad_row(col, 14, 0);
    text_label(col, "正在准备…", f_display, COL_TITLE);
    text_label(col, "请稍等一下", f_body, COL_MUTED);

    lv_obj_clean(bot_bar);
    lv_obj_remove_flag(bot_bar, LV_OBJ_FLAG_HIDDEN);
    bot_dock = lv_obj_create(bot_bar);
    noscroll(bot_dock);
    lv_obj_set_size(bot_dock, 220, 64);
    lv_obj_align(bot_dock, LV_ALIGN_CENTER, 0, 0);
    lv_obj_set_style_radius(bot_dock, 32, 0);
    lv_obj_set_style_bg_color(bot_dock, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_bg_opa(bot_dock, LV_OPA_90, 0);
    lv_obj_set_style_border_width(bot_dock, 0, 0);
    soft_shadow(bot_dock, 24, 8, (lv_opa_t)25);
    lv_obj_set_flex_flow(bot_dock, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(bot_dock, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_soft_btn(bot_dock, "取消", 0xFFFFFF, COL_TEXT, 160, 48, false);
}

/* Call pages: give the main area more height (caption band shrinks to fit its
 * two lines) so the big character has room. */
static void grow_main_for_hub(void)
{
    int mh = MAIN_H + 56;          /* 260 */
    int ch = CAP_H - 56;           /* 84 */
    lv_obj_set_size(main_area, W, mh);
    lv_obj_align(main_area, LV_ALIGN_TOP_MID, 0, 0);
    lv_obj_set_size(caption_area, W, ch);
    lv_obj_align(caption_area, LV_ALIGN_TOP_MID, 0, mh);
    if(cap_card) lv_obj_set_size(cap_card, W - 64, ch - 8);
}

static void build_listening(bool speaking)
{
    clear_main();
    show_call_chrome(true, true);
    set_status(COL_LISTEN,
               speaking ? "你在说  ·  my-project" : "在听  ·  my-project");
    set_captions("你：帮我看一下这个分支的测试为什么挂了",
                 "助手：好，我去看一下。");
    build_bot_call();
    grow_main_for_hub();

    lv_obj_set_flex_flow(main_area, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(main_area, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(main_area, 0, 0);

    lv_obj_t * row = make_stage_row(main_area, MAIN_H + 56);
    lv_obj_set_style_pad_column(row, 40, 0);
    make_hub(row, COL_LISTEN, COL_LISTEN_GLOW,
             speaking ? "你在说" : "在听", 258, speaking);
    lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t * col = make_text_col(row, 300);
    lv_obj_set_style_pad_row(col, 10, 0);
    lv_obj_t * lab = text_label(col, speaking ? "你在说" : "在听", f_display, COL_TITLE);
    (void)lab;
    if(!speaking) {
        hub_hint = text_label(col, "可以说了", f_body, COL_MUTED);
    }

    add_todo_badge(main_area, "待办 1");
    lv_obj_add_flag(todo_badge, LV_OBJ_FLAG_IGNORE_LAYOUT);
}

static void build_working(void)
{
    clear_main();
    show_call_chrome(true, true);
    set_status(COL_WORK, "在忙  ·  my-project");
    set_captions("你：顺便把日志也看一下", "助手：好。");
    build_bot_call();
    grow_main_for_hub();

    lv_obj_set_flex_flow(main_area, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(main_area, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_hor(main_area, 16, 0);

    lv_obj_t * left = lv_obj_create(main_area);
    lv_obj_remove_style_all(left);
    noscroll(left);
    lv_obj_set_size(left, 250, MAIN_H + 56 - 4);
    lv_obj_set_flex_flow(left, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(left, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(left, 8, 0);
    make_hub(left, COL_WORK, COL_WORK_GLOW, "在忙", 206, false);
    lv_obj_set_style_pad_row(left, 0, 0);

    task_card = lv_obj_create(main_area);
    style_card(task_card);
    lv_obj_set_width(task_card, 470);
    lv_obj_set_height(task_card, LV_SIZE_CONTENT);
    lv_obj_set_style_border_width(task_card, 0, 0);
    lv_obj_set_style_outline_width(task_card, 0, 0);
    lv_obj_set_style_outline_width(task_card, 0, LV_PART_SCROLLBAR);
    lv_obj_set_scroll_dir(task_card, LV_DIR_NONE);
    lv_obj_remove_flag(task_card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scrollbar_mode(task_card, LV_SCROLLBAR_MODE_OFF);
    lv_obj_set_style_bg_opa(task_card, LV_OPA_COVER, 0);
    lv_obj_set_flex_flow(task_card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(task_card, 10, 0);

    lv_obj_t * th = lv_label_create(task_card);
    lv_label_set_text(th, "任务");
    lv_obj_set_style_text_font(th, f_small, 0);
    lv_obj_set_style_text_color(th, lv_color_hex(COL_WORK), 0);

    lv_obj_t * tt = lv_label_create(task_card);
    lv_label_set_text(tt, "→ 看一下这个分支的测试为什么挂了");
    lv_obj_set_style_text_font(tt, f_body, 0);
    lv_obj_set_style_text_color(tt, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_width(tt, LV_SIZE_CONTENT);
    lv_label_set_long_mode(tt, LV_LABEL_LONG_WRAP);

    lv_obj_t * tm = lv_label_create(task_card);
    lv_label_set_text(tm, "已进行  00:42");
    lv_obj_set_style_text_font(tm, f_small, 0);
    lv_obj_set_style_text_color(tm, lv_color_hex(COL_MUTED), 0);

    hub_hint = lv_label_create(task_card);
    lv_label_set_text(hub_hint, "仍可说话 / 插话");
    lv_obj_set_style_text_font(hub_hint, f_small, 0);
    lv_obj_set_style_text_color(hub_hint, lv_color_hex(COL_MUTED), 0);

    lv_obj_t * meta = lv_label_create(task_card);
    lv_label_set_text(meta, "待办 1  ·  本次派活 2");
    lv_obj_set_style_text_font(meta, f_small, 0);
    lv_obj_set_style_text_color(meta, lv_color_hex(COL_MUTED), 0);
}

static void build_speaking(void)
{
    clear_main();
    show_call_chrome(true, true);
    set_status(COL_SPEAK, "在回答  ·  my-project");
    /* Two short lines that fit the caption card completely */
    set_captions("", "助手：登录超时太短，已改为 30 秒并重跑。\n全部通过。");
    build_bot_call();
    grow_main_for_hub();

    lv_obj_set_flex_flow(main_area, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(main_area, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(main_area, 0, 0);

    lv_obj_t * row = make_stage_row(main_area, MAIN_H + 56);
    lv_obj_set_style_pad_column(row, 40, 0);
    /* Talking companion character (replaces old waveform card) */
    make_hub(row, COL_SPEAK, COL_SPEAK_GLOW, "在回答", 258, false);
    lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t * col = make_text_col(row, 320);
    lv_obj_set_style_pad_row(col, 14, 0);
    text_label(col, "在回答", f_display, COL_TITLE);

    result_tag = make_soft_btn(col, "结果", 0xFFFFFF, COL_SPEAK, 100, 40, false);
    lv_obj_set_style_border_width(result_tag, 2, 0);
    lv_obj_set_style_border_color(result_tag, lv_color_hex(COL_SPEAK), 0);

    hub_hint = text_label(col, "开口插话可打断播报", f_small, COL_MUTED);
}

static void build_history(void)
{
    clear_main();
    lv_obj_add_flag(page_call, LV_OBJ_FLAG_HIDDEN);
    clear_full();
    lv_obj_remove_flag(page_full, LV_OBJ_FLAG_HIDDEN);
    set_status(COL_ACCENT, "记录");

    lv_obj_set_flex_flow(page_full, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_hor(page_full, 16, 0);
    lv_obj_set_style_pad_ver(page_full, 8, 0);
    lv_obj_set_style_pad_row(page_full, 8, 0);
    noscroll(page_full);

    lv_obj_t * head = lv_obj_create(page_full);
    lv_obj_remove_style_all(head);
    noscroll(head);
    lv_obj_set_size(head, lv_pct(100), 46);
    lv_obj_set_flex_flow(head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(head, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(head, 16, 0);
    make_soft_btn(head, "返回", 0xFFFFFF, COL_TEXT, 100, 44, false);
    lv_obj_t * title = lv_label_create(head);
    lv_label_set_text(title, "这次的聊天");
    lv_obj_set_style_text_font(title, f_display, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(COL_TITLE), 0);

    struct { const char * tag; uint32_t col; const char * text; } items[] = {
        {"你", 0x4A90D9, "帮我看一下这个分支的测试为什么挂了"},
        {"助手", COL_SPEAK, "好，我去看一下。"},
        {"任务", COL_WORK, "→ 看一下这个分支的测试为什么挂了"},
        {"你", 0x4A90D9, "顺便把日志也看一下"},
        {"结果", COL_LISTEN, "测试挂在登录用例，超时太短……"},
    };
    for(unsigned i = 0; i < sizeof(items) / sizeof(items[0]); i++) {
        lv_obj_t * card = lv_obj_create(page_full);
        style_card(card);
        lv_obj_set_width(card, lv_pct(100));
        lv_obj_set_height(card, LV_SIZE_CONTENT);
        lv_obj_set_style_pad_ver(card, 8, 0);
        lv_obj_set_style_pad_hor(card, 14, 0);
        lv_obj_set_flex_flow(card, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(card, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(card, 12, 0);

        lv_obj_t * tag = lv_obj_create(card);
        noscroll(tag);
        lv_obj_set_size(tag, 64, 32);
        lv_obj_set_style_radius(tag, 16, 0);
        lv_obj_set_style_bg_color(tag, lv_color_hex(items[i].col), 0);
        lv_obj_set_style_bg_opa(tag, LV_OPA_COVER, 0);
        lv_obj_set_style_border_width(tag, 0, 0);
        lv_obj_t * tl = lv_label_create(tag);
        lv_label_set_text(tl, items[i].tag);
        lv_obj_set_style_text_font(tl, f_small, 0);
        lv_obj_set_style_text_color(tl, lv_color_hex(0xFFFFFF), 0);
        lv_obj_center(tl);

        lv_obj_t * tx = lv_label_create(card);
        lv_label_set_text(tx, items[i].text);
        lv_obj_set_style_text_font(tx, f_body, 0);
        lv_obj_set_style_text_color(tx, lv_color_hex(COL_TITLE), 0);
        lv_obj_set_width(tx, 640);
        lv_label_set_long_mode(tx, LV_LABEL_LONG_DOT);
        soft_shadow(card, 28, 10, (lv_opa_t)18);
    }
}

static void build_error(void)
{
    clear_main();
    lv_obj_add_flag(page_call, LV_OBJ_FLAG_HIDDEN);
    clear_full();
    lv_obj_remove_flag(page_full, LV_OBJ_FLAG_HIDDEN);
    set_status(COL_ERR, "出了点问题");

    lv_obj_set_flex_flow(page_full, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(page_full, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(page_full, 24, 0);
    lv_obj_set_style_pad_row(page_full, 0, 0);
    noscroll(page_full);

    make_hub(page_full, COL_ERR, 0xFFD0D6, "!", 320, false);
    lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t * col = make_text_col(page_full, 420);
    lv_obj_set_style_pad_row(col, 12, 0);
    text_label(col, "出错了", f_title, COL_TITLE);
    text_label(col, "与 Mac 网关的连接断开", f_display, COL_TITLE);
    text_label(col, "正在重连… 第 3 次", f_body, COL_MUTED);

    lv_obj_t * row = plain_box(col);
    lv_obj_set_size(row, 400, 60);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_soft_btn(row, "立即重试", COL_ACCENT, 0xFFFFFF, 180, 50, true);
    make_soft_btn(row, "设置", 0xFFFFFF, COL_TEXT, 140, 50, false);

    text_label(col, "也可能是：Wi-Fi 未连接 /\n语音服务失败 / 未配对", f_small, COL_MUTED);
    lv_obj_set_style_text_align(lv_obj_get_child(col, -1), LV_TEXT_ALIGN_CENTER, 0);
}

static void build_ended(void)
{
    clear_main();
    lv_obj_add_flag(page_call, LV_OBJ_FLAG_HIDDEN);
    clear_full();
    lv_obj_remove_flag(page_full, LV_OBJ_FLAG_HIDDEN);
    set_status(COL_ACCENT2, "聊完啦");

    lv_obj_set_flex_flow(page_full, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(page_full, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(page_full, 16, 0);
    lv_obj_set_style_pad_row(page_full, 0, 0);
    noscroll(page_full);

    make_hub(page_full, COL_ACCENT2, 0xE8DCF8, "聊完啦", 310, false);
    lv_obj_add_flag(hub_label, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t * col = make_text_col(page_full, 444);
    lv_obj_set_style_pad_row(col, 12, 0);
    text_label(col, "聊完啦", f_title, COL_TITLE);
    text_label(col, "安静了一会儿，先聊到这里", f_display, COL_TITLE);

    lv_obj_t * card = lv_obj_create(col);
    style_card(card);
    lv_obj_set_width(card, 440);
    lv_obj_set_height(card, LV_SIZE_CONTENT);
    lv_obj_set_style_pad_ver(card, 12, 0);
    lv_obj_set_flex_flow(card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(card, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    text_label(card, "时长 16:40 · 你说了 23 句 · 派活 5 次", f_small, COL_TEXT);

    lv_obj_t * row = plain_box(col);
    lv_obj_set_size(row, 420, 60);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_soft_btn(row, "再聊一次", COL_IDLE_BTN, 0xFFFFFF, 180, 52, false);
    make_soft_btn(row, "回待机", 0xFFFFFF, COL_TEXT, 160, 52, false);

    text_label(col, "5 秒后回到待机", f_small, COL_MUTED);
}

static void build_settings(void)
{
    clear_main();
    lv_obj_add_flag(page_call, LV_OBJ_FLAG_HIDDEN);
    clear_full();
    lv_obj_remove_flag(page_full, LV_OBJ_FLAG_HIDDEN);
    set_status(COL_ACCENT, "设置");

    lv_obj_set_flex_flow(page_full, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_hor(page_full, 20, 0);
    lv_obj_set_style_pad_ver(page_full, 10, 0);
    lv_obj_set_style_pad_row(page_full, 8, 0);
    noscroll(page_full);

    lv_obj_t * head = lv_obj_create(page_full);
    lv_obj_remove_style_all(head);
    noscroll(head);
    lv_obj_set_size(head, lv_pct(100), 48);
    lv_obj_set_flex_flow(head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(head, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_soft_btn(head, "返回", 0xFFFFFF, COL_TEXT, 100, 40, false);

    lv_obj_t * list = lv_obj_create(page_full);
    style_card(list);
    lv_obj_set_width(list, lv_pct(100));
    lv_obj_set_height(list, 310);
    lv_obj_set_style_pad_all(list, 10, 0);
    soft_shadow(list, 36, 14, (lv_opa_t)16);
    lv_obj_set_style_pad_row(list, 0, 0);
    lv_obj_set_flex_flow(list, LV_FLEX_FLOW_COLUMN);

    struct { const char * k; int kind; } rows[] = {
        {"Wi-Fi", 1}, {"网关", 2}, {"音量", 3}, {"亮度", 4},
        {"字幕", 5}, {"待机熄屏", 6},
    };
    for(unsigned i = 0; i < sizeof(rows) / sizeof(rows[0]); i++) {
        lv_obj_t * row = lv_obj_create(list);
        lv_obj_remove_style_all(row);
        noscroll(row);
        lv_obj_set_size(row, lv_pct(100), 46);
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_hor(row, 12, 0);
        if(i > 0) {
            lv_obj_set_style_border_width(row, 0, 0);
            lv_obj_set_style_border_side(row, LV_BORDER_SIDE_TOP, 0);
            lv_obj_set_style_border_color(row, lv_color_hex(0xEEEAF8), 0);
            lv_obj_set_style_border_width(row, 1, 0);
        }
        lv_obj_t * k = lv_label_create(row);
        lv_label_set_text(k, rows[i].k);
        lv_obj_set_style_text_font(k, f_body, 0);
        lv_obj_set_style_text_color(k, lv_color_hex(COL_TITLE), 0);

        if(rows[i].kind == 1) {
            lv_obj_t * v = lv_label_create(row);
            lv_label_set_text(v, "MyHome-5G · 已连接");
            lv_obj_set_style_text_font(v, f_small, 0);
            lv_obj_set_style_text_color(v, lv_color_hex(COL_MUTED), 0);
        } else if(rows[i].kind == 2) {
            lv_obj_t * v = lv_label_create(row);
            lv_label_set_text(v, "自动发现 · 已配对");
            lv_obj_set_style_text_font(v, f_small, 0);
            lv_obj_set_style_text_color(v, lv_color_hex(COL_MUTED), 0);
        } else if(rows[i].kind == 3) {
            make_level_bars(row, 4, 5, COL_ACCENT);
        } else if(rows[i].kind == 4) {
            make_level_bars(row, 5, 5, COL_ACCENT);
        } else if(rows[i].kind == 5) {
            lv_obj_t * v = lv_label_create(row);
            lv_label_set_text(v, "开 · 字号 大");
            lv_obj_set_style_text_font(v, f_small, 0);
            lv_obj_set_style_text_color(v, lv_color_hex(COL_MUTED), 0);
        } else {
            lv_obj_t * v = lv_label_create(row);
            lv_label_set_text(v, "5 分钟");
            lv_obj_set_style_text_font(v, f_small, 0);
            lv_obj_set_style_text_color(v, lv_color_hex(COL_MUTED), 0);
        }
    }

    lv_obj_t * foot = lv_obj_create(page_full);
    lv_obj_remove_style_all(foot);
    noscroll(foot);
    lv_obj_set_size(foot, lv_pct(100), 56);
    lv_obj_set_flex_flow(foot, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(foot, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t * lab = lv_label_create(foot);
    lv_label_set_text(lab, "配网 / 配对");
    lv_obj_set_style_text_font(lab, f_small, 0);
    lv_obj_set_style_text_color(lab, lv_color_hex(COL_MUTED), 0);
    lv_obj_t * btns = lv_obj_create(foot);
    lv_obj_remove_style_all(btns);
    noscroll(btns);
    lv_obj_set_size(btns, LV_SIZE_CONTENT, 48);
    lv_obj_set_flex_flow(btns, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(btns, 12, 0);
    make_soft_btn(btns, "重新配网", 0xFFFFFF, COL_TEXT, 130, 44, false);
    make_soft_btn(btns, "重新配对", COL_ACCENT, 0xFFFFFF, 130, 44, true);
}


void voice_ui_live_set_tween_ms(uint32_t ms) { live_tween_ms = ms ? ms : 1; }
void voice_ui_live_settle(void) { if(char_live_obj()) char_live_settle(); sync_hub_label_pos(); }
/* Keep the state word under the character's current feet while the display
 * size tweens. At the settled size this is exactly BOTTOM_MID -4. */
static void sync_hub_label_pos(void)
{
    if(!hub_label || !hub_host || !hub_live) return;
    if(lv_obj_has_flag(hub_label, LV_OBJ_FLAG_HIDDEN)) return;
    if(lv_obj_get_parent(hub_label) != hub_host) return;
    int cur = char_live_display_size();
    if(cur == hub_target_sz) {
        lv_obj_align(hub_label, LV_ALIGN_BOTTOM_MID, 0, -4);
        lv_obj_set_style_opa(hub_label, LV_OPA_COVER, 0);
        return;
    }
    lv_obj_update_layout(hub_host);
    int host_h = lv_obj_get_height(hub_host);
    int lh = lv_obj_get_height(hub_label);
    int settled_y = host_h - 4 - lh;
    int y = settled_y + (cur - hub_target_sz);
    lv_obj_align(hub_label, LV_ALIGN_TOP_MID, 0, y);
    lv_obj_update_layout(hub_host);

    /* Following the feet can push the word into the conversation card, which is
     * drawn over it. If the whole word cannot sit below the current feet and
     * above the card, hide it until it fits. Never show a half-cut word. */
    bool fits = true;
    if(cap_card && !lv_obj_has_flag(caption_area, LV_OBJ_FLAG_HIDDEN)) {
        lv_area_t la, ca;
        lv_obj_get_coords(hub_label, &la);
        lv_obj_get_coords(cap_card, &ca);
        if(la.y2 >= ca.y1 - 2) fits = false;
    }
    lv_obj_set_style_opa(hub_label, fits ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
}

void voice_ui_live_tick(uint32_t dt_ms)
{
    if(char_live_obj()) char_live_tick(dt_ms);
    sync_hub_label_pos();
}

void voice_ui_set_state(voice_ui_state_t state)
{
    /* restore main_area size defaults for call pages */
    if(main_area) {
        lv_obj_set_size(main_area, W, MAIN_H);
        lv_obj_align(main_area, LV_ALIGN_TOP_MID, 0, 0);
    }
    if(caption_area) {
        lv_obj_set_size(caption_area, W, CAP_H);
        lv_obj_align(caption_area, LV_ALIGN_TOP_MID, 0, MAIN_H);
    }
    if(cap_card) {
        lv_obj_set_size(cap_card, W - 64, CAP_H - 16);
    }
    switch(state) {
    case VOICE_UI_IDLE: build_idle(); break;
    case VOICE_UI_CONNECTING: build_connecting(); break;
    case VOICE_UI_LISTENING: build_listening(false); break;
    case VOICE_UI_USER_SPEAKING: build_listening(true); break;
    case VOICE_UI_WORKING: build_working(); break;
    case VOICE_UI_SPEAKING: build_speaking(); break;
    case VOICE_UI_HISTORY: build_history(); break;
    case VOICE_UI_ERROR: build_error(); break;
    case VOICE_UI_ENDED: build_ended(); break;
    case VOICE_UI_SETTINGS: build_settings(); break;
    default: break;
    }
}

void voice_ui_create(void)
{
    if(!f_title) f_title = LV_FONT_DEFAULT;
    if(!f_body) f_body = LV_FONT_DEFAULT;
    if(!f_small) f_small = LV_FONT_DEFAULT;
    if(!f_display) f_display = f_title;

    root = lv_obj_create(lv_screen_active());
    lv_obj_remove_style_all(root);
    noscroll(root);
    lv_obj_set_size(root, W, H);
    lv_obj_set_style_bg_color(root, lv_color_hex(COL_BG), 0);
    lv_obj_set_style_bg_opa(root, LV_OPA_COVER, 0);
    add_waves(root);

    char_park = lv_obj_create(root);
    lv_obj_remove_style_all(char_park);
    lv_obj_set_size(char_park, 1, 1);
    lv_obj_add_flag(char_park, LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_style_bg_opa(char_park, LV_OPA_TRANSP, 0);
    hub_live = char_live_create(char_park, 240);
    live_bootstrapped = false;

    /* Top status — floating, no hard bar */
    top_bar = lv_obj_create(root);
    lv_obj_remove_style_all(top_bar);
    noscroll(top_bar);
    lv_obj_set_style_bg_opa(top_bar, LV_OPA_TRANSP, 0);
    lv_obj_set_size(top_bar, W, TOP_H);
    lv_obj_align(top_bar, LV_ALIGN_TOP_MID, 0, 0);
    lv_obj_set_style_pad_hor(top_bar, 20, 0);
    lv_obj_set_flex_flow(top_bar, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(top_bar, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t * left = lv_obj_create(top_bar);
    lv_obj_remove_style_all(left);
    noscroll(left);
    lv_obj_set_style_bg_opa(left, LV_OPA_TRANSP, 0);
    lv_obj_set_size(left, LV_SIZE_CONTENT, TOP_H);
    lv_obj_set_flex_flow(left, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(left, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(left, 10, 0);

    status_dot = lv_obj_create(left);
    noscroll(status_dot);
    lv_obj_set_size(status_dot, 12, 12);
    lv_obj_set_style_radius(status_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(status_dot, lv_color_hex(COL_ACCENT), 0);
    lv_obj_set_style_bg_opa(status_dot, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(status_dot, 0, 0);
    soft_shadow(status_dot, 8, 0, LV_OPA_40);

    status_lbl = lv_label_create(left);
    lv_label_set_text(status_lbl, "claudeVoice");
    lv_obj_set_style_text_font(status_lbl, f_body, 0);
    lv_obj_set_style_text_color(status_lbl, lv_color_hex(COL_TITLE), 0);

    lv_obj_t * right = lv_obj_create(top_bar);
    lv_obj_remove_style_all(right);
    noscroll(right);
    lv_obj_set_style_bg_opa(right, LV_OPA_TRANSP, 0);
    lv_obj_set_size(right, LV_SIZE_CONTENT, TOP_H);
    lv_obj_set_flex_flow(right, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(right, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(right, 10, 0);

    lv_obj_t * wifi = lv_label_create(right);
    lv_label_set_text(wifi, "Wi-Fi");
    lv_obj_set_style_text_font(wifi, f_small, 0);
    lv_obj_set_style_text_color(wifi, lv_color_hex(COL_MUTED), 0);
    add_signal_bars(right, 3, 4, COL_MUTED);

    lv_obj_t * gw_dot = lv_obj_create(right);
    noscroll(gw_dot);
    lv_obj_set_size(gw_dot, 10, 10);
    lv_obj_set_style_radius(gw_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(gw_dot, lv_color_hex(COL_LISTEN), 0);
    lv_obj_set_style_bg_opa(gw_dot, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(gw_dot, 0, 0);
    lv_obj_t * gw = lv_label_create(right);
    lv_label_set_text(gw, "网关");
    lv_obj_set_style_text_font(gw, f_small, 0);
    lv_obj_set_style_text_color(gw, lv_color_hex(COL_MUTED), 0);

    clock_lbl = lv_label_create(right);
    lv_label_set_text(clock_lbl, "12:08");
    lv_obj_set_style_text_font(clock_lbl, f_body, 0);
    lv_obj_set_style_text_color(clock_lbl, lv_color_hex(COL_TITLE), 0);

    /* Call page */
    page_call = lv_obj_create(root);
    lv_obj_remove_style_all(page_call);
    noscroll(page_call);
    lv_obj_set_style_bg_opa(page_call, LV_OPA_TRANSP, 0);
    lv_obj_set_size(page_call, W, H - TOP_H);
    lv_obj_align(page_call, LV_ALIGN_BOTTOM_MID, 0, 0);

    main_area = lv_obj_create(page_call);
    lv_obj_remove_style_all(main_area);
    noscroll(main_area);
    lv_obj_set_style_bg_opa(main_area, LV_OPA_TRANSP, 0);
    lv_obj_set_size(main_area, W, MAIN_H);
    lv_obj_align(main_area, LV_ALIGN_TOP_MID, 0, 0);
    lv_obj_set_style_pad_all(main_area, 8, 0);

    caption_area = lv_obj_create(page_call);
    lv_obj_remove_style_all(caption_area);
    noscroll(caption_area);
    lv_obj_set_style_bg_opa(caption_area, LV_OPA_TRANSP, 0);
    lv_obj_add_flag(caption_area, LV_OBJ_FLAG_OVERFLOW_VISIBLE);
    lv_obj_set_size(caption_area, W, CAP_H);
    lv_obj_align(caption_area, LV_ALIGN_TOP_MID, 0, MAIN_H);
    lv_obj_set_style_pad_hor(caption_area, 28, 0);
    lv_obj_set_style_pad_ver(caption_area, 6, 0);

    cap_card = lv_obj_create(caption_area);
    noscroll(cap_card);
    lv_obj_set_size(cap_card, W - 64, CAP_H - 16);
    lv_obj_align(cap_card, LV_ALIGN_CENTER, 0, 0);
    lv_obj_set_style_radius(cap_card, 22, 0);
    lv_obj_set_style_bg_color(cap_card, lv_color_hex(0xFFFFFF), 0);
    lv_obj_set_style_bg_opa(cap_card, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(cap_card, 0, 0);
    soft_shadow(cap_card, 24, 8, LV_OPA_10);
    lv_obj_set_style_pad_hor(cap_card, 18, 0);
    lv_obj_set_style_pad_ver(cap_card, 10, 0);
    lv_obj_set_flex_flow(cap_card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(cap_card, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(cap_card, 6, 0);
    lv_obj_add_flag(cap_card, LV_OBJ_FLAG_OVERFLOW_VISIBLE);

    cap_user = lv_label_create(cap_card);
    lv_obj_set_style_text_font(cap_user, f_body, 0);
    lv_obj_set_style_text_color(cap_user, lv_color_hex(0x4A90D9), 0);
    lv_obj_set_width(cap_user, W - 80);
    lv_label_set_long_mode(cap_user, LV_LABEL_LONG_WRAP);
    lv_label_set_text(cap_user, "");

    cap_asst = lv_label_create(cap_card);
    lv_obj_set_style_text_font(cap_asst, f_body, 0);
    lv_obj_set_style_text_color(cap_asst, lv_color_hex(COL_TITLE), 0);
    lv_obj_set_width(cap_asst, W - 80);
    lv_label_set_long_mode(cap_asst, LV_LABEL_LONG_WRAP);
    lv_label_set_text(cap_asst, "");

    bot_bar = lv_obj_create(page_call);
    lv_obj_remove_style_all(bot_bar);
    noscroll(bot_bar);
    lv_obj_set_style_bg_opa(bot_bar, LV_OPA_TRANSP, 0);
    lv_obj_set_size(bot_bar, W, BOT_H);
    lv_obj_align(bot_bar, LV_ALIGN_BOTTOM_MID, 0, 0);

    page_full = lv_obj_create(root);
    lv_obj_remove_style_all(page_full);
    noscroll(page_full);
    lv_obj_set_style_bg_opa(page_full, LV_OPA_TRANSP, 0);
    lv_obj_set_size(page_full, W, H - TOP_H);
    lv_obj_align(page_full, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_obj_add_flag(page_full, LV_OBJ_FLAG_HIDDEN);

    voice_ui_set_state(VOICE_UI_IDLE);
}

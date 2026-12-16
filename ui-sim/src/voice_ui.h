/**
 * @file voice_ui.h
 * claudeVoice 拟人角色样例界面（800×480）
 * 布局按方案草稿第 6 节线框；视觉风格对齐 LVGL Music demo 精致浅色风。
 * character-ui-sample：中心为卡通陪伴角色，文案去电话隐喻。
 */
#ifndef VOICE_UI_H
#define VOICE_UI_H

#ifdef __cplusplus
extern "C" {
#endif

#include <lvgl.h>
#include <stdint.h>
#include <stdbool.h>

typedef enum {
    VOICE_UI_IDLE = 0,
    VOICE_UI_CONNECTING,
    VOICE_UI_LISTENING,
    VOICE_UI_USER_SPEAKING,
    VOICE_UI_WORKING,
    VOICE_UI_SPEAKING,
    VOICE_UI_HISTORY,
    VOICE_UI_ERROR,
    VOICE_UI_ENDED,
    VOICE_UI_SETTINGS,
    VOICE_UI_COUNT
} voice_ui_state_t;

/* title=粗体大号, body=字幕正文, small=辅助, display=超大主标题(可选同 title) */
void voice_ui_set_fonts(const lv_font_t * title, const lv_font_t * body,
                        const lv_font_t * small, const lv_font_t * display);
void voice_ui_create(void);
void voice_ui_set_state(voice_ui_state_t state);
void voice_ui_set_level(int level_0_100);
void voice_ui_tick_spectrum(uint32_t frames);

/* Register a cloud-orb frame sequence (RGB565A8 image descriptors).
 * Keys: "listening", "thinking", "speaking". Ownership stays with caller. */
void voice_ui_orb_set_seq(const char * key, const lv_image_dsc_t * frames, int count);

/* Advance orb animation by dt_ms (also driven by an internal timer). */
void voice_ui_orb_tick(uint32_t dt_ms);

/* Number of stored frames in the orb sequence shown on the current page (0 if none). */
int voice_ui_orb_frame_count(void);
int voice_ui_orb_frame_index(void);
/* Capture helper: show stored frame idx directly and pause timer-driven advance. */
void voice_ui_orb_set_frame(int idx);

/* Live character (parameter-driven). */
void voice_ui_live_tick(uint32_t dt_ms);
void voice_ui_live_set_tween_ms(uint32_t ms);
void voice_ui_live_settle(void);

#ifdef __cplusplus
}
#endif
#endif

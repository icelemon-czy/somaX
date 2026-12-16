/**
 * @file char_live.h
 * Parameter-driven live character. Pose tweens in C; desktop redraw uses the
 * approved draw_from_pose rasterizer so the simulator matches character-ui-sample.
 */
#ifndef CHAR_LIVE_H
#define CHAR_LIVE_H

#ifdef __cplusplus
extern "C" {
#endif

#include <lvgl.h>
#include <stdbool.h>
#include <stdint.h>

typedef enum {
    CHAR_ST_IDLE = 0,
    CHAR_ST_READY,
    CHAR_ST_LISTENING,
    CHAR_ST_USER_SPEAKING,
    CHAR_ST_WORKING,
    CHAR_ST_REPLYING,
    CHAR_ST_ERROR,
    CHAR_ST_ENDED,
    CHAR_ST_COUNT
} char_live_state_t;

/* Optional part registration kept for asset accounting / future on-device path. */
void char_live_register_part(const char * name, const lv_image_dsc_t * img,
                             int origin_x, int origin_y,
                             float pivot_x, float pivot_y);

/* Create once. Parent should be a persistent park node. */
lv_obj_t * char_live_create(lv_obj_t * parent, int display_size);
lv_obj_t * char_live_obj(void);
void char_live_reset(void); /* only on full UI teardown */

void char_live_set_state(char_live_state_t state, uint32_t tween_ms);
void char_live_set_level(int level_0_100);
/* Animate on-screen size (e.g. working page smaller). */
void char_live_set_display_size(int display_size, uint32_t tween_ms);
void char_live_tick(uint32_t dt_ms);
void char_live_settle(void);
/* Force redraw of current pose into the LVGL image (calls desktop rasterizer). */
void char_live_redraw(void);

char_live_state_t char_live_state(void);
float char_live_tween_progress(void);
int char_live_display_size(void);
char_live_state_t char_live_state_from_voice(int voice_ui_state);

/* Where render_live_frame.py and temp files live (set from main). */
void char_live_set_render_paths(const char * scripts_dir, const char * work_dir);

#ifdef __cplusplus
}
#endif
#endif

/* Live character: pose tweens in C; pixels from approved draw_from_pose. */
#include "char_live.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define CHAR_SRC 320
#define TAU (2.0f * (float)M_PI)
#define FRAME_BYTES ((size_t)CHAR_SRC * CHAR_SRC * 4)

typedef struct {
    float bob, tilt, lean, squash;
    float blink, look_x, look_y, mouth_open;
    float arm_l_p, arm_r_p, ear_l, ear_r;
    float blush, shadow, cx_off, scale;
    int eyes, brow, mouth;
    int arm_l_kind, arm_r_kind;
    int extras;
} pose_t;

enum {
    EYE_OPEN = 0, EYE_HAPPY, EYE_WIDE, EYE_CLOSED,
    BROW_NEUTRAL = 0, BROW_RAISED, BROW_FOCUS, BROW_WORRIED, BROW_SLEEPY,
    MOUTH_SMILE = 0, MOUTH_GRIN, MOUTH_O, MOUTH_SMALL, MOUTH_THINK, MOUTH_WAVY, MOUTH_TALK,
    ARM_REST = 0, ARM_LIFT, ARM_WAVE, ARM_CUP, ARM_FRONT, ARM_CHIN, ARM_BELLY, ARM_GESTURE, ARM_FIDGET
};
enum {
    EX_WAVE = 1, EX_LISTEN = 2, EX_SPARK = 4, EX_THINK = 8,
    EX_TALK = 16, EX_SWEAT = 32, EX_QUESTION = 64, EX_ZZZ = 128
};

static lv_obj_t * root;
static lv_obj_t * img_obj;
static uint8_t * frame_buf;
static lv_image_dsc_t frame_dsc;
static int display_size = 240;
static int display_size_from = 240;
static int display_size_to = 240;
static float size_tween_t = 1.f;
static float size_tween_dur = 0.42f;
static int char_scale = 256;
static pose_t pose, from_pose;
static char_live_state_t cur_state = CHAR_ST_IDLE;
static char_live_state_t to_state = CHAR_ST_IDLE;
static float tween_t = 1.f;
static float tween_dur = 0.42f;
static float time_s = 0.f;
static float level = 0.f;
static float blink_in = 2.f;
static float blink_phase = -1.f;
static float blink_dur = 0.1f;
static uint32_t rng_state = 1;
static char scripts_dir[512] = "scripts";
static char work_dir[512] = "/tmp/char_live";
static int g_part_n;

void char_live_register_part(const char * name, const lv_image_dsc_t * img,
                             int origin_x, int origin_y, float pivot_x, float pivot_y)
{
    (void)img; (void)origin_x; (void)origin_y; (void)pivot_x; (void)pivot_y;
    if(name) g_part_n++;
}

void char_live_set_render_paths(const char * scripts, const char * work)
{
    if(scripts) snprintf(scripts_dir, sizeof(scripts_dir), "%s", scripts);
    if(work) snprintf(work_dir, sizeof(work_dir), "%s", work);
}

static float frand(void)
{
    rng_state = rng_state * 1664525u + 1013904223u;
    return (rng_state >> 8) / 16777215.f;
}
static float clampf(float v, float a, float b) { return v < a ? a : (v > b ? b : v); }
static float ease(float t) { t = clampf(t, 0.f, 1.f); return t * t * (3.f - 2.f * t); }
static float pulse(float x) { x = clampf(x, 0.f, 1.f); return sinf(x * (float)M_PI); }
static void pose_zero(pose_t * p)
{
    memset(p, 0, sizeof(*p));
    p->eyes = EYE_OPEN; p->brow = BROW_NEUTRAL; p->mouth = MOUTH_SMILE;
    p->blush = 1.f; p->shadow = 1.f; p->scale = 1.f;
}

static void state_motion(char_live_state_t st, float t, float lev, pose_t * o)
{
    pose_zero(o);
    float ph = t * TAU;
    float lt = fmodf(t, 1.f); if(lt < 0) lt += 1.f;
    if(st == CHAR_ST_LISTENING) o->cx_off = 38.f;
    else if(st == CHAR_ST_USER_SPEAKING) o->cx_off = -26.f;
    else if(st == CHAR_ST_READY || st == CHAR_ST_ENDED) o->cx_off = -12.f;
    switch(st) {
    case CHAR_ST_IDLE: {
        float br = sinf(ph);
        o->bob = -br * 5.f; o->squash = br * 0.025f; o->mouth = MOUTH_GRIN;
        o->arm_l_kind = ARM_REST; o->arm_l_p = -3.f * br;
        float lift = (lt >= 0.28f && lt < 0.50f) ? pulse((lt - 0.28f) / 0.22f) : 0.f;
        if(lift > 0.05f) { o->arm_r_kind = ARM_LIFT; o->arm_r_p = lift; }
        else { o->arm_r_kind = ARM_REST; o->arm_r_p = -3.f * br; }
        if(lt >= 0.10f && lt < 0.26f)
            o->ear_l = 10.f * pulse((lt - 0.10f) / 0.16f) * sinf((lt - 0.10f) / 0.16f * TAU * 1.5f);
        o->shadow = 1.f - 0.06f * br;
    } break;
    case CHAR_ST_READY: {
        float hop = fabsf(sinf(ph));
        o->bob = -hop * 6.f; o->squash = (hop - 0.5f) * 0.05f; o->shadow = 1.f - 0.18f * hop;
        o->mouth = MOUTH_GRIN; o->brow = BROW_RAISED;
        o->eyes = (lt > 0.2f && lt < 0.45f) ? EYE_HAPPY : EYE_OPEN;
        o->arm_r_kind = ARM_WAVE; o->arm_r_p = sinf(ph * 3.f);
        o->arm_l_kind = ARM_REST; o->arm_l_p = -4.f * hop;
        o->ear_l = o->ear_r = -6.f * hop; o->extras = EX_WAVE;
    } break;
    case CHAR_ST_LISTENING: {
        o->tilt = 10.f + 7.f * sinf(ph) + 3.f * lev;
        o->bob = sinf(ph) * 4.f; o->look_x = 4.f; o->look_y = -1.f;
        o->brow = BROW_RAISED; o->mouth = MOUTH_SMALL;
        o->ear_l = 8.f * sinf(ph) + 6.f * lev;
        if(lt >= 0.40f && lt < 0.58f) {
            float tw = pulse((lt - 0.40f) / 0.18f);
            o->ear_r = 16.f * tw * sinf((lt - 0.40f) / 0.18f * TAU * 1.5f);
        } else o->ear_r = 4.f * lev;
        o->arm_l_kind = ARM_CUP; o->arm_l_p = sinf(ph); o->extras = EX_LISTEN;
    } break;
    case CHAR_ST_USER_SPEAKING: {
        float nod = sinf(ph * 2.f);
        o->lean = 0.05f + 0.06f * (0.5f + 0.5f * nod) + 0.04f * lev;
        o->bob = nod * 7.f; o->tilt = -8.f + 4.f * nod;
        o->eyes = EYE_WIDE; o->look_x = -3.f; o->brow = BROW_RAISED; o->mouth = MOUTH_O;
        o->arm_l_kind = o->arm_r_kind = ARM_FRONT; o->arm_l_p = o->arm_r_p = nod;
        o->extras = EX_SPARK;
    } break;
    case CHAR_ST_WORKING: {
        o->bob = sinf(ph) * 3.f;
        float lx;
        if(lt < 0.40f) lx = 9.f;
        else if(lt < 0.52f) lx = 9.f - 18.f * (lt - 0.40f) / 0.12f;
        else if(lt < 0.86f) lx = -9.f;
        else if(lt < 0.98f) lx = -9.f + 18.f * (lt - 0.86f) / 0.12f;
        else lx = 9.f;
        o->look_x = lx; o->look_y = -10.f; o->tilt = -3.f + 3.f * sinf(ph);
        o->brow = BROW_FOCUS; o->mouth = MOUTH_THINK;
        o->arm_r_kind = ARM_CHIN; o->arm_r_p = fabsf(sinf(ph * 3.f));
        o->arm_l_kind = ARM_BELLY; o->extras = EX_THINK;
    } break;
    case CHAR_ST_REPLYING: {
        o->bob = sinf(ph * 2.f) * 5.f; o->tilt = 2.5f * sinf(ph);
        o->eyes = EYE_HAPPY; o->brow = BROW_RAISED; o->mouth = MOUTH_TALK;
        float flutter = 0.5f + 0.5f * sinf(ph * 4.f - (float)M_PI / 2.f);
        o->mouth_open = clampf(0.35f * flutter + 0.65f * lev, 0.15f, 1.f);
        float g = sinf(ph * 2.f);
        o->arm_l_kind = o->arm_r_kind = ARM_GESTURE; o->arm_l_p = -g; o->arm_r_p = g;
        o->extras = EX_TALK;
    } break;
    case CHAR_ST_ERROR: {
        o->tilt = 5.5f * sinf(ph * 2.f); o->bob = sinf(ph) * 2.f;
        o->look_x = 2.f * sinf(ph * 2.f); o->look_y = 3.f;
        o->brow = BROW_WORRIED; o->mouth = MOUTH_WAVY;
        o->arm_l_kind = o->arm_r_kind = ARM_FIDGET;
        o->arm_l_p = sinf(ph * 2.f); o->arm_r_p = -sinf(ph * 2.f);
        o->blush = 0.8f; o->extras = EX_SWEAT | EX_QUESTION;
    } break;
    case CHAR_ST_ENDED: {
        float br = sinf(ph);
        o->bob = -br * 4.f; o->squash = br * 0.03f;
        o->eyes = EYE_CLOSED; o->brow = BROW_SLEEPY; o->mouth = MOUTH_SMALL;
        o->tilt = 3.f * sinf(ph);
        o->arm_r_kind = ARM_WAVE; o->arm_r_p = sinf(ph * 2.f);
        o->arm_l_kind = ARM_REST; o->extras = EX_ZZZ | EX_WAVE;
    } break;
    default: break;
    }
}

static void lerp_pose(const pose_t * a, const pose_t * b, float t, pose_t * o)
{
    float e = ease(t);
    pose_zero(o);
#define L(k) o->k = a->k * (1.f - e) + b->k * e
    L(bob); L(tilt); L(lean); L(squash); L(blink); L(look_x); L(look_y);
    L(mouth_open); L(arm_l_p); L(arm_r_p); L(ear_l); L(ear_r);
    L(blush); L(shadow); L(cx_off); L(scale);
#undef L
    if(e < 0.35f) {
        o->eyes = a->eyes; o->brow = a->brow; o->mouth = a->mouth;
        o->arm_l_kind = a->arm_l_kind; o->arm_r_kind = a->arm_r_kind;
        o->extras = a->extras;
    } else if(e < 0.65f) {
        o->eyes = b->eyes; o->brow = b->brow; o->mouth = b->mouth;
        o->arm_l_kind = b->arm_l_kind; o->arm_r_kind = b->arm_r_kind;
        o->extras = 0;
        if(b->mouth == MOUTH_TALK || a->mouth == MOUTH_TALK) o->mouth = MOUTH_TALK;
    } else {
        o->eyes = b->eyes; o->brow = b->brow; o->mouth = b->mouth;
        o->arm_l_kind = b->arm_l_kind; o->arm_r_kind = b->arm_r_kind;
        o->extras = b->extras;
    }
}

static void apply_scale(void)
{
    if(!img_obj) return;
    /* Pixels are already display_size x display_size from the rasterizer. */
    lv_image_set_scale(img_obj, 256);
    lv_image_set_pivot(img_obj, 0, 0);
    if(root) lv_obj_set_size(root, display_size, display_size);
    lv_obj_set_size(img_obj, display_size, display_size);
    lv_obj_set_pos(img_obj, 0, 0);
}

void char_live_redraw(void)
{
    if(!img_obj || !frame_buf) return;
    char pose_path[640], out_path[640], cmd[1400], mkdir_cmd[700];
    snprintf(pose_path, sizeof(pose_path), "%s/pose.json", work_dir);
    snprintf(out_path, sizeof(out_path), "%s/frame.rgba", work_dir);
    snprintf(mkdir_cmd, sizeof(mkdir_cmd), "mkdir -p '%s'", work_dir);
    system(mkdir_cmd);
    FILE * fp = fopen(pose_path, "w");
    if(!fp) { perror("pose"); return; }
    fprintf(fp,
        "{\"time\":%.5f,\"bob\":%.5f,\"tilt\":%.5f,\"lean\":%.5f,\"squash\":%.5f,"
        "\"blink\":%.5f,\"look_x\":%.5f,\"look_y\":%.5f,\"mouth_open\":%.5f,"
        "\"arm_l_p\":%.5f,\"arm_r_p\":%.5f,\"ear_l\":%.5f,\"ear_r\":%.5f,"
        "\"blush\":%.5f,\"shadow\":%.5f,\"cx_off\":%.5f,\"scale\":%.5f,"
        "\"eyes\":%d,\"brow\":%d,\"mouth\":%d,\"arm_l_kind\":%d,\"arm_r_kind\":%d,\"extras\":%d,\"display_size\":%d}",
        time_s, pose.bob, pose.tilt, pose.lean, pose.squash,
        pose.blink, pose.look_x, pose.look_y, pose.mouth_open,
        pose.arm_l_p, pose.arm_r_p, pose.ear_l, pose.ear_r,
        pose.blush, pose.shadow, pose.cx_off, pose.scale,
        pose.eyes, pose.brow, pose.mouth, pose.arm_l_kind, pose.arm_r_kind, pose.extras, display_size);
    fclose(fp);
    snprintf(cmd, sizeof(cmd), "python3 '%s/render_live_frame.py' '%s' '%s'",
             scripts_dir, pose_path, out_path);
    int rc = system(cmd);
    if(rc != 0) { fprintf(stderr, "render failed %d\n", rc); return; }
    FILE * bf = fopen(out_path, "rb");
    if(!bf) { perror("frame"); return; }
    size_t expect = (size_t)display_size * (size_t)display_size * 4;
    size_t n = fread(frame_buf, 1, FRAME_BYTES, bf);
    fclose(bf);
    if(n < expect) { fprintf(stderr, "short frame %zu\n", n); return; }
        /* PIL RGBA -> LVGL ARGB8888 little-endian (B,G,R,A). */
    {
        uint8_t * px = frame_buf;
        size_t count = (size_t)display_size * (size_t)display_size;
        for(size_t i = 0; i < count; i++, px += 4) {
            uint8_t r = px[0], g = px[1], b = px[2], a = px[3];
            px[0] = b; px[1] = g; px[2] = r; px[3] = a;
        }
    }
    frame_dsc.header.w = display_size;
    frame_dsc.header.h = display_size;
    frame_dsc.header.stride = display_size * 4;
    frame_dsc.data_size = expect;
    frame_dsc.data = frame_buf;
    apply_scale();
    lv_image_set_src(img_obj, NULL);
    lv_image_set_src(img_obj, &frame_dsc);
    lv_obj_invalidate(img_obj);
}

lv_obj_t * char_live_create(lv_obj_t * parent, int disp_size)
{
    if(root) {
        if(parent) lv_obj_set_parent(root, parent);
        char_live_set_display_size(disp_size > 0 ? disp_size : display_size, 0);
        return root;
    }
    display_size = display_size_from = display_size_to = disp_size > 0 ? disp_size : 240;
    size_tween_t = 1.f;
    frame_buf = (uint8_t *)calloc(1, FRAME_BYTES);
    memset(&frame_dsc, 0, sizeof(frame_dsc));
    frame_dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
    frame_dsc.header.cf = LV_COLOR_FORMAT_ARGB8888;
    frame_dsc.header.w = CHAR_SRC;
    frame_dsc.header.h = CHAR_SRC;
    frame_dsc.header.stride = CHAR_SRC * 4;
    frame_dsc.data_size = FRAME_BYTES;
    frame_dsc.data = frame_buf;
    root = lv_obj_create(parent);
    lv_obj_remove_style_all(root);
    lv_obj_set_size(root, display_size, display_size);
    lv_obj_set_style_bg_opa(root, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(root, 0, 0);
    lv_obj_set_style_pad_all(root, 0, 0);
    lv_obj_add_flag(root, LV_OBJ_FLAG_OVERFLOW_VISIBLE);
    lv_obj_clear_flag(root, LV_OBJ_FLAG_SCROLLABLE);
    img_obj = lv_image_create(root);
    lv_obj_remove_style_all(img_obj);
    apply_scale();
    rng_state = (uint32_t)time(NULL) ^ 0xA5A5A5A5u;
    blink_in = 1.6f + frand() * 1.6f;
    pose_zero(&pose);
    state_motion(CHAR_ST_IDLE, 0.f, 0.f, &pose);
    char_live_redraw();
    return root;
}

lv_obj_t * char_live_obj(void) { return root; }

void char_live_reset(void)
{
    /* Page changes must NOT destroy the character. No-op. */
}

void char_live_set_state(char_live_state_t state, uint32_t tween_ms)
{
    if(!root) { cur_state = to_state = state; return; }
    from_pose = pose;
    to_state = state;
    cur_state = state;
    tween_dur = (tween_ms > 0 ? tween_ms : 1) / 1000.f;
    tween_t = (tween_ms == 0) ? 1.f : 0.f;
    if(tween_ms == 0) state_motion(state, time_s, level, &pose);
}

void char_live_set_level(int level_0_100) { level = clampf(level_0_100 / 100.f, 0.f, 1.f); }

void char_live_set_display_size(int disp_size, uint32_t tween_ms)
{
    if(disp_size <= 0) return;
    if(tween_ms == 0 || !root) {
        display_size = display_size_from = display_size_to = disp_size;
        size_tween_t = 1.f; apply_scale(); return;
    }
    display_size_from = display_size; display_size_to = disp_size;
    size_tween_dur = tween_ms / 1000.f; size_tween_t = 0.f;
}

void char_live_settle(void)
{
    if(!root) return;
    tween_t = 1.f; size_tween_t = 1.f; display_size = display_size_to;
    state_motion(to_state, time_s, level, &pose);
    apply_scale(); char_live_redraw();
}

void char_live_tick(uint32_t dt_ms)
{
    if(!root || dt_ms == 0) return;
    float dt = dt_ms / 1000.f;
    time_s += dt;
    if(blink_phase >= 0.f) {
        blink_phase += dt;
        if(blink_phase >= blink_dur) { blink_phase = -1.f; blink_in = 1.8f + frand() * 2.0f; }
    } else {
        blink_in -= dt;
        if(blink_in <= 0.f) { blink_phase = 0.f; blink_dur = 0.09f + frand() * 0.04f; }
    }
    float blink_v = (blink_phase >= 0.f) ? sinf(blink_phase / blink_dur * (float)M_PI) : 0.f;
    pose_t tgt; state_motion(to_state, time_s, level, &tgt);
    if(tween_t < 1.f) {
        tween_t = clampf(tween_t + dt / tween_dur, 0.f, 1.f);
        lerp_pose(&from_pose, &tgt, tween_t, &pose);
    } else pose = tgt;
    if(pose.eyes != EYE_CLOSED) pose.blink = fmaxf(pose.blink, blink_v); else pose.blink = 0.f;
    if(size_tween_t < 1.f) {
        size_tween_t = clampf(size_tween_t + dt / size_tween_dur, 0.f, 1.f);
        float e = ease(size_tween_t);
        display_size = (int)lroundf(display_size_from * (1.f - e) + display_size_to * e);
        apply_scale();
    }
    char_live_redraw();
}

char_live_state_t char_live_state(void) { return cur_state; }
float char_live_tween_progress(void) { return tween_t; }
int char_live_display_size(void) { return display_size; }
char_live_state_t char_live_state_from_voice(int voice_ui_state)
{
    switch(voice_ui_state) {
    case 0: return CHAR_ST_IDLE; case 1: return CHAR_ST_READY; case 2: return CHAR_ST_LISTENING;
    case 3: return CHAR_ST_USER_SPEAKING; case 4: return CHAR_ST_WORKING; case 5: return CHAR_ST_REPLYING;
    case 7: return CHAR_ST_ERROR; case 8: return CHAR_ST_ENDED; default: return CHAR_ST_IDLE;
    }
}

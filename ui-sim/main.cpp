#include <lvgl.h>
#include "voice_ui.h"
#include "char_live.h"
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include <chrono>
#include <cstdlib>
#include <sys/stat.h>
#include <errno.h>
#include <cmath>
#include <fstream>

static uint8_t *buf1;
static const int W = 800;
static const int H = 480;

static void flush_cb(lv_display_t * disp, const lv_area_t * area, uint8_t * px_map)
{
    LV_UNUSED(area); LV_UNUSED(px_map);
    lv_display_flush_ready(disp);
}

static uint32_t tick_get(void)
{
    using namespace std::chrono;
    static auto start = steady_clock::now();
    return (uint32_t)duration_cast<milliseconds>(steady_clock::now() - start).count();
}

static void ensure_dir(const char * path)
{
    if(mkdir(path, 0755) != 0 && errno != EEXIST)
        fprintf(stderr, "mkdir %s failed\n", path);
}

static void save_ppm(const char * path)
{
    for(int i = 0; i < 4; i++) lv_timer_handler();
    lv_refr_now(NULL);
    lv_draw_buf_t * snap = lv_snapshot_take(lv_screen_active(), LV_COLOR_FORMAT_RGB888);
    if(!snap) { fprintf(stderr, "snapshot failed %s\n", path); return; }
    int w = snap->header.w, h = snap->header.h;
    FILE * fp = fopen(path, "wb");
    fprintf(fp, "P6\n%d %d\n255\n", w, h);
    for(int y = 0; y < h; y++) {
        uint8_t * row = snap->data + y * snap->header.stride;
        for(int x = 0; x < w; x++) {
            uint8_t px[3] = { row[x*3+2], row[x*3+1], row[x*3+0] };
            fwrite(px, 1, 3, fp);
        }
    }
    fclose(fp);
    lv_draw_buf_destroy(snap);
}

struct PartMem {
    std::vector<uint8_t> blob;
    lv_image_dsc_t dsc{};
    int ox=0, oy=0; float px=0, py=0;
    std::string name;
};
static std::vector<PartMem> g_part_store;

static bool load_parts(const char * parts_dir)
{
    g_part_store.clear();
    std::ifstream in(std::string(parts_dir) + "/catalog.txt");
    if(!in) { fprintf(stderr, "no catalog\n"); return false; }
    std::string name;
    while(std::getline(in, name)) {
        if(name.empty()) continue;
        if(!name.empty() && name.back()=='\r') name.pop_back();
        char meta_path[512], bin_path[512];
        snprintf(meta_path, sizeof(meta_path), "%s/%s.meta", parts_dir, name.c_str());
        snprintf(bin_path, sizeof(bin_path), "%s/%s.rgb565a8", parts_dir, name.c_str());
        FILE * mf = fopen(meta_path, "r");
        if(!mf) continue;
        int w=0,h=0,ox=0,oy=0; float px=0, py=0;
        if(fscanf(mf, "%d %d %d %d %f %f", &w, &h, &ox, &oy, &px, &py) != 6) { fclose(mf); continue; }
        fclose(mf);
        size_t nbytes = (size_t)w * h * 3;
        FILE * bf = fopen(bin_path, "rb");
        if(!bf) continue;
        PartMem pm; pm.name = name; pm.ox=ox; pm.oy=oy; pm.px=px; pm.py=py;
        pm.blob.resize(nbytes);
        if(fread(pm.blob.data(), 1, nbytes, bf) != nbytes) { fclose(bf); continue; }
        fclose(bf);
        pm.dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
        pm.dsc.header.cf = LV_COLOR_FORMAT_RGB565A8;
        pm.dsc.header.w = w; pm.dsc.header.h = h; pm.dsc.header.stride = w * 2;
        pm.dsc.data_size = nbytes; pm.dsc.data = pm.blob.data();
        g_part_store.push_back(std::move(pm));
    }
    for(auto & pm : g_part_store)
        char_live_register_part(pm.name.c_str(), &pm.dsc, pm.ox, pm.oy, pm.px, pm.py);
    printf("loaded %zu parts (catalog only; display uses draw_from_pose)\n", g_part_store.size());
    return true;
}

int main(int argc, char ** argv)
{
    const char * outdir = argc > 1 ? argv[1] : "screenshots";
    const char * parts_dir = argc > 2 ? argv[2] : "char_assets/parts";
    const char * mode = argc > 3 ? argv[3] : "pages";

    ensure_dir(outdir);
    char_live_set_render_paths("scripts", "/tmp/char_live");

    lv_init();
    lv_tick_set_cb(tick_get);
    buf1 = (uint8_t *)malloc(W * H * 4);
    lv_display_t * disp = lv_display_create(W, H);
    lv_display_set_flush_cb(disp, flush_cb);
    lv_display_set_buffers(disp, buf1, NULL, W * H * 4, LV_DISPLAY_RENDER_MODE_FULL);

    const char * font_reg = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc";
    const char * font_bold = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc";
    lv_font_t * font36 = lv_freetype_font_create(font_bold, LV_FREETYPE_FONT_RENDER_MODE_BITMAP, 36, LV_FREETYPE_FONT_STYLE_NORMAL);
    lv_font_t * font32 = lv_freetype_font_create(font_bold, LV_FREETYPE_FONT_RENDER_MODE_BITMAP, 32, LV_FREETYPE_FONT_STYLE_NORMAL);
    lv_font_t * font28 = lv_freetype_font_create(font_reg, LV_FREETYPE_FONT_RENDER_MODE_BITMAP, 28, LV_FREETYPE_FONT_STYLE_NORMAL);
    lv_font_t * font24 = lv_freetype_font_create(font_reg, LV_FREETYPE_FONT_RENDER_MODE_BITMAP, 22, LV_FREETYPE_FONT_STYLE_NORMAL);
    if(!font36 || !font32 || !font28 || !font24) {
        fprintf(stderr, "freetype font create failed\n");
        font36 = (lv_font_t *)&lv_font_montserrat_32;
        font32 = (lv_font_t *)&lv_font_montserrat_32;
        font28 = (lv_font_t *)&lv_font_montserrat_24;
        font24 = (lv_font_t *)&lv_font_montserrat_24;
    }
    voice_ui_set_fonts(font32, font28, font24, font36);
    load_parts(parts_dir);
    voice_ui_create();

    struct Scene { voice_ui_state_t state; const char * name; int level; int frames; };

    if(strcmp(mode, "pages") == 0 || strcmp(mode, "all") == 0) {
        voice_ui_live_set_tween_ms(1); /* still pages: essentially instant */
        Scene scenes[] = {
            {VOICE_UI_IDLE, "01_idle", 0, 0},
            {VOICE_UI_CONNECTING, "02_ready", 0, 0},
            {VOICE_UI_LISTENING, "03_listening", 50, 55},
            {VOICE_UI_USER_SPEAKING, "04_user_speaking", 80, 75},
            {VOICE_UI_WORKING, "05_working", 40, 45},
            {VOICE_UI_SPEAKING, "06_replying", 40, 55},
            {VOICE_UI_HISTORY, "07_history", 0, 0},
            {VOICE_UI_ERROR, "08_error", 0, 0},
            {VOICE_UI_ENDED, "09_ended", 0, 0},
            {VOICE_UI_SETTINGS, "10_settings", 0, 0},
        };
        for(auto & sc : scenes) {
            voice_ui_set_state(sc.state);
            if(sc.level) voice_ui_set_level(sc.level);
            if(sc.frames) voice_ui_tick_spectrum(sc.frames);
            /* advance a bit then settle so still matches a mid-loop pose */
            for(int i = 0; i < 8; i++) voice_ui_live_tick(40);
            voice_ui_live_settle();
            std::string path = std::string(outdir) + "/" + sc.name + ".ppm";
            save_ppm(path.c_str());
            printf("saved %s\n", path.c_str());
        }
    }

    if(strcmp(mode, "scenario") == 0 || strcmp(mode, "all") == 0) {
        std::string sdir = std::string(outdir) + "/live_sim_frames";
        ensure_dir(sdir.c_str());
        voice_ui_live_set_tween_ms(420);
        struct Step { voice_ui_state_t st; const char * tag; int level; int hold_ms; };
        Step steps[] = {
            {VOICE_UI_IDLE, "idle", 0, 900},
            {VOICE_UI_CONNECTING, "ready", 0, 1100},
            {VOICE_UI_LISTENING, "listening", 55, 1100},
            {VOICE_UI_USER_SPEAKING, "user_speaking", 75, 1100},
            {VOICE_UI_WORKING, "working", 40, 1100},
            {VOICE_UI_SPEAKING, "replying", 65, 1200},
            {VOICE_UI_ERROR, "error", 0, 1000},
            {VOICE_UI_ENDED, "ended", 0, 1100},
            {VOICE_UI_IDLE, "idle2", 0, 800},
        };
        int frame = 0;
        const int dt = 50; /* 20 fps */
        for(auto & step : steps) {
            voice_ui_set_state(step.st);
            voice_ui_set_level(step.level);
            /* set_state already started a 420ms tween on the persistent character */
            for(int t = 0; t < step.hold_ms; t += dt) {
                if(step.level) {
                    int lv = step.level + (int)(18 * fabs(sin(frame * 0.35)));
                    voice_ui_set_level(lv);
                }
                voice_ui_live_tick(dt);
                char path[512];
                snprintf(path, sizeof(path), "%s/f_%04d.ppm", sdir.c_str(), frame++);
                save_ppm(path);
            }
            printf("scenario step %s total_frames=%d tween=%.2f\n", step.tag, frame, char_live_tween_progress());
        }
        printf("scenario total frames %d\n", frame);
    }

    if(strcmp(mode, "compare") == 0 || strcmp(mode, "all") == 0) {
        /* Sudden vs tween, captured from the simulator on real pages. */
        std::string cdir = std::string(outdir) + "/compare_frames";
        ensure_dir(cdir.c_str());
        struct Pair { voice_ui_state_t a, b; const char * tag; };
        Pair pairs[] = {
            {VOICE_UI_IDLE, VOICE_UI_CONNECTING, "idle_ready"},
            {VOICE_UI_LISTENING, VOICE_UI_USER_SPEAKING, "listen_speak"},
            {VOICE_UI_WORKING, VOICE_UI_SPEAKING, "work_reply"},
        };
        int frame = 0;
        const int dt = 50;
        for(auto & p : pairs) {
            /* old: hard cut */
            voice_ui_live_set_tween_ms(1);
            voice_ui_set_state(p.a); voice_ui_live_settle();
            for(int i = 0; i < 6; i++) {
                voice_ui_live_tick(dt);
                char path[512];
                snprintf(path, sizeof(path), "%s/old_%s_%02d.ppm", cdir.c_str(), p.tag, i);
                save_ppm(path);
            }
            voice_ui_set_state(p.b); voice_ui_live_settle();
            for(int i = 0; i < 12; i++) {
                voice_ui_live_tick(dt);
                char path[512];
                snprintf(path, sizeof(path), "%s/old_%s_%02d.ppm", cdir.c_str(), p.tag, 6 + i);
                save_ppm(path);
            }
            /* new: tween */
            voice_ui_live_set_tween_ms(420);
            voice_ui_set_state(p.a);
            for(int i = 0; i < 6; i++) voice_ui_live_tick(dt);
            voice_ui_live_settle();
            voice_ui_set_state(p.b); /* starts tween */
            for(int i = 0; i < 18; i++) {
                voice_ui_live_tick(dt);
                char path[512];
                snprintf(path, sizeof(path), "%s/new_%s_%02d.ppm", cdir.c_str(), p.tag, i);
                save_ppm(path);
                frame++;
            }
            printf("compare %s done\n", p.tag);
        }
    }

    printf("done mode=%s\n", mode);
    return 0;
}

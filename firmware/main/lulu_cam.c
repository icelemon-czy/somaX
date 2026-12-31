#include "lulu_cam.h"

#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <linux/videodev2.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_video_device.h"
#include "bsp/esp32_s31_korvo_1.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "driver/ledc.h"
#include "esp_rom_gpio.h"

static const char *TAG = "lulu_cam";

#define CAM_BUF_COUNT 2
#define CAM_PREVIEW_PIXELS (LULU_CAM_PREVIEW_W * LULU_CAM_PREVIEW_H)
#define CAM_PREVIEW_BYTES  (CAM_PREVIEW_PIXELS * sizeof(uint16_t))

static SemaphoreHandle_t s_lock;
static bool s_bsp_inited;
static volatile bool s_enabled;
static volatile bool s_running;
static volatile bool s_stop_req;
static bool s_error;
static TaskHandle_t s_task;

static uint16_t *s_preview_buf;
static uint32_t s_frame_seq;
static uint32_t s_sensor_w;
static uint32_t s_sensor_h;
static uint32_t s_nonzero_px;
static char s_status[64] = "已关闭";

/* Full-resolution RGB565 snapshot (latest frame), guarded by s_lock */
static uint16_t *s_full_buf;
static uint32_t s_full_w;
static uint32_t s_full_h;
static uint32_t s_full_seq;     /* increments for every converted full frame */
static volatile bool s_need_full; /* convert 640x480 only while a snapshot is pending */
static int64_t s_prev_fps_t0;
static uint32_t s_prev_fps_base;
static uint32_t s_run_frames;
static uint16_t *s_snap_scratch;   /* frames captured since current stream start */

static void ensure_lock(void)
{
    if (!s_lock) {
        s_lock = xSemaphoreCreateMutex();
    }
}

static void set_status(bool err, const char *msg)
{
    ensure_lock();
    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_error = err;
        snprintf(s_status, sizeof(s_status), "%s", msg ? msg : "");
        xSemaphoreGive(s_lock);
    }
}



static inline uint16_t cam_yuv_to_rgb565(int y, int u, int v)
{
    int c = y - 16, d = u - 128, e = v - 128;
    int rr = (298 * c + 409 * e + 128) >> 8;
    int gg = (298 * c - 100 * d - 208 * e + 128) >> 8;
    int bb = (298 * c + 516 * d + 128) >> 8;
    rr = rr < 0 ? 0 : (rr > 255 ? 255 : rr);
    gg = gg < 0 ? 0 : (gg > 255 ? 255 : gg);
    bb = bb < 0 ? 0 : (bb > 255 ? 255 : bb);
    return (uint16_t)(((rr & 0xF8) << 8) | ((gg & 0xFC) << 3) | (bb >> 3));
}

/* Convert a raw sensor frame to full-resolution RGB565 (little-endian) in dst. */
static void cam_convert_full(const uint8_t *raw, uint16_t *dst, uint32_t w, uint32_t h,
                             bool is_uyvy, bool is_yuyv, bool need_swap)
{
    if (is_uyvy || is_yuyv) {
        for (uint32_t y = 0; y < h; y++) {
            const uint8_t *row8 = raw + (size_t)y * w * 2;
            uint16_t *out = dst + (size_t)y * w;
            for (uint32_t x = 0; x < w; x++) {
                const uint8_t *mp = row8 + (x & ~1u) * 2;
                int u, yy, v;
                if (is_uyvy) {
                    u = mp[0]; yy = (x & 1u) ? mp[3] : mp[1]; v = mp[2];
                } else {
                    yy = (x & 1u) ? mp[2] : mp[0]; u = mp[1]; v = mp[3];
                }
                out[x] = cam_yuv_to_rgb565(yy, u, v);
            }
        }
        return;
    }
    const uint16_t *src = (const uint16_t *)raw;
    size_t n = (size_t)w * h;
    if (need_swap) {
        for (size_t i = 0; i < n; i++) {
            uint16_t px = src[i];
            dst[i] = (uint16_t)((px >> 8) | (px << 8));
        }
    } else {
        memcpy(dst, src, n * 2);
    }
}

/* ---------- diagnostics ---------- */
static void cam_i2c_scan(const char *when)
{
    i2c_master_bus_handle_t i2c = bsp_i2c_get_handle();
    if (!i2c) {
        ESP_LOGW(TAG, "I2C scan (%s): no bus handle", when);
        return;
    }
    char found[160] = {0};
    size_t p = 0;
    for (uint16_t addr = 0x08; addr < 0x78; addr++) {
        if (i2c_master_probe(i2c, addr, 50) == ESP_OK && p < sizeof(found) - 6) {
            p += (size_t)snprintf(found + p, sizeof(found) - p, " 0x%02x", addr);
        }
    }
    int sda = gpio_get_level(BSP_I2C_SDA);
    int scl = gpio_get_level(BSP_I2C_SCL);
    ESP_LOGW(TAG, "I2C scan (%s) port=%d SDA=GPIO%d SCL=GPIO%d idle levels SDA=%d SCL=%d: found%s",
             when, BSP_I2C_NUM, BSP_I2C_SDA, BSP_I2C_SCL, sda, scl, found[0] ? found : " (none)");
    const uint8_t cand[] = {0x3c, 0x30, 0x68, 0x21, 0x42};
    const char *names[] = {"OV3660/GC2145", "OV2640", "SC101IOT/SC030IOT", "GC0308", "x"};
    for (int i = 0; i < 4; i++) {
        esp_err_t e = i2c_master_probe(i2c, cand[i], 100);
        ESP_LOGW(TAG, "  probe 0x%02x (%s): %s", cand[i], names[i], esp_err_to_name(e));
    }
    (void)names;
}

static void cam_xclk_state(const char *when)
{
    uint32_t duty = ledc_get_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)CONFIG_BSP_CAMERA_XCLK_LEDC_CH);
    uint32_t freq = ledc_get_freq(LEDC_LOW_SPEED_MODE, LEDC_TIMER_1);
    ESP_LOGW(TAG, "XCLK (%s): GPIO%d ledc_timer1 freq=%lu Hz ch%d duty=%lu gpio_level=%d",
             when, BSP_CAMERA_GPIO_XCLK, (unsigned long)freq,
             CONFIG_BSP_CAMERA_XCLK_LEDC_CH, (unsigned long)duty, gpio_get_level(BSP_CAMERA_GPIO_XCLK));
}

static void cam_start_xclk_only(void)
{
    /* Same LEDC setup as the BSP, so the pre-start scan can be repeated with XCLK running. */
    ledc_timer_config_t t = {
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .duty_resolution = LEDC_TIMER_1_BIT,
        .timer_num = LEDC_TIMER_1,
        .freq_hz = BSP_CAMERA_XCLK_CLOCK_MHZ * 1000000,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    ledc_channel_config_t c = {
        .gpio_num = BSP_CAMERA_GPIO_XCLK,
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .channel = (ledc_channel_t)CONFIG_BSP_CAMERA_XCLK_LEDC_CH,
        .timer_sel = LEDC_TIMER_1,
        .duty = 1,
        .hpoint = 0,
    };
    esp_err_t e1 = ledc_timer_config(&t);
    esp_err_t e2 = ledc_channel_config(&c);
    ESP_LOGW(TAG, "manual XCLK start: timer=%s channel=%s", esp_err_to_name(e1), esp_err_to_name(e2));
    vTaskDelay(pdMS_TO_TICKS(50));
}

static void cam_capture_task(void *arg)
{
    (void)arg;
    int fd = -1;
    uint8_t *bufs[CAM_BUF_COUNT] = {0};
    uint32_t buf_lens[CAM_BUF_COUNT] = {0};
    int mapped_cnt = 0;
    bool streaming = false;
    int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;

    set_status(false, "正在启动相机…");

    if (!s_bsp_inited) {
        bsp_i2c_init();
        ESP_LOGW(TAG, "camera diag: SCCB shares BSP I2C port %d (SDA GPIO%d, SCL GPIO%d); XCLK GPIO%d; RST/PWDN not MCU controlled (schematic: RESET pulled up, PWDN pulled down)",
                 BSP_I2C_NUM, BSP_I2C_SDA, BSP_I2C_SCL, BSP_CAMERA_GPIO_XCLK);
        cam_xclk_state("before start");
        cam_i2c_scan("before XCLK");
        cam_start_xclk_only();
        cam_xclk_state("after manual XCLK");
        cam_i2c_scan("with XCLK running, before bsp_camera_start");
        esp_log_level_set("esp_video", ESP_LOG_DEBUG);
        esp_log_level_set("esp_video_init", ESP_LOG_DEBUG);
        esp_log_level_set("sccb", ESP_LOG_DEBUG);
        esp_log_level_set("ov3660", ESP_LOG_DEBUG);
        esp_log_level_set("ov2640", ESP_LOG_DEBUG);
        esp_log_level_set("sc101iot", ESP_LOG_DEBUG);
        esp_err_t ret = bsp_camera_start(NULL);
        ESP_LOGW(TAG, "bsp_camera_start -> %s", esp_err_to_name(ret));
        cam_xclk_state("after bsp_camera_start");
        cam_i2c_scan("after bsp_camera_start");
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "bsp_camera_start failed: %s", esp_err_to_name(ret));
            set_status(true, "未检测到摄像头");
            goto cleanup;
        }
        s_bsp_inited = true;
    }

    fd = open(ESP_VIDEO_DVP_DEVICE_NAME, O_RDONLY);
    if (fd < 0) {
        ESP_LOGE(TAG, "open(%s) failed: errno=%d", ESP_VIDEO_DVP_DEVICE_NAME, errno);
        i2c_master_bus_handle_t i2c = bsp_i2c_get_handle();
        if (i2c) {
            char found[128] = {0};
            size_t p = 0;
            for (uint16_t addr = 0x08; addr < 0x78; addr++) {
                if (i2c_master_probe(i2c, addr, 20) == ESP_OK) {
                    p += (size_t)snprintf(found + p, sizeof(found) - p, " 0x%02x", addr);
                }
            }
            ESP_LOGW(TAG, "I2C bus scan:%s", found[0] ? found : " (none)");
        }
        set_status(true, "未检测到摄像头");
        goto cleanup;
    }

    struct v4l2_format fmt;
    memset(&fmt, 0, sizeof(fmt));
    fmt.type = type;
    if (ioctl(fd, VIDIOC_G_FMT, &fmt) != 0) {
        ESP_LOGE(TAG, "VIDIOC_G_FMT failed: errno=%d", errno);
        set_status(true, "读取相机格式失败");
        goto cleanup;
    }

    uint32_t src_w = fmt.fmt.pix.width;
    uint32_t src_h = fmt.fmt.pix.height;
    uint32_t pixfmt = fmt.fmt.pix.pixelformat;
    bool need_swap = (pixfmt == V4L2_PIX_FMT_RGB565X);
    bool is_uyvy = (pixfmt == V4L2_PIX_FMT_UYVY);
    bool is_yuyv = (pixfmt == V4L2_PIX_FMT_YUYV);
    bool is_yuv = is_uyvy || is_yuyv;
    ESP_LOGI(TAG, "Camera fmt: %lux%lu fourcc=0x%08lx swap=%d",
             (unsigned long)src_w, (unsigned long)src_h,
             (unsigned long)pixfmt, (int)need_swap);

    if (src_w == 0 || src_h == 0 ||
        (pixfmt != V4L2_PIX_FMT_RGB565 && pixfmt != V4L2_PIX_FMT_RGB565X &&
         pixfmt != V4L2_PIX_FMT_UYVY && pixfmt != V4L2_PIX_FMT_YUYV)) {
        ESP_LOGE(TAG, "Unsupported camera format 0x%08lx (%lux%lu)",
                 (unsigned long)pixfmt, (unsigned long)src_w, (unsigned long)src_h);
        set_status(true, "相机格式不支持");
        goto cleanup;
    }

    s_sensor_w = src_w;
    s_sensor_h = src_h;
    s_run_frames = 0;
    if (!s_full_buf || s_full_w != src_w || s_full_h != src_h) {
        if (s_full_buf) heap_caps_free(s_full_buf);
        s_full_buf = heap_caps_malloc((size_t)src_w * src_h * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        s_full_w = s_full_buf ? src_w : 0;
        s_full_h = s_full_buf ? src_h : 0;
        if (!s_full_buf) ESP_LOGW(TAG, "snapshot buffer alloc failed; snapshots unavailable");
    }

    if (!s_preview_buf) {
        s_preview_buf = heap_caps_calloc(1, CAM_PREVIEW_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (!s_preview_buf) {
            ESP_LOGE(TAG, "PSRAM preview buffer alloc failed");
            set_status(true, "内存不足");
            goto cleanup;
        }
    }

    struct v4l2_requestbuffers req;
    memset(&req, 0, sizeof(req));
    req.count = CAM_BUF_COUNT;
    req.type = type;
    req.memory = V4L2_MEMORY_MMAP;
    if (ioctl(fd, VIDIOC_REQBUFS, &req) != 0) {
        ESP_LOGE(TAG, "VIDIOC_REQBUFS failed: errno=%d", errno);
        set_status(true, "相机缓冲申请失败");
        goto cleanup;
    }

    for (int i = 0; i < CAM_BUF_COUNT; i++) {
        struct v4l2_buffer qbuf;
        memset(&qbuf, 0, sizeof(qbuf));
        qbuf.type = type;
        qbuf.memory = V4L2_MEMORY_MMAP;
        qbuf.index = i;
        if (ioctl(fd, VIDIOC_QUERYBUF, &qbuf) != 0) {
            ESP_LOGE(TAG, "VIDIOC_QUERYBUF %d failed: errno=%d", i, errno);
            set_status(true, "相机缓冲查询失败");
            goto cleanup;
        }
        bufs[i] = (uint8_t *)mmap(NULL, qbuf.length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, qbuf.m.offset);
        if (!bufs[i] || bufs[i] == MAP_FAILED) {
            bufs[i] = NULL;
            ESP_LOGE(TAG, "mmap %d failed", i);
            set_status(true, "相机映射失败");
            goto cleanup;
        }
        buf_lens[i] = qbuf.length;
        mapped_cnt = i + 1;

        if (ioctl(fd, VIDIOC_QBUF, &qbuf) != 0) {
            ESP_LOGE(TAG, "VIDIOC_QBUF %d failed: errno=%d", i, errno);
            set_status(true, "相机入队失败");
            goto cleanup;
        }
    }

    if (ioctl(fd, VIDIOC_STREAMON, &type) != 0) {
        ESP_LOGE(TAG, "VIDIOC_STREAMON failed: errno=%d", errno);
        set_status(true, "相机流启动失败");
        goto cleanup;
    }
    streaming = true;
    s_running = true;
    set_status(false, "预览中");
    ESP_LOGI(TAG, "Camera streaming started (%lux%lu -> %dx%d)",
             (unsigned long)src_w, (unsigned long)src_h,
             LULU_CAM_PREVIEW_W, LULU_CAM_PREVIEW_H);

    uint16_t *scratch = heap_caps_malloc(CAM_PREVIEW_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!scratch) {
        set_status(true, "内存不足");
        goto cleanup;
    }

    while (!s_stop_req) {
        struct v4l2_buffer buf;
        memset(&buf, 0, sizeof(buf));
        buf.type = type;
        buf.memory = V4L2_MEMORY_MMAP;
        if (ioctl(fd, VIDIOC_DQBUF, &buf) != 0) {
            if (!s_stop_req) {
                ESP_LOGW(TAG, "VIDIOC_DQBUF failed: errno=%d", errno);
                vTaskDelay(pdMS_TO_TICKS(30));
            }
            continue;
        }

        if ((buf.flags & V4L2_BUF_FLAG_DONE) && buf.index < CAM_BUF_COUNT && bufs[buf.index]) {
            const uint16_t *src = (const uint16_t *)bufs[buf.index];
            uint32_t nz = 0;
            for (int dy = 0; dy < LULU_CAM_PREVIEW_H; dy++) {
                uint32_t sy = ((uint32_t)dy * src_h) / LULU_CAM_PREVIEW_H;
                uint16_t *dst_row = scratch + dy * LULU_CAM_PREVIEW_W;
                if (is_yuv) {
                    /* UYVY/YUYV: 2 bytes per pixel, macropixel [U Y0 V Y1] or [Y0 U Y1 V] */
                    const uint8_t *row8 = bufs[buf.index] + (size_t)sy * src_w * 2;
                    for (int dx = 0; dx < LULU_CAM_PREVIEW_W; dx++) {
                        uint32_t sx = ((uint32_t)dx * src_w) / LULU_CAM_PREVIEW_W;
                        const uint8_t *mp = row8 + (sx & ~1u) * 2;
                        int u, y, v;
                        if (is_uyvy) {
                            u = mp[0]; y = (sx & 1u) ? mp[3] : mp[1]; v = mp[2];
                        } else {
                            y = (sx & 1u) ? mp[2] : mp[0]; u = mp[1]; v = mp[3];
                        }
                        if (row8[sx * 2] != 0 || row8[sx * 2 + 1] != 0) nz++;
                        int c = y - 16, d = u - 128, e = v - 128;
                        int rr = (298 * c + 409 * e + 128) >> 8;
                        int gg = (298 * c - 100 * d - 208 * e + 128) >> 8;
                        int bb = (298 * c + 516 * d + 128) >> 8;
                        rr = rr < 0 ? 0 : (rr > 255 ? 255 : rr);
                        gg = gg < 0 ? 0 : (gg > 255 ? 255 : gg);
                        bb = bb < 0 ? 0 : (bb > 255 ? 255 : bb);
                        dst_row[dx] = (uint16_t)(((rr & 0xF8) << 8) | ((gg & 0xFC) << 3) | (bb >> 3));
                    }
                    continue;
                }
                const uint16_t *row = src + sy * src_w;
                for (int dx = 0; dx < LULU_CAM_PREVIEW_W; dx++) {
                    uint32_t sx = ((uint32_t)dx * src_w) / LULU_CAM_PREVIEW_W;
                    uint16_t px = row[sx];
                    if (need_swap) {
                        px = (uint16_t)((px >> 8) | (px << 8));
                    }
                    if (px != 0) nz++;
                    dst_row[dx] = px;
                }
            }

            if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(20)) == pdTRUE) {
                memcpy(s_preview_buf, scratch, CAM_PREVIEW_BYTES);
                s_frame_seq++;
                s_nonzero_px = nz;
                xSemaphoreGive(s_lock);
            }

            /* Full-res convert only while a snapshot is pending. Doing this every
             * preview frame (640x480 YUV->RGB565) fights the 24fps JPEG decoder on
             * CPU0 and makes the on-screen preview feel choppy. */
            if (s_full_buf && s_need_full) {
                if (!s_snap_scratch) {
                    s_snap_scratch = heap_caps_malloc((size_t)src_w * src_h * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
                }
                if (s_snap_scratch) {
                    cam_convert_full(bufs[buf.index], s_snap_scratch, src_w, src_h, is_uyvy, is_yuyv, need_swap);
                    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(50)) == pdTRUE) {
                        memcpy(s_full_buf, s_snap_scratch, (size_t)src_w * src_h * 2);
                        s_full_seq++;
                        s_run_frames++;
                        xSemaphoreGive(s_lock);
                    }
                }
            } else {
                s_run_frames++;
            }

            if (s_frame_seq == 1) {
                s_prev_fps_t0 = esp_timer_get_time();
                s_prev_fps_base = s_frame_seq;
            } else if ((s_frame_seq % 30) == 0) {
                int64_t now = esp_timer_get_time();
                double secs = (double)(now - s_prev_fps_t0) / 1000000.0;
                double fps = secs > 0.01 ? (double)(s_frame_seq - s_prev_fps_base) / secs : 0.0;
                ESP_LOGI(TAG, "cam preview fps=%.1f frame=#%lu (%lux%lu -> %dx%d) nonzero=%lu/%d need_full=%d",
                         fps,
                         (unsigned long)s_frame_seq,
                         (unsigned long)src_w, (unsigned long)src_h,
                         LULU_CAM_PREVIEW_W, LULU_CAM_PREVIEW_H,
                         (unsigned long)nz, CAM_PREVIEW_PIXELS,
                         (int)s_need_full);
                s_prev_fps_t0 = now;
                s_prev_fps_base = s_frame_seq;
            }
        }

        if (ioctl(fd, VIDIOC_QBUF, &buf) != 0) {
            ESP_LOGW(TAG, "VIDIOC_QBUF requeue failed: errno=%d", errno);
            break;
        }

        /* Preview target ~18 fps when idle; slow a touch while snapshot full-convert runs. */
        vTaskDelay(pdMS_TO_TICKS(s_need_full ? 70 : 55));
    }

    heap_caps_free(scratch);
    if (s_snap_scratch) {
        heap_caps_free(s_snap_scratch);
        s_snap_scratch = NULL;
    }

cleanup:
    s_running = false;
    if (streaming && fd >= 0) {
        ioctl(fd, VIDIOC_STREAMOFF, &type);
    }
    for (int i = 0; i < mapped_cnt; i++) {
        if (bufs[i]) {
            munmap(bufs[i], buf_lens[i]);
        }
    }
    if (fd >= 0) {
        close(fd);
    }
    if (!s_error) {
        set_status(false, "已关闭");
    }
    ESP_LOGI(TAG, "Camera capture task stopped (total frames=%lu)", (unsigned long)s_frame_seq);
    s_task = NULL;
    vTaskDelete(NULL);
}

esp_err_t lulu_cam_set_enabled(bool enabled)
{
    ensure_lock();
    if (enabled == s_enabled && (enabled ? (s_task != NULL) : (s_task == NULL))) {
        return ESP_OK;
    }

    if (enabled) {
        /* Wait briefly if a previous stop is still winding down */
        for (int i = 0; i < 30 && s_task != NULL; i++) {
            vTaskDelay(pdMS_TO_TICKS(20));
        }
        if (s_task != NULL) {
            return ESP_ERR_INVALID_STATE;
        }
        s_stop_req = false;
        s_enabled = true;
        s_error = false;
        BaseType_t ok = xTaskCreatePinnedToCore(cam_capture_task, "lulu_cam", 6144, NULL, 3, &s_task, 0);
        if (ok != pdPASS) {
            s_enabled = false;
            s_task = NULL;
            set_status(true, "相机任务创建失败");
            return ESP_ERR_NO_MEM;
        }
        return ESP_OK;
    } else {
        s_enabled = false;
        s_stop_req = true;
        return ESP_OK;
    }
}

bool lulu_cam_is_enabled(void)
{
    return s_enabled;
}

static volatile bool s_silent_capture; /* temporary snapshot while the user camera is off */

bool lulu_cam_is_silent_capture(void)
{
    return s_silent_capture;
}

void lulu_cam_claim_preview(void)
{
    /* User explicitly opened the camera: stop treating the running capture as silent. */
    s_silent_capture = false;
}

bool lulu_cam_copy_latest(uint16_t *dst, uint32_t *io_seq)
{
    if (!dst || !io_seq || !s_lock || !s_preview_buf) return false;
    bool copied = false;
    if (xSemaphoreTake(s_lock, pdMS_TO_TICKS(10)) == pdTRUE) {
        if (s_frame_seq != *io_seq && s_frame_seq > 0) {
            memcpy(dst, s_preview_buf, CAM_PREVIEW_BYTES);
            *io_seq = s_frame_seq;
            copied = true;
        }
        xSemaphoreGive(s_lock);
    }
    return copied;
}

void lulu_cam_get_stats(lulu_cam_stats_t *out)
{
    if (!out) return;
    memset(out, 0, sizeof(*out));
    out->enabled = s_enabled;
    out->running = s_running;
    out->sensor_w = s_sensor_w;
    out->sensor_h = s_sensor_h;
    if (s_lock && xSemaphoreTake(s_lock, pdMS_TO_TICKS(10)) == pdTRUE) {
        out->error = s_error;
        out->frames = s_frame_seq;
        out->nonzero_pixels = s_nonzero_px;
        snprintf(out->status, sizeof(out->status), "%s", s_status);
        xSemaphoreGive(s_lock);
    } else {
        snprintf(out->status, sizeof(out->status), "%s", s_enabled ? "启动中" : "已关闭");
    }
}

esp_err_t lulu_cam_snapshot(uint8_t **out_rgb565_be, uint16_t *out_w, uint16_t *out_h, bool keep_on)
{
    if (!out_rgb565_be || !out_w || !out_h) return ESP_ERR_INVALID_ARG;
    *out_rgb565_be = NULL;
    ensure_lock();
    const bool was_on = s_enabled && s_task != NULL;
    s_need_full = true; /* ask capture task to produce full-res frames for this shot */
    uint32_t base_full_seq = s_full_seq;
    const bool silent = !was_on && !keep_on;
    if (silent) {
        s_silent_capture = true; /* set before enabling so the UI never shows the preview */
    }
    if (!was_on) {
        esp_err_t e = lulu_cam_set_enabled(true);
        if (e != ESP_OK) {
            s_need_full = false;
            if (silent) s_silent_capture = false;
            return e;
        }
    }

    /* Wait for fresh full frames: already streaming -> >=1; just started -> >=3 (AE settles) */
    const uint32_t need = was_on ? 1 : 3;
    bool got = false;
    for (int i = 0; i < 250; i++) { /* up to ~5 s */
        lulu_cam_stats_t st;
        lulu_cam_get_stats(&st);
        if (st.error) break;
        if (s_running && s_full_buf) {
            if (s_full_seq >= base_full_seq + need) {
                got = true;
                break;
            }
        }
        if (!s_enabled) break; /* someone turned it off */
        vTaskDelay(pdMS_TO_TICKS(20));
    }

    esp_err_t ret = ESP_FAIL;
    if (got && xSemaphoreTake(s_lock, pdMS_TO_TICKS(500)) == pdTRUE) {
        size_t px = (size_t)s_full_w * s_full_h;
        uint8_t *out = heap_caps_malloc(px * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (out) {
            for (size_t i = 0; i < px; i++) {
                uint16_t v = s_full_buf[i];
                out[2 * i] = (uint8_t)(v >> 8);
                out[2 * i + 1] = (uint8_t)(v & 0xff);
            }
            *out_rgb565_be = out;
            *out_w = (uint16_t)s_full_w;
            *out_h = (uint16_t)s_full_h;
            ret = ESP_OK;
            ESP_LOGI(TAG, "snapshot captured %ux%u (%u bytes) was_on=%d", (unsigned)s_full_w,
                     (unsigned)s_full_h, (unsigned)(px * 2), (int)was_on);
        } else {
            ret = ESP_ERR_NO_MEM;
        }
        xSemaphoreGive(s_lock);
    } else if (!got) {
        lulu_cam_stats_t st;
        lulu_cam_get_stats(&st);
        ESP_LOGW(TAG, "snapshot failed: no frame (status=%s err=%d)", st.status, (int)st.error);
        ret = ESP_ERR_TIMEOUT;
    }

    if (!was_on && !keep_on) {
        if (s_silent_capture) {
            lulu_cam_set_enabled(false);
        } /* else: the user opened the camera meanwhile; leave it on */
    }
    if (silent) {
        s_silent_capture = false;
    }
    s_need_full = false;
    return ret;
}

#include "lulu_fonts.h"

#include <stdbool.h>
#include "esp_log.h"

static const char *TAG = "lulu_fonts";

static lv_font_t s_font_14;
static lv_font_t s_font_18;
static lv_font_t s_font_24;

const lv_font_t *lulu_font_14 = &lulu_font_serif_14;
const lv_font_t *lulu_font_18 = &lulu_font_serif_18;
const lv_font_t *lulu_font_24 = &lulu_font_serif_24;

/* Decode one UTF-8 code point; advances *p. Invalid bytes yield U+FFFD. */
static uint32_t utf8_next(const char **p)
{
    const unsigned char *s = (const unsigned char *)*p;
    uint32_t cp;
    int n;
    if (s[0] < 0x80) { cp = s[0]; n = 1; }
    else if ((s[0] & 0xE0) == 0xC0) { cp = s[0] & 0x1F; n = 2; }
    else if ((s[0] & 0xF0) == 0xE0) { cp = s[0] & 0x0F; n = 3; }
    else if ((s[0] & 0xF8) == 0xF0) { cp = s[0] & 0x07; n = 4; }
    else { *p += 1; return 0xFFFD; }
    for (int i = 1; i < n; i++) {
        if ((s[i] & 0xC0) != 0x80) { *p += 1; return 0xFFFD; }
        cp = (cp << 6) | (s[i] & 0x3F);
    }
    *p += n;
    return cp;
}

size_t lulu_fonts_count_covered(const lv_font_t *font, const char *utf8, size_t *total_out)
{
    size_t total = 0, ok = 0;
    const char *p = utf8;
    while (*p) {
        uint32_t cp = utf8_next(&p);
        total++;
        lv_font_glyph_dsc_t dsc;
        if (lv_font_get_glyph_dsc(font, &dsc, cp, 0) && !dsc.is_placeholder) ok++;
    }
    if (total_out) *total_out = total;
    return ok;
}

void lulu_fonts_init(void)
{
    /* Serif fonts carry both Latin (New York) and Chinese (Songti SC); Montserrat
     * is only a fallback for LVGL symbol glyphs. */
    s_font_14 = lulu_font_serif_14;
    s_font_18 = lulu_font_serif_18;
    s_font_24 = lulu_font_serif_24;
    s_font_14.fallback = &lv_font_montserrat_14;
    s_font_18.fallback = &lv_font_montserrat_18;
    s_font_24.fallback = &lv_font_montserrat_24;
    lulu_font_14 = &s_font_14;
    lulu_font_18 = &s_font_18;
    lulu_font_24 = &s_font_24;

    static const char *sample = "你好我在听，今天天气怎么样？";
    size_t total = 0;
    size_t plain = lulu_fonts_count_covered(&lv_font_montserrat_18, sample, &total);
    size_t c14 = lulu_fonts_count_covered(lulu_font_14, sample, NULL);
    size_t c18 = lulu_fonts_count_covered(lulu_font_18, sample, NULL);
    size_t c24 = lulu_fonts_count_covered(lulu_font_24, sample, NULL);
    ESP_LOGI(TAG, "CJK glyph check \"%s\": montserrat18 %u/%u, ui14 %u/%u, ui18 %u/%u, ui24 %u/%u",
             sample, (unsigned)plain, (unsigned)total, (unsigned)c14, (unsigned)total,
             (unsigned)c18, (unsigned)total, (unsigned)c24, (unsigned)total);
}

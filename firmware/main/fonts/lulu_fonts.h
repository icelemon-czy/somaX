/*
 * Soma UI fonts (GB2312 + ASCII + common punctuation), 4 bpp.
 * Latin/ASCII: Apple New York Regular (serif). Chinese: Songti SC Regular (宋体).
 * Four punctuation marks missing from Songti SC come from Noto Serif SC (SIL OFL 1.1,
 * see fonts/OFL-NotoSerifSC.txt). Generated with lv_font_conv 1.5.3; see fonts/README.md.
 */
#pragma once

#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif

LV_FONT_DECLARE(lulu_font_serif_14)
LV_FONT_DECLARE(lulu_font_serif_18)
LV_FONT_DECLARE(lulu_font_serif_24)

/* Copies of the serif fonts above whose .fallback points at Montserrat of the
 * same size, so LVGL symbols (LV_SYMBOL_*, FontAwesome glyphs in Montserrat)
 * still render if they are ever used. */
extern const lv_font_t *lulu_font_14;
extern const lv_font_t *lulu_font_18;
extern const lv_font_t *lulu_font_24;

/* Build the fallback chain. Call once before creating any label. */
void lulu_fonts_init(void);

/* Count code points in a UTF-8 string that resolve to a real glyph through
 * `font` (following fallbacks). Returns total code points in *total_out. */
size_t lulu_fonts_count_covered(const lv_font_t *font, const char *utf8, size_t *total_out);

#ifdef __cplusplus
}
#endif

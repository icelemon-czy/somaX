# Soma UI fonts

`lulu_font_serif_14.c`, `lulu_font_serif_18.c` and `lulu_font_serif_24.c` are LVGL 9
fonts that pair a Times / New York style serif for Latin with Songti (宋体) for Chinese:

- Latin, ASCII and Latin-1/pinyin letters (130 glyphs): **Apple New York Regular**,
  `/System/Library/Fonts/NewYork.ttf`, a variable font instantiated at `wght=400`
  and at the optical size matching each pixel size (`opsz` 14, 18, 24).
- Chinese, CJK punctuation and symbols (7,415 glyphs): **Songti SC Regular**,
  face 6 of `/System/Library/Fonts/Supplemental/Songti.ttc`, extracted to a `.ttf`
  with fontTools because `lv_font_conv` cannot read `.ttc` collections.
- The four marks Songti SC lacks (U+2011, U+2713 ✓, U+301C, U+30FB): **Noto Serif SC**
  Regular (SIL OFL 1.1, see `OFL-NotoSerifSC.txt`).

New York and Songti SC ship with macOS and are licensed under Apple's macOS font
terms; the source font files are not stored in this repository, only the generated
bitmap fonts.

Character set: ASCII 0x20-0x7E, all 7445 GB2312 characters/symbols (6763 Hanzi),
plus common punctuation not in GB2312 (— – … “ ” ‘ ’ · ✓ arrows, etc.),
7,549 glyphs total, 4 bpp, uncompressed. All three sizes, including 24 px, contain
the full set, so 24 px titles draw Chinese at a true 24 px.

`lulu_fonts.c` copies these serif fonts and sets their `fallback` to Montserrat
14/18/24 of the same size, so LVGL symbols (`LV_SYMBOL_*`) still render.

Regenerate (macOS):

```bash
npm i lv_font_conv@1.5.3
python3 -m venv venv && ./venv/bin/pip install fonttools
# extract Songti SC Regular (face index 6) from the collection
./venv/bin/python -c "from fontTools.ttLib import TTCollection; TTCollection('/System/Library/Fonts/Supplemental/Songti.ttc').fonts[6].save('SongtiSC-Regular.ttf')"
# static New York at wght=400 and opsz=<size>
./venv/bin/python -c "from fontTools.ttLib import TTFont; from fontTools.varLib import instancer; instancer.instantiateVariableFont(TTFont('/System/Library/Fonts/NewYork.ttf'), {'opsz':18,'wght':400,'GRAD':0}).save('NewYork-opsz18.ttf')"
# Noto Serif SC variable font from google/fonts ofl/notoserifsc, instanced at wght=400

lv_font_conv --font NewYork-opsz18.ttf -r <Latin ranges> \
  --font SongtiSC-Regular.ttf -r <Songti ranges> \
  --font NotoSerifSC-Regular.ttf -r 0x2011,0x2713,0x301c,0x30fb \
  --size 18 --bpp 4 --format lvgl --no-compress --lv-include lvgl.h \
  --lv-font-name lulu_font_serif_18 -o lulu_font_serif_18.c
```

Latin ranges: `0x20-0x7e,0xa4-0xa5,0xa7-0xa8,0xb0-0xb1,0xb7,0xd7,0xe0-0xe1,0xe8-0xea,0xec-0xed,0xf2-0xf3,0xf7,0xf9-0xfa,0xfc,0x101,0x113,0x11b,0x12b,0x14d,0x16b,0x1ce,0x1d0,0x1d2,0x1d4,0x1d6,0x1d8,0x1da,0x1dc`.
The Songti ranges are the previous GB2312 set minus the Latin ranges and the four
Noto Serif SC marks; the full list is recorded in the `Opts:` comment of each file.

The 18 px and 24 px fonts' bitmap indexes exceed 20 bits, so
`CONFIG_LV_FONT_FMT_TXT_LARGE=y` is required.

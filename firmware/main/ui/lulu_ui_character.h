/*
 * Compile-time UI character selection (see firmware/main/Kconfig.projbuild,
 * choice LULU_UI_CHARACTER). Exactly one character's art is compiled into the
 * firmware image; default is Christmas 3D Soma (lulu_christmas).
 */
#pragma once

#include "sdkconfig.h"

#if defined(CONFIG_LULU_UI_CHARACTER_SHIBA)
/* Shiba uses the same 200x200 JPEG clip player and clip/static slots as classic Soma. */
#define LULU_UI_CHAR_IS_LULU 1
#define LULU_UI_CHAR_IS_CHRISTMAS 0
#define LULU_UI_CHARACTER_NAME "shiba"
#elif defined(CONFIG_LULU_UI_CHARACTER_XIAOBAN)
#define LULU_UI_CHAR_IS_LULU 0
#define LULU_UI_CHAR_IS_CHRISTMAS 0
#define LULU_UI_CHARACTER_NAME "xiaoban"
#elif defined(CONFIG_LULU_UI_CHARACTER_LULU_CHRISTMAS)
#define LULU_UI_CHAR_IS_LULU 1
#define LULU_UI_CHAR_IS_CHRISTMAS 1
#define LULU_UI_CHARACTER_NAME "lulu_christmas"
#else
#define LULU_UI_CHAR_IS_LULU 1
#define LULU_UI_CHAR_IS_CHRISTMAS 0
#define LULU_UI_CHARACTER_NAME "lulu"
#endif

#if LULU_UI_CHAR_IS_LULU
#include "ui/characters/lulu/lulu_player.h"
#endif

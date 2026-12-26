# lulu（经典 3D Soma）

- `lulu_clip_*.c`、`lulu_clip_statics.c`：当前编译使用的 24 fps 连续动作片段和静态表情，由 `lulu_player.c` 播放
- 早期静态 PNG 方案的转换脚本 `gen_lulu_sprites.py` 和源图 `lulu3d-*.png` 已于 2026-12-25 清理：脚本生成的 `lulu_{idle,listening,thinking,speaking}.c` 早已不再使用，8 张 `lulu3d-*.png` 在 `ui-sim/lulu-prototype/sprites/` 里有逐字节相同的副本

选择方法：在 `firmware/` 下运行 `idf.py menuconfig`，进入 Soma → UI character，选择 `lulu`。当前默认角色是圣诞 Soma（`lulu_christmas`）。也可以用 `firmware/build.sh --ui classic`。

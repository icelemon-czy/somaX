# shiba（桌面柴犬）

Soma（经典 / 圣诞）之外的第二套 UI 角色：坐在米白陶土色编织桌垫上的桌面柴犬，戴深森林绿项圈。
所有状态都保持同一个坐姿、项圈和桌垫，状态切换时不会跳姿势。

- `shiba_clip_statics.c`：6 张静态表情，顺序与 `lulu_clips.h` 一致：
  0 待机、1 眨眼、2 聆听微笑、3 聆听点头、4 思考、5 沉思
- `shiba_clip_01_scratch_head.c`：待机 / 点击反应，抬爪挠耳朵
- `shiba_clip_02_yawn_stretch.c`：待机 / 点击反应，打哈欠
- `shiba_clip_03_look_around.c`：待机 / 点击反应，左右张望
- `shiba_clip_04_happy_speak.c`：说话时循环播放，嘴部开合
- `shiba_clip_05_comfort`：安慰短片（轻转头 + 微笑）
- `shiba_clip_06_pleased`：小得意短片（微笑点头）
- `shiba_clip_07_think`：思考短片（托腮/沉思）
- `shiba_mouth_overlays`：说话嘴部叠层（ROI 对准嘴）
- 全部为 200x200、24 fps 基线 JPEG，由 `../lulu/lulu_player.c` 播放，背景为 #FBF6EC
- 导出的符号名与经典 Soma 相同（`lulu_clip_*`），所以 `lulu_ui.c` 的动画逻辑不用改；界面沿用经典 Soma 的暖色主题，不带圣诞树

选择方法：在 `firmware/` 下运行 `./build.sh --ui shiba`，或 `idf.py menuconfig` → Soma → UI character → `shiba`，然后重新编译并烧录。
默认角色仍是圣诞 Soma（`lulu_christmas`）。选择是编译期决定的，一块固件里只包含一个角色。

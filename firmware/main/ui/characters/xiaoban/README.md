# xiaoban（小伴）

原来的薰衣草小熊「小伴」。它由 `firmware/main/lulu_ui.c` 在画布上程序化绘制，所以这个目录没有图片资源。

选择方法：在 `firmware/` 下运行 `idf.py menuconfig`，进入 Soma → UI character，选择 `xiaoban`，然后重新编译并烧录。默认角色是圣诞 Soma（`lulu_christmas`）。也可以用 `firmware/build.sh --ui xiaoban`。

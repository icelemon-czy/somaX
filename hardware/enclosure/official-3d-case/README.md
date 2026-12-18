# 乐鑫官方 3D 打印外壳（ESP32-S31-Korvo-1）

## 来源

- 仓库：`espressif/esp-dev-kits`，路径 `examples/esp32-s31-korvo/3d-printed-case/`
- 取自删除前的提交：`0684f2abac5d3cdf1f844eb507edbbec159ca58f`（该目录在提交 `f6d486d8be02f0dc98c6efc402c61d938ef36114`「docs: Remove S31 Korvo 3D case files」中被删除，提交时间 2026-11-12 14:36 北京时间）
- 链接：https://github.com/espressif/esp-dev-kits/tree/0684f2abac5d3cdf1f844eb507edbbec159ca58f/examples/esp32-s31-korvo/3d-printed-case
- 该目录在历史版本中只有这 8 个模型文件，没有 README。
- 下载日期：2026-12-16。整理进本仓库：2026-12-18。
- `official-case.png`：同一历史目录配套的官方装配预览图（1920×767）。

## 文件

| 文件 | 作用 | 外形尺寸（由 STL 计算，mm） | 实体体积（cm³） |
| --- | --- | --- | --- |
| `ESP32-S31-Korvo-1_Case_top_20260603.STL/.STEP` | 上盖（带屏幕窗口、按键位、摄像头窗口、RGB 导光位） | 110.9 × 97.8 × 17.8 | 16.26 |
| `ESP32-S31-Korvo-1_Case_btm_20260603.STL/.STEP` | 底壳 | 110.9 × 97.8 × 6.9 | 16.59 |
| `ESP32-S31-Korvo-1_Case_stand_20260603.STL/.STEP` | 桌面斜支架 | 53.5 × 96.7 × 10.0 | 23.84 |
| `ESP32-S31-Korvo-1_Case_light_guide_20260603.STL/.STEP` | RGB LED 导光件 | 5.6 × 13.5 × 16.6 | 0.54 |

四件实体体积合计约 57.2 cm³。

装配用的尼龙螺母和铜柱不在这些文件里。预览图右下角写着 “Assemble using included nylon nut and stand off”（用随附的尼龙螺母和铜柱装配）；这些紧固件的规格官方没有写明，**待看实物包装 / 实测**。

## 与 4.3 寸屏的兼容性

预览图里装进外壳的就是带 4.3 寸 LCD 子板的整机。上盖屏幕窗口约 106.0 × 68.0 mm；SUB3 子板上 4.3 寸触摸模组 WKS43246 的外形是 105.50 × 67.20 mm。详见 [docs/01-device/硬件与外壳.md](../../../docs/01-device/硬件与外壳.md) 第 7 节。

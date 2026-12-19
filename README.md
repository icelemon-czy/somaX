# somaX

ESP32-S31-Korvo-1 上的语音陪伴助手。远端仓库为 `origin`：`git@github.com:icelemon-czy/somaX.git`。

整机分为**设备端**（Korvo-1 整机：硬件 + 板上固件 `firmware/`）、**主机端**（独立的 somaX Mac 网关 `gateway/` + Mac 上独立的 Claude Project `/Users/zhiyongchen/Projects/somaxWorker`）和**云端**（百炼 Qwen 实时语音）。设备端与主机端通过**通信层**（局域网 WebSocket，网关用 mDNS `_somax._tcp` 广播）连接。somaX 是完全独立的项目，运行时不连接、不调用、也不修改其他项目。架构图和阅读顺序见 [docs/README.md](docs/README.md)。

## 目录

| 目录 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 系统总览：整机架构图、文档导航、建议阅读顺序、官方硬件资料、已定（D1～D6）/ 推荐默认（D7～D18）一览 |
| [docs/01-device/](docs/01-device/) | 设备端：[硬件与外壳](docs/01-device/硬件与外壳.md)、[板上固件与音频](docs/01-device/板上固件与音频.md)、[板上界面与角色](docs/01-device/板上界面与角色.md) |
| [docs/02-gateway/](docs/02-gateway/) | 主机端：[Mac 网关与云端对接](docs/02-gateway/Mac网关与云端对接.md)（独立 somaX 网关、百炼 Qwen、本地 `somaxWorker`） |
| [docs/03-protocol/](docs/03-protocol/) | 两端接口：[板与网关通信协议](docs/03-protocol/板与网关通信协议.md) |
| [docs/04-guides/](docs/04-guides/) | 开发指南：[Mac 连接 Korvo 说明](docs/04-guides/Mac连接Korvo说明.md)、[Mac 开发环境搭建](docs/04-guides/Mac开发环境搭建.md) |
| [docs/05-decisions/](docs/05-decisions/) | 待决与规划：[查漏补缺与待决清单](docs/05-decisions/查漏补缺与待决清单.md)、[仓库规划](docs/05-decisions/仓库规划.md) |
| [docs/archive/](docs/archive/) | 历史归档：2026-12-16 合并版设计文档（.md / .pdf），只作历史记录 |
| [hardware/](hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、预览图和来源说明 |
| `ui-sim/` | 桌面 LVGL 模拟器与实时角色「小伴」 |
| `protocol/` | 设备端与主机端 JSON Schema + 二进制音频帧规范（`magic=0x5853`） |
| `gateway/` | 主机端独立 somaX Mac 网关（TypeScript / Node 22，WS + mDNS + Qwen Realtime / Mock + `somaxWorker`） |
| `firmware/` | 设备端板上固件（ESP-IDF v6.1.1 + `espressif/esp32_s31_korvo_1` v1.1.0，4 页 LVGL 界面 + 双麦上行 + 24 kHz 下行播放） |
| `scripts/` | 快捷脚本（`scripts/start-gateway.sh` 一键启动 Mac 网关） |

## 真机验证实测规格（ESP32-S31-Korvo-1 V1.1）

- **主控与存储**：`ESP32-S31NRV16`（双核 320 MHz）、16 MB Flash、16 MB Octal PSRAM（200 MHz，启动后可用堆约 17.1 MB）。
- **显示与触摸**：4.3 寸 800×480 RGB LCD，LVGL 双缓冲走 PSRAM（`CONFIG_LV_USE_CLIB_MALLOC=y`、`task_affinity=1`）；触摸芯片实测为 `GT1158`；LCD 背光不支持硬件调光（`BSP_LCD_BACKLIGHT = GPIO_NUM_NC`）。
- **按键与灯效**：GPIO42（`ADC1_CH0`）4 个电阻分压按键（`SET` / `MODE` / `VOL-` / `VOL+`）；GPIO37 单颗 WS2812B RGB LED（RMT 驱动，单所有权）。
- **音频**：ES8389 编解码器，16 kHz 双麦转单声道 20 ms（640 B）实时上行；24 kHz 下行环形缓冲与播放任务已就绪，默认启动时 `PA_CTRL`（GPIO7）保持静音，待 4 Ω ≤3 W PH2.0-2P 喇叭到货后可在板上 **Settings → Speaker** 一键开启（NVS 持久化）。
- **串口与 BSP**：macOS USB-UART 设备为 `/dev/cu.usbserial-210`，使用 `espressif/esp32_s31_korvo_1` `v1.1.0`。

## 快速启动

### 1. 启动 Mac 网关

```bash
# Mock 模式（无需 API Key，首次局域网配对加 --auto-pair）
./scripts/start-gateway.sh --mock --auto-pair

# Live 模式（需在 ~/.config/somax/.env 中配置 DASHSCOPE_API_KEY）
./scripts/start-gateway.sh
```

### 2. 编译、烧录并监视 Korvo-1 固件

```bash
source "$HOME/.espressif/tools/activate_idf_v6.1.1.sh"
unset IDF_COMPONENT_LOCAL_STORAGE_URL
cd firmware
# 复制并填写本地 Wi-Fi 凭据（已被 .gitignore 忽略，不会入库）
cp main/wifi_local.h.example main/wifi_local.h
idf.py build
idf.py -p /dev/cu.usbserial-210 flash monitor
```

## 决策状态

- **已定（D1～D6，2026-12-19）**：D1 方案 B，独立 somaX Mac 网关持有 Qwen 连接；D2 完全独立的 `somaX/gateway/` + 新建 `somaxWorker`；D3 外壳暂不阻塞开发，先打官方 4 件套；D4 先 1 个 4 Ω ≤3 W、PH2.0-2P 喇叭（已下单、待到货）；D5 按推荐按键映射；D6 开发期先按家庭 Wi-Fi 配置，NVS 预留手机网页配网。
- **推荐默认（D7～D18）**：见 [docs/README.md 第 3 节](docs/README.md)和[查漏补缺与待决清单.md 第 6 节](docs/05-decisions/查漏补缺与待决清单.md)。

官方硬件资料集中列在 [硬件与外壳.md 第 9 节](docs/01-device/硬件与外壳.md)。

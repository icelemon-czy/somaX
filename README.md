# Soma

Soma 是放在桌面上的独立语音陪伴助手，运行在 ESP32-S31-Korvo-1 V1.1（4.3 寸 800×480 触摸屏）上。
项目与助手的名字统一写作 **Soma**。Soma 完全独立，运行时不连接、不调用、也不修改其他项目。

仓库目录是 `/Users/zhiyongchen/Projects/somaX`，远端 `origin` 是 `git@github.com:icelemon-czy/somaX.git`。
这两个名字，以及后台 worker 目录 `somaxWorker` 和配置目录 `~/.config/somax/`，都是保留下来的外部名称，暂不改名。

## 各部分怎么配合

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 板上固件 | `firmware/` | 双麦收音、播放、本地开口打断、按键、摄像头，以及 LVGL 陪伴界面（角色、字幕、任务页、勿扰按钮、连接状态提示）。编译时三选一：圣诞 Soma（默认）、经典 Soma、小伴 |
| 通信层 | `protocol/` | 板子与 Mac 网关之间的局域网 WebSocket：JSON 消息和 14 字节帧头的 PCM16 音频帧。网关用 mDNS `_lulu._tcp` 广播，板子自动发现 |
| Mac 网关 `lulu-gateway` | `gateway/` | 持有到百炼 Qwen 实时语音（`qwen-audio-3.0-realtime-plus`，音色 `longanqian`）的连接，转发音频，汇总状态、字幕和任务。网关里还有唤醒词检测（KWS）、摄像头视觉、**本地记忆中枢**和主动陪伴逻辑 |
| 本地记忆中枢 | `gateway/src/memory/`，数据在 `~/.config/somax/memory/` | 记忆的唯一来源，透明的本地 Markdown。语音层不带记忆工具，由网关在会话开始时注入记忆 |
| 技能系统 | `gateway/src/skills/`，配置在 `~/.config/somax/skills-policy.json` 和 `~/.config/somax/skills/` | 统一管理实时会话的工具：Soma 硬件热技能（含打开地图页）、Mac 电脑即时技能，以及只在说明里列出索引、经 `run_skill` 执行的思考冷技能。详见[技能系统](docs/02-gateway/技能系统.md) |
| 后台 worker `somaxWorker` | `/Users/zhiyongchen/Projects/somaxWorker`（仓库外） | 独立的 Claude Project。需要动手的任务由网关用无头 `claude -p … --output-format stream-json --resume` 交给它 |

简单说：板子负责听、说、显示；Mac 网关负责连接云端语音、记忆、唤醒词和任务调度；`somaxWorker` 负责后台干活。

## 文档入口

**先读 [docs/README.md](docs/README.md)**：那里有架构图、文档导航、当前开发状态和建议阅读顺序。

| 目录 | 内容 |
| --- | --- |
| [docs/01-device/](docs/01-device/) | 设备端：[硬件与外壳](docs/01-device/硬件与外壳.md)、[板上固件与音频](docs/01-device/板上固件与音频.md)、[板上界面与角色](docs/01-device/板上界面与角色.md) |
| [docs/02-gateway/](docs/02-gateway/) | 主机端：[Mac 网关与云端对接](docs/02-gateway/Mac网关与云端对接.md)、[本地记忆中枢](docs/02-gateway/本地记忆中枢.md)（记忆、沉默视觉陪伴、勿扰、在场提醒、记忆跟进）、[心跳机制与陪伴节奏](docs/02-gateway/心跳机制与陪伴节奏.md)、[技能系统](docs/02-gateway/技能系统.md)（硬件热技能、电脑即时技能、思考冷技能） |
| [docs/03-protocol/](docs/03-protocol/) | 两端接口：[板与网关通信协议](docs/03-protocol/板与网关通信协议.md)；机器可读定义在 [protocol/](protocol/README.md) |
| [docs/04-guides/](docs/04-guides/) | 开发指南：[Mac 连接 Korvo 说明](docs/04-guides/Mac连接Korvo说明.md)、[Mac 开发环境搭建](docs/04-guides/Mac开发环境搭建.md) |
| [docs/05-decisions/](docs/05-decisions/) | 决策与规划：[查漏补缺与待决清单](docs/05-decisions/查漏补缺与待决清单.md)、[仓库规划](docs/05-decisions/仓库规划.md) |
| [docs/archive/](docs/archive/) | 历史归档：2026-12-16 合并版设计文档（.md / .pdf），只作历史记录 |
| [hardware/](hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、预览图和来源说明 |
| [gateway/README.md](gateway/README.md) | 网关的启动、测试和摄像头说明 |
| `ui-sim/` | 早期桌面 LVGL 模拟器和 3D Soma 界面原型，现在的板上界面由它演进而来，不参与固件编译 |
| `scripts/` | `scripts/start-gateway.sh` 启动 Mac 网关 |

## 快速启动

### 1. 启动 Mac 网关

```bash
# Mock 模式（无需 API Key，首次局域网配对加 --auto-pair）
./scripts/start-gateway.sh --mock --auto-pair

# Live 模式（需在 ~/.config/somax/.env 中配置 DASHSCOPE_API_KEY）
./scripts/start-gateway.sh
```

网关目前需要手动启动，还没有 Soma 网关的开机自启。

### 2. 编译 Korvo-1 固件

```bash
bash -c 'set +u; source "$HOME/.espressif/tools/activate_idf_v6.1.1.sh" >/dev/null; unset IDF_COMPONENT_LOCAL_STORAGE_URL || true; cd firmware; idf.py build'
```

本地 Wi-Fi 凭据放在 `firmware/main/wifi_local.h`（参考 `firmware/main/wifi_local.h.example`），已被 `.gitignore` 忽略，不要提交。

选择角色可以用 `firmware/build.sh --ui christmas|classic|xiaoban`。这个脚本在 `set -u` 下会因为激活脚本读取未设置的 `ZSH_VERSION` 而失败，所以要在普通 shell 里运行，或者用上面的 `idf.py build` 配合 menuconfig（Soma → UI character）。

烧录走 USB-UART 口：`idf.py -p <串口> flash monitor`，串口名以 `ls /dev/cu.usbserial*` 为准。

### 3. 网关检查

```bash
cd gateway && npm run typecheck && npm test && npm run build
```

## 真机规格（ESP32-S31-Korvo-1 V1.1）

- **主控与存储**：`ESP32-S31NRV16`（双核 320 MHz）、16 MB Flash、16 MB Octal PSRAM。
- **显示与触摸**：4.3 寸 800×480 RGB LCD；触摸芯片实测为 `GT1158`；LCD 背光不支持硬件调光。
- **按键与灯效**：GPIO42 上 4 个电阻分压按键（`SET` / `MODE` / `VOL-` / `VOL+`）；GPIO37 单颗 WS2812B RGB LED。
- **音频**：ES8389 编解码器，上行 16 kHz、下行 24 kHz，均为 PCM16 单声道 20 ms 帧。
- **摄像头**：板上 DVP 摄像头，用于用户要求时看一眼，以及在场提醒时的短暂拍照。

## 决策状态

- **已定（D1～D6，2026-12-19）**：D1 方案 B，独立 Soma Mac 网关持有 Qwen 连接；D2 完全独立的 `gateway/` + `somaxWorker`；D3 外壳暂不阻塞开发；D4 先 1 个喇叭；D5 按推荐按键映射；D6 开发期先用家庭 Wi-Fi，手机网页配网留作后续。
- 之后的变化：唤醒词 Soma 已实现（早期 D8 推荐不用唤醒词）；摄像头已接入（早期 D12 推荐不用）。
- 其余推荐默认（D7～D18）见 [docs/README.md](docs/README.md) 和[查漏补缺与待决清单.md 第 6 节](docs/05-decisions/查漏补缺与待决清单.md)。

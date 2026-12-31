# Soma 文档总览

> 本页是 Soma 文档的入口：Soma 是什么、各部分怎么配合、每份文档在哪里、现在开发到哪一步。
> 2026-12-25 整理：按当前代码更新了架构、目录和状态，修正了失效链接和占位路径。早期设计记录仍保留在各分层文档和 [archive/](archive/) 中。
> 标记约定：**已定**＝用户已拍板（D1～D6）；**推荐默认**＝建议值，用户尚未逐项确认（D7～D18）；**待定**＝还要用户决定。

## 1. Soma 是什么

Soma 是放在桌面上的独立语音陪伴助手，运行在 ESP32-S31-Korvo-1 V1.1（4.3 寸 800×480 触摸屏）上。
日常对话由百炼 Qwen 实时语音负责；需要动手的任务交给 Mac 上的 `somaxWorker`；Soma 记住的事情由 Mac 网关里的本地记忆中枢统一管理。
项目与助手的名字统一写作 **Soma**。Soma 完全独立，运行时不连接、不调用、也不修改其他项目。

## 2. 各部分怎么配合

```mermaid
flowchart LR
  subgraph device ["设备端：ESP32-S31-Korvo-1 整机"]
    fw["板上固件 firmware/<br/>双麦 · 播放 · 本地开口打断 · 按键 · 摄像头<br/>LVGL 陪伴界面：角色 · 字幕 · 任务页 · 勿扰 · 连接状态"]
  end
  link{{"通信层 protocol/<br/>局域网 WebSocket · mDNS _lulu._tcp<br/>上行 16 kHz / 下行 24 kHz PCM16 · 20 ms 帧"}}
  subgraph host ["主机端：Mac"]
    gw["lulu-gateway（gateway/）<br/>Qwen 连接 · 音频转发 · 状态/字幕/任务<br/>唤醒词 KWS · 摄像头视觉 · 主动陪伴"]
    mem["本地记忆中枢 gateway/src/memory/<br/>~/.config/somax/memory/ Markdown"]
    worker["somaxWorker<br/>/Users/zhiyongchen/Projects/somaxWorker"]
    gw --- mem
    gw -->|"无头 claude -p … stream-json --resume"| worker
  end
  qwen["云端：百炼 Qwen 实时语音<br/>qwen-audio-3.0-realtime-plus · longanqian"]
  fw <--> link
  link <--> gw
  gw <-->|WSS| qwen
```

- **设备端**：Korvo-1 的硬件和板上固件 `firmware/`。板子负责收音、播放、显示和按键，不直接连云端（已定方案 B，D1）。
- **通信层**：板子与 Mac 网关之间的局域网 WebSocket，定义在 `protocol/`。
- **Mac 网关 `lulu-gateway`**：`gateway/`，TypeScript / Node。持有 Qwen 连接，转发音频，把状态、字幕和任务推到屏幕；还负责唤醒词检测、摄像头视觉、记忆中枢和主动陪伴。
- **本地记忆中枢**：网关内部的独立模块，是记忆的唯一来源。语音层只负责听说，不带记忆工具；网关在会话开始时把记忆注入 Qwen。详见[本地记忆中枢.md](02-gateway/本地记忆中枢.md)。
- **`somaxWorker`**：仓库外的独立 Claude Project，位于 `/Users/zhiyongchen/Projects/somaxWorker`，已创建。
- **云端**：百炼 Qwen 实时语音。

仓库目录 `somaX`、worker 目录 `somaxWorker`、配置目录 `~/.config/somax/` 和 GitHub 远端 `icelemon-czy/somaX` 是保留的外部名称；2026-12-26 用户确认这些名称保持不变。

## 3. 文档导航

```text
somaX/
├── README.md                        项目入口：简介、快速启动
├── docs/
│   ├── README.md                    文档总览（本页）
│   ├── 01-device/                   设备端
│   │   ├── 硬件与外壳.md
│   │   ├── 板上固件与音频.md
│   │   └── 板上界面与角色.md
│   ├── 02-gateway/                  主机端
│   │   ├── Mac网关与云端对接.md
│   │   ├── 本地记忆中枢.md
│   │   ├── 心跳机制与陪伴节奏.md
│   │   └── 技能系统.md
│   ├── 03-protocol/                 通信层
│   │   └── 板与网关通信协议.md
│   ├── 04-guides/                   开发指南
│   │   ├── Mac连接Korvo说明.md
│   │   └── Mac开发环境搭建.md
│   ├── 05-decisions/                决策与规划
│   │   ├── 查漏补缺与待决清单.md
│   │   └── 仓库规划.md
│   └── archive/                     历史归档
│       ├── somaX-设计文档.md
│       └── somaX-设计文档.pdf
├── firmware/                        板上固件（ESP-IDF v6.1.1）
├── gateway/                         Mac 网关 lulu-gateway，说明见 gateway/README.md
├── protocol/                        协议 schema 与示例，说明见 protocol/README.md
├── hardware/enclosure/official-3d-case/   乐鑫官方 4 件套 3D 打印外壳
├── ui-sim/                          早期桌面模拟器与 3D Soma 界面原型（不参与固件编译）
└── scripts/start-gateway.sh         启动 Mac 网关
```

| 想了解 | 看这里 |
| --- | --- |
| 硬件、引脚、外壳 | [01-device/硬件与外壳.md](01-device/硬件与外壳.md) |
| 板上固件、音频链路、Wi-Fi、摄像头 | [01-device/板上固件与音频.md](01-device/板上固件与音频.md) |
| 屏幕页面、角色、三种编译期角色、任务页、离线提示、勿扰按钮 | [01-device/板上界面与角色.md](01-device/板上界面与角色.md) |
| 网关分工、`somaxWorker`、会话、重连、安全 | [02-gateway/Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md) |
| 记忆、沉默视觉陪伴、勿扰、在场提醒、记忆跟进 | [02-gateway/本地记忆中枢.md](02-gateway/本地记忆中枢.md) |
| 心跳机制、内心状态、陪伴节奏、防打扰边界 | [02-gateway/心跳机制与陪伴节奏.md](02-gateway/心跳机制与陪伴节奏.md) |
| 技能系统：硬件热技能、电脑即时技能、思考冷技能、SKILL.md、策略与口头确认 | [02-gateway/技能系统.md](02-gateway/技能系统.md) |
| 板与网关的消息和音频帧 | [03-protocol/板与网关通信协议.md](03-protocol/板与网关通信协议.md)、[protocol/README.md](../protocol/README.md) |
| 接线、串口、装环境、烧录 | [04-guides/Mac连接Korvo说明.md](04-guides/Mac连接Korvo说明.md)、[04-guides/Mac开发环境搭建.md](04-guides/Mac开发环境搭建.md) |
| 决策 D1～D18 和遗留事项 | [05-decisions/查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md)、[05-decisions/仓库规划.md](05-decisions/仓库规划.md) |
| 2026-12-16 的早期合并设计 | [archive/somaX-设计文档.md](archive/somaX-设计文档.md)（只作历史记录） |

### 建议阅读顺序

1. 本页：了解各部分和当前状态。
2. [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md) 和 [本地记忆中枢.md](02-gateway/本地记忆中枢.md)：主机端怎么工作。
3. [板上固件与音频.md](01-device/板上固件与音频.md) 和 [板上界面与角色.md](01-device/板上界面与角色.md)：板子上的固件和屏幕。
4. [板与网关通信协议.md](03-protocol/板与网关通信协议.md)：两端怎么通信。
5. [04-guides/](04-guides/)：接板、装环境、编译烧录。
6. [硬件与外壳.md](01-device/硬件与外壳.md) 和 [查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md)：硬件细节和遗留事项。

## 4. 当前开发状态（2026-12-25）

已写进代码、通过网关测试和固件编译的功能：

- **语音对话**：板子经网关连接百炼 Qwen 实时语音；唤醒词 Soma 由网关侧 KWS 检测。
- **本地记忆中枢**：Markdown 记忆目录、会话注入、通话后异步提炼、夜间审校。
- **沉默视觉陪伴与屏幕勿扰**：按本地时段在屏幕气泡显示轻提示，不说话；勿扰开启后也不显示这些气泡。
- **在场感知的轻声提醒**：只在主动陪伴和在场检测都开启、并短暂拍照确认有人时才可能说话。
- **记忆跟进**：只在记忆里有真实待跟进事项时提起，不编造。
- **「任务」页**：列出最近的后台任务、状态、进度和结果文字。
- **分开的离线提示**：区分「Wi-Fi 已断开」「找不到网关」「Mac 休眠或网关不可达」。
- **心跳机制**：网关默认每 15 分钟做一次心跳，维护精力、心情等内心状态，大多数时候保持安静，偶尔在屏幕上冒一个贴合当下的小想法（只显示气泡和表情，不说话）。心跳开启时接管原来每小时一次的固定视觉气泡。只改网关，重启网关后生效，本次没有重启。详见[心跳机制与陪伴节奏.md](02-gateway/心跳机制与陪伴节奏.md)。

尚未完成或尚未确认：

- **记忆验收还没做**：真实记忆目录的 `daily/` 仍为空，网关 `/health` 的 `kwsWakeCount` 仍为 0。需要用户对 Soma 说一次唤醒词并聊几句，再确认 `daily/` 是否记录、下次会话是否记得。记忆跟进的真实验证也要等这一步。
- **新固件还没刷到设备**：任务页、离线提示、勿扰按钮和气泡要等刷入新固件并重启网关后才会出现在设备上。
- **主动语音陪伴默认关闭**，只有用户开启后才会说话。
- **尚未实现**：手机 SoftAP 网页配网、Soma 网关开机自启。运行时换肤已于 2026-12-31 决定不做。

## 5. 已定 / 推荐默认

| 编号 | 事项 | 结论 |
| --- | --- | --- |
| D1 | Qwen 连接位置 | 已定方案 B：独立 Soma Mac 网关持有 Qwen 连接 |
| D2 | 网关与 worker 形态 | 已定：完全独立的 `gateway/` + `somaxWorker` |
| D3 | 外壳 | 已定：暂不阻塞开发，先试官方 4 件套 |
| D4 | 扬声器 | 已定：先 1 个 4 Ω ≤3 W、PH2.0-2P 喇叭 |
| D5 | 按键映射 | 已定：按推荐映射 |
| D6 | 配网 | 已定：开发期先用家庭 Wi-Fi，预留手机网页配网 |
| D7～D18 | 其余推荐默认 | 见[查漏补缺与待决清单.md 第 6 节](05-decisions/查漏补缺与待决清单.md)。其中 D8（不用唤醒词）和 D12（不用摄像头）已被后来的实现取代：现在有唤醒词 Soma，摄像头也已接入 |

## 6. 官方硬件资料

- ESP32-S31-Korvo-1 V1.1 用户指南（中文）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 用户指南（英文）：https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 原理图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-schematics.pdf
- ESP32-S31-Korvo-1 尺寸图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-dimensions.pdf
- 更多资料见[硬件与外壳.md 第 9 节](01-device/硬件与外壳.md)。

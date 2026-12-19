# somaX 系统总览

> 2026-12-19：`docs/` 按「设备端 / 主机端 / 通信协议 / 开发指南 / 待决与规划」分层；整体架构定为「**独立 somaX Mac 网关（`somaX/gateway/`）+ 百炼 Qwen 实时语音 + Mac 上新建的独立 Claude Project `somaxWorker`**」。somaX 是完全独立的项目，运行时不连接、不调用、也不修改其他项目。
> 标记约定：**已定**＝用户已拍板（D1～D6）；**推荐默认**＝建议值，用户尚未逐项确认（D7～D18）；**待定**＝还要用户决定；**待实板核实**＝要接真机或查实物才能确认。决策编号见[查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md)第 6 节。
> 2026-12-16 的合并版设计文档保存在 [archive/](archive/)，只作历史记录；现行设计以本页和各分层文档为准。

## 0. 整机架构

somaX 由四块组成：

- **设备端**：Korvo-1 整机，硬件（主板、4.3 寸屏、喇叭、外壳）和跑在板上的固件 `firmware/` 是一体的。
- **通信层**：设备端与主机端之间的局域网 WebSocket（`protocol/`），网关用 mDNS `_somax._tcp` 广播，板子自动发现。
- **主机端**：Mac 上独立的 somaX 网关 `somaX/gateway/`，以及新建的独立 Claude Project `somaxWorker`（后台 worker）。
- **云端**：百炼 Qwen 实时语音。

```mermaid
flowchart LR
  subgraph device ["设备端：ESP32-S31-Korvo-1 整机"]
    direction TB
    hw["硬件：Korvo-1 主板 · 4.3 寸 800×480 触摸屏<br/>双麦 · 喇叭（PH2.0-2P）· 4 按键 · RGB 灯 · 外壳"]
    fw["板上固件 firmware/（ESP-IDF ≥ 6.1）<br/>BSP 驱动 · esp-sr AEC · 本地 VAD 开口即停播<br/>按键/RGB · LVGL 界面与实时角色「小伴」 · Wi-Fi / NVS"]
    hw --- fw
  end
  link{{"通信层：局域网 WebSocket（protocol/）<br/>mDNS _somax._tcp 发现 · 配对令牌<br/>上行 16 kHz / 下行 24 kHz PCM16 · 20 ms 帧<br/>状态 · 字幕 · 任务事件"}}
  subgraph host ["主机端：Mac"]
    direction TB
    gw["独立 somaX 网关 somaX/gateway/<br/>持有 Qwen 连接 · 音频转发 · 状态/字幕/任务汇总 · 任务调度<br/>Key 存 ~/.config/somax/.env"]
    worker["somaxWorker（后台 worker）<br/>/Users/zhiyongchen/Projects/somaxWorker<br/>CLAUDE.md · .claude/settings.json 白名单"]
    gw -->|"无头 CLI：claude -p … --output-format stream-json --resume"| worker
    worker -->|"stream-json 进度 / 结果"| gw
  end
  qwen["云端：百炼 Qwen 实时语音<br/>听写 · 闲聊 · 语音合成 · 判断何时派活"]
  fw <--> link
  link <--> gw
  gw <-->|WSS| qwen
```

**已定方案 B（D1）**：独立的 somaX Mac 网关持有到 Qwen 的连接，板子只做收音、播放和显示；用户开口时板上本地 VAD 立即停播。Qwen 判断需要动手时，网关把任务异步交给 `somaxWorker`，Claude 在后台干活期间 Qwen 前台照常和用户聊天。`somaxWorker` 计划放在 `/Users/zhiyongchen/Projects/somaxWorker`（尚未创建）。详见[Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)。

## 1. 文档结构与导航

```text
somaX/
├── README.md                        项目入口：目录、决策状态
├── docs/
│   ├── README.md                    系统总览（本页）
│   ├── 01-device/                   设备端：Korvo-1 整机 = 硬件 + 板上固件
│   │   ├── 硬件与外壳.md
│   │   ├── 板上固件与音频.md
│   │   └── 板上界面与角色.md
│   ├── 02-gateway/                  主机端：独立 somaX Mac 网关 + 百炼 Qwen + somaxWorker
│   │   └── Mac网关与云端对接.md
│   ├── 03-protocol/                 通信层：设备端 ↔ 主机端
│   │   └── 板与网关通信协议.md
│   ├── 04-guides/                   开发指南
│   │   ├── Mac连接Korvo说明.md
│   │   └── Mac开发环境搭建.md
│   ├── 05-decisions/                待决与规划
│   │   ├── 查漏补缺与待决清单.md
│   │   └── 仓库规划.md
│   └── archive/                     历史归档：2026-12-16 合并版设计文档
│       ├── somaX-设计文档.md
│       └── somaX-设计文档.pdf
├── hardware/enclosure/official-3d-case/   乐鑫官方 4 件套 3D 打印外壳
├── ui-sim/                          桌面 LVGL 模拟器与实时角色「小伴」
├── firmware/                        板上固件（尚未开始）
├── gateway/                         独立 somaX Mac 网关（尚未开始）
└── protocol/                        板与网关之间的协议（尚未开始）
```

| 层次 | 文件 | 内容 |
| --- | --- | --- |
| 总览 | [README.md](README.md) | 本页：整机架构图、文档导航、建议阅读顺序、官方硬件资料、已定 / 推荐默认一览 |
| 01 设备端 | [01-device/硬件与外壳.md](01-device/硬件与外壳.md) | 整机硬件架构、核心规格、外设与引脚分配表、供电与接口、待配 BOM、3D 打印外壳选型与 4.3 寸屏兼容性、声学与摆放、官方硬件资料链接 |
| 01 设备端 | [01-device/板上固件与音频.md](01-device/板上固件与音频.md) | 板上固件框架（ESP-IDF ≥ 6.1 / BSP）、ES8389 / AEC / VAD 音频链路、按键与静音（D5）、Wi-Fi 与配网（D6）、板上重连、摄像头 |
| 01 设备端 | [01-device/板上界面与角色.md](01-device/板上界面与角色.md) | 屏幕与布局、页面与状态、状态页与协议事件对应、陪伴文案、角色「小伴」外观与动作、实时参数与过渡、资源与上板路径、截图索引、已知限制 |
| 02 主机端 | [02-gateway/Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md) | 目标与范围、四方分工（Korvo-1 / somaX 网关 / 百炼 Qwen / `somaxWorker`）、方案 B 已定及原因、`somaxWorker` 目录规划与驱动方式、流式进度、前后台并发、超时与取消、权限边界、交互与会话、重连、配置与安全、里程碑、事项状态 |
| 03 通信协议 | [03-protocol/板与网关通信协议.md](03-protocol/板与网关通信协议.md) | 局域网 WebSocket、mDNS 发现与配对、音频格式与帧长、消息类型、二进制音频帧头、发给屏幕的状态事件（草稿） |
| 04 开发指南 | [04-guides/Mac连接Korvo说明.md](04-guides/Mac连接Korvo说明.md) | 硬件接线、串口识别与首次上板验证指南：包装、两个 USB-C 口、串口识别、下载模式、LCD 子板安装；第 2～3 章的 Arduino 流程仅作快速验证串口和 GPIO37 RGB LED 的可选入门路径 |
| 04 开发指南 | [04-guides/Mac开发环境搭建.md](04-guides/Mac开发环境搭建.md) | Mac 开发环境安装与烧录 / 监视速查：ESP-IDF ≥ 6.1 正式路线为主，附 Arduino 参考 |
| 05 待决与规划 | [05-decisions/查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md) | 需求、硬件、前端、后端与通信、文档一致性五个方面的缺口、风险和矛盾，以及决策 D1～D18 的状态（可逐项勾选） |
| 05 待决与规划 | [05-decisions/仓库规划.md](05-decisions/仓库规划.md) | 仓库 `icelemon-czy/somaX` 的命名、独立 worker `somaxWorker`、目录结构 |
| 归档 | [archive/somaX-设计文档.md](archive/somaX-设计文档.md) / [archive/somaX-设计文档.pdf](archive/somaX-设计文档.pdf) | 2026-12-16 的合并版快照，只作历史记录；现行内容以各分层文档为准 |
| 硬件文件 | [../hardware/enclosure/official-3d-case/](../hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、官方预览图和来源说明 |
| 界面实现 | `../ui-sim/` | 桌面 LVGL 模拟器与实时角色「小伴」，说明见 `ui-sim/实时角色说明.md`、`ui-sim/角色样例说明.md` |

### 建议阅读顺序

1. 本页：先看整机架构图，弄清设备端、通信层、主机端、云端四块和它们之间的连接。
2. [01-device/硬件与外壳.md](01-device/硬件与外壳.md)：整机由哪些硬件组成。
3. [02-gateway/Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)：四方分工、方案 B、独立网关与 `somaxWorker`。
4. [01-device/板上固件与音频.md](01-device/板上固件与音频.md) 和 [01-device/板上界面与角色.md](01-device/板上界面与角色.md)：板子上的固件、音频和屏幕。
5. [03-protocol/板与网关通信协议.md](03-protocol/板与网关通信协议.md)：两端怎么通信。
6. [04-guides/](04-guides/)：动手接板、装环境（先看 [Mac连接Korvo说明.md](04-guides/Mac连接Korvo说明.md) 接线和认串口，再按 [Mac开发环境搭建.md](04-guides/Mac开发环境搭建.md) 装 ESP-IDF）。
7. [05-decisions/查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md)：还没拍板或还要动手的事项。

两份 Mac 指南的分工（2026-12-19 已统一）：[Mac连接Korvo说明.md](04-guides/Mac连接Korvo说明.md) 负责硬件接线、串口识别与首次上板验证；[Mac开发环境搭建.md](04-guides/Mac开发环境搭建.md) 负责 Mac 开发环境安装与烧录 / 监视速查。somaX 正式开发路线为 **ESP-IDF ≥ 6.1**，Arduino 只作快速验证串口和 GPIO37 RGB LED 的可选入门路径。

### 官方硬件资料

- ESP32-S31-Korvo-1 V1.1 用户指南（中文）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 用户指南（英文）：https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 原理图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-schematics.pdf
- ESP32-S31-Korvo-1 尺寸图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-dimensions.pdf
- ESP32-S3-LCD-EV-Board 用户指南（LCD 子板 SUB3）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-lcd-ev-board/user_guide.html
- Korvo BSP 目录（`esp32_s31_korvo`）：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo
- 出厂示例 factory_demo：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo
- 官方 3D 打印外壳（删除前的版本）：https://github.com/espressif/esp-dev-kits/tree/0684f2abac5d3cdf1f844eb507edbbec159ca58f/examples/esp32-s31-korvo/3d-printed-case

## 仓库与文档状态（2026-12-19）

- 本地仓库已配置远端 `origin`：`git@github.com:icelemon-czy/somaX.git`。
- 两份 Mac 指南已在 `5dd7e8e` 提交（现位于 `docs/04-guides/`）。
- 原先下载的乐鑫上游参考快照已按确认删除，相关出处改为官方网址。
- 官方外壳文件已加入 `hardware/enclosure/official-3d-case/`。
- 2026-12-19 把 `docs/` 按设备端 / 主机端 / 通信协议 / 开发指南 / 待决与规划分层，已提交为 `01fc262`，尚未推送。
- 2026-12-19 按「独立 somaX 网关 + `somaxWorker`」更新整体设计，并对全套现行文档做了一轮一致性审校；这些修改都在工作区，尚未提交（本地 `main` 领先 `origin/main` 1 个提交）。
- `firmware/`、`gateway/`、`protocol/` 目前只有 `.gitkeep`；`somaxWorker` 目录尚未创建。

## 2. 当前结论

- **目标**：在桌面上的 ESP32-S31-Korvo-1 上做一个独立的语音陪伴助手：4.3 英寸 800×480 触摸屏显示实时角色「小伴」和状态；语音由阿里云百炼 Qwen 实时语音负责；需要动手的任务交给 Mac 上新建的独立 Claude Project `somaxWorker`。
- **系统**：**已定**方案 B（D1）——独立的 somaX Mac 网关持有到 Qwen 的连接，板子只做音频和显示终端。**已定**网关与 worker 形态（D2）：完全独立的 `somaX/gateway/`，后台任务交给 Mac 上新建的 `somaxWorker`，通过 `claude -p --output-format stream-json --resume` 无头调用。
- **前端**：屏幕中央是卡通陪伴角色「小伴」（淡紫小熊、短手），文案不用打电话的说法，改成陪伴 / 聊天口吻。当前认可的实现是仓库 `ui-sim/` 里的实时角色：姿势由参数驱动，切换状态时用约 420 ms 的 smoothstep 过渡，角色对象换页时保留，看起来是连续动作，不是突然切换。目前只在桌面 LVGL 模拟器里跑过，**尚未上板**。
- **开发路线**：板上固件用 **ESP-IDF ≥ 6.1**。
- **仓库**：单独的仓库 `icelemon-czy/somaX`，远端为 `origin` = `git@github.com:icelemon-czy/somaX.git`。`somaxWorker` 是仓库外的独立工作目录，计划放在 `/Users/zhiyongchen/Projects/somaxWorker`，尚未创建。

## 3. 已定 / 推荐默认

### 3.1 已定（D1～D6，2026-12-19 用户拍板）

| 编号 | 事项 | 结论 |
| --- | --- | --- |
| D1 | Qwen 连接位置 | 方案 B：独立 somaX Mac 网关持有 Qwen 连接，板子只做收音、播放和显示 |
| D2 | 网关与 worker 形态 | 完全独立的 `somaX/gateway/` + Mac 上新建独立 Claude Project `somaxWorker`（`/Users/zhiyongchen/Projects/somaxWorker`） |
| D3 | 外壳 | 暂不阻塞开发；先打官方 4 件套（能装 4.3 寸屏）试装 |
| D4 | 扬声器 | 先 1 个 4 Ω ≤3 W、PH2.0-2P 插头（已下单、待到货），AEC 实测后再决定是否加第二个 |
| D5 | 按键映射 | MODE/PLAY 短按＝待机开始 / 聊天中静音，长按＝结束；SET 短按＝切换页面，长按＝设置；VOL±＝音量 |
| D6 | 配网 | 开发期先按家庭 Wi-Fi 配置；代码与 NVS 预留扩展，后续支持手机网页配网 |

其他已认可的方向：

| 事项 | 说明 |
| --- | --- |
| 目标平台 | ESP32-S31-Korvo-1，4.3 英寸 800×480 触摸屏 |
| 不用打电话的说法 | 用户不喜欢打电话隐喻，更喜欢拟人、甚至卡通的表达 |
| 卡通角色 | 用户认可卡通角色「小伴」，要求更多细节、能动；之后缩短了手臂 |
| 实时连续动作 | 角色实时连续动作，而不是突然切换状态 |
| 当前前端实现 | `ui-sim/`（实时角色「小伴」），用户看过录像后回复「不错」 |
| 陪伴文案 | 开始聊天 / 结束聊天 / 这次的聊天 / 聊完啦 等，见[板上界面与角色.md](01-device/板上界面与角色.md)第 4 节 |

### 3.2 推荐默认（D7～D18，用户尚未逐项确认）

| 编号 | 事项 | 推荐默认 | 所在 |
| --- | --- | --- | --- |
| D7 | 发现 Mac 网关 | mDNS 优先（`_somax._tcp`），设置页可手动填 IP | [板与网关通信协议.md](03-protocol/板与网关通信协议.md)第 6.2 节 |
| D8 | 唤醒词 | 不用唤醒词，开始后常听，待机不开麦 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 7 节 |
| D9 | 点屏幕打断播报 | 不做，只靠开口插话 | [板上界面与角色.md](01-device/板上界面与角色.md)第 10 节 |
| D10 | 实时字幕 | 显示口语化字幕，字幕 28～32 px | [板上界面与角色.md](01-device/板上界面与角色.md)第 2.3 节 |
| D11 | 记录与原文 | 记录只保留本次、只在内存；不存 SD 卡；不显示 Claude 原始回复 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 9 节 |
| D12 | 摄像头 | 不用，固件不初始化 | [板上固件与音频.md](01-device/板上固件与音频.md)第 11 节 |
| D13 | 权限等待提示 | 先不做专门提示；白名单外操作被拒绝时，任务标记为「需在电脑处理」，小伴口头提示 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 7.5 节 |
| D14 | 角色上板绘制 | 先试部件合成（约 2.1 MB），效果与定稿不一致再移植矢量绘制 | [板上界面与角色.md](01-device/板上界面与角色.md)第 7 节 |
| D15 | 板上中文字体 | 预生成字库（常用字 + ASCII，2～3 个字号） | [板上界面与角色.md](01-device/板上界面与角色.md)第 2.4 节 |
| D16 | Mac 休眠 | 网关运行时阻止 Mac 休眠；Mac 不在线时板子显示离线并自动重连 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 8 节 |
| D17 | 局域网加密 | 先用明文 WebSocket + 配对令牌，家庭局域网内使用 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 9 节 |
| D18 | 从板上开始时接哪个 worker 会话 | `somaxWorker` 的持久化会话（网关保存 `session_id`，用 `--resume` 续接） | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 7 节 |

其他推荐默认：板级支持用 BSP `esp32_s31_korvo`；图形框架 LVGL + `esp_lvgl_adapter`；回声消除用板上 esp-sr AFE（`AFE_TYPE_FD`，输入格式 `MMR`）；局域网音频用 PCM16 原始数据；重启后不自动开始，回到待机页。

### 3.3 仍待用户确认的事项

- `somaxWorker` 的初始化时机、目录名、是否单独纳入版本管理，以及 `.claude/settings.json` 白名单内容。
- 结束聊天时，仍在进行的 worker 任务是继续跑完还是一并取消。
- 使用场景（放在哪里、离人多远、以配合工作为主还是日常陪伴），见清单第 1.1 节。

# somaX 系统总览

> 整理日期：2026-12-16；2026-12-19 按「设备端 / 主机端 / 通信协议」分层重构目录。
> 这套文档把目前已有的设计整理到一起：后端 / 系统部分以 `../方案草稿.md`（v0.1，2026-12-16）为准；前端部分以 `../character-live-sample/`（实时角色「小伴」，现仓库 `ui-sim/`）为准。
> 本文档只做整理，**不代表新增决定**。标「已定」的是用户已经认可的方向；标「草稿默认」的是方案草稿里的建议选项；标「待定」的是还要用户决定的事项。

## 0. 整机架构

somaX 由三块组成：**设备端**是 Korvo-1 整机，硬件和跑在板上的固件是一体的；**主机端**是 Mac 上的网关和 Claude Code 会话；**云端**是百炼 Qwen 实时语音。设备端和主机端之间通过局域网 WebSocket 通信。

```mermaid
flowchart LR
  subgraph device ["设备端：Korvo-1 整机"]
    direction TB
    hw["硬件：主板、4.3 寸触摸屏、喇叭、外壳"]
    fw["板上固件 firmware：BSP 驱动 · 音频/AEC · 按键/RGB · LVGL 界面与小伴"]
    hw --- fw
  end
  subgraph host ["主机端：Mac"]
    direction TB
    gw["Mac 网关 gateway：音频转发 · 会话管理"]
    cc["Claude Code 会话"]
    gw <--> cc
  end
  qwen["云端：百炼 Qwen 实时语音"]
  fw <-->|"局域网 WebSocket（protocol）：音频与控制事件"| gw
  gw <-->|WSS| qwen
```

方案 A/B（Qwen 连接放在板子还是 Mac 网关）仍待定，上图按草稿默认的方案 B 画出：Mac 网关持有到 Qwen 的连接，板子只做音频和显示。

## 1. 文档结构与导航

```text
docs/
├── README.md                        系统总览（本页）
├── 01-device/                       设备端：Korvo-1 整机 = 硬件 + 板上固件
│   ├── 硬件与外壳.md
│   ├── 板上固件与音频.md
│   └── 板上界面与角色.md
├── 02-gateway/                      主机端：Mac 网关 + Claude Code + Qwen
│   └── Mac网关与云端对接.md
├── 03-protocol/                     两端接口：设备端 ↔ 主机端
│   └── 板与网关通信协议.md
├── 04-guides/                       开发指南
│   ├── Mac连接Korvo说明.md
│   └── Mac开发环境搭建.md
├── 05-decisions/                    待决与规划
│   ├── 查漏补缺与待决清单.md
│   └── 仓库规划.md
└── archive/                         历史归档：2026-12-16 合并快照
    ├── somaX-设计文档.md
    └── somaX-设计文档.pdf
```

| 层次 | 文件 | 内容 |
| --- | --- | --- |
| 总览 | [README.md](README.md) | 本页：整机架构图、文档导航、建议阅读顺序、官方硬件资料、已定 / 草稿默认 / 待定一览 |
| 01 设备端 | [01-device/硬件与外壳.md](01-device/硬件与外壳.md) | 原 `硬件设计.md`：整机硬件架构、核心规格、外设与引脚分配表、供电与接口、待配 BOM、3D 打印外壳选型与 4.3 寸屏兼容性、声学与摆放、官方硬件资料链接 |
| 01 设备端 | [01-device/板上固件与音频.md](01-device/板上固件与音频.md) | 从原 `后端设计.md` 拆出：板上固件框架（ESP-IDF / BSP）、ES8389 / AEC / VAD 音频链路、按键与静音、板上重连、摄像头 |
| 01 设备端 | [01-device/板上界面与角色.md](01-device/板上界面与角色.md) | 原 `前端设计.md`：屏幕与布局、页面与状态、陪伴文案、角色「小伴」外观与动作、实时参数与过渡、资源与上板路径、截图索引、已知限制 |
| 02 主机端 | [02-gateway/Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md) | 从原 `后端设计.md` 拆出：目标与范围、四方分工、方案 A/B、网关 B1/B2、交互与会话、重连、安全、与 claudeVoice 保持不变的部分、里程碑、待定项 |
| 03 通信协议 | [03-protocol/板与网关通信协议.md](03-protocol/板与网关通信协议.md) | 原 `后端设计.md` 第 6 节：局域网 WebSocket、发现与配对、消息类型、二进制音频帧头、发给屏幕的状态事件（草稿） |
| 04 开发指南 | [04-guides/Mac连接Korvo说明.md](04-guides/Mac连接Korvo说明.md) | 硬件准备与接线、两个 USB-C 口、串口识别、下载模式、LCD 子板安装；第 2～5 章另有 Arduino / ESP-IDF 入门 |
| 04 开发指南 | [04-guides/Mac开发环境搭建.md](04-guides/Mac开发环境搭建.md) | Mac 上安装 ESP-IDF（推荐）与 Arduino、第一个示例、烧录与监视命令 |
| 05 待决与规划 | [05-decisions/查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md) | 需求、硬件、前端、后端与通信、文档一致性五个方面的缺口、风险和矛盾，以及带推荐默认值的待决事项 D1～D19（可逐项勾选） |
| 05 待决与规划 | [05-decisions/仓库规划.md](05-decisions/仓库规划.md) | 仓库 `icelemon-czy/somaX` 的命名、为什么单独建、目录结构 |
| 归档 | [archive/somaX-设计文档.md](archive/somaX-设计文档.md) / [archive/somaX-设计文档.pdf](archive/somaX-设计文档.pdf) | 2026-12-16 的合并版快照，只作历史记录；现行内容以各分层文档为准 |
| 硬件文件 | [../hardware/enclosure/official-3d-case/](../hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、官方预览图和来源说明 |

### 建议阅读顺序

1. 本页：先看整机架构图，弄清设备端、主机端、云端三块和它们之间的连接。
2. [01-device/硬件与外壳.md](01-device/硬件与外壳.md)：整机由哪些硬件组成。
3. [02-gateway/Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)：系统分工和方案 A/B、网关 B1/B2。
4. [01-device/板上固件与音频.md](01-device/板上固件与音频.md) 和 [01-device/板上界面与角色.md](01-device/板上界面与角色.md)：板子上的固件、音频和屏幕。
5. [03-protocol/板与网关通信协议.md](03-protocol/板与网关通信协议.md)：两端怎么通信。
6. [04-guides/](04-guides/)：动手接板、装环境。
7. [05-decisions/查漏补缺与待决清单.md](05-decisions/查漏补缺与待决清单.md)：还没拍板的事项。

两份 Mac 指南有重叠：连接说明以 Arduino 切入，环境搭建推荐 ESP-IDF。国内 Arduino 镜像地址已统一为 `git.espressif.com.cn`（连接说明原先引用的 jihulab 镜像索引里没有支持 ESP32-S31 的 4.0.0）。详见[查漏补缺清单第 5.1 节](05-decisions/查漏补缺与待决清单.md)。

### 官方硬件资料

- ESP32-S31-Korvo-1 V1.1 用户指南（中文）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 原理图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-schematics.pdf
- ESP32-S31-Korvo-1 尺寸图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-dimensions.pdf
- ESP32-S3-LCD-EV-Board 用户指南（LCD 子板 SUB3）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-lcd-ev-board/user_guide.html
- Korvo BSP 目录（`esp32_s31_korvo`）：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo
- 出厂示例 factory_demo：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo
- 官方 3D 打印外壳（删除前的版本）：https://github.com/espressif/esp-dev-kits/tree/0684f2abac5d3cdf1f844eb507edbbec159ca58f/examples/esp32-s31-korvo/3d-printed-case

## 仓库与文档状态（2026-12-19）

- 本地仓库已配置远端 `origin`：`git@github.com:icelemon-czy/somaX.git`；本地 `main` 与 `origin/main` 在同一提交 `5dd7e8e`。
- 两份 Mac 指南已在 `5dd7e8e` 提交（现位于 `docs/04-guides/`）。
- 原 `docs/refs/`（乐鑫上游参考快照）已按确认删除，相关出处改为官方网址。
- 官方外壳文件已加入 `hardware/enclosure/official-3d-case/`。
- 2026-12-19 把 `docs/` 按设备端 / 主机端 / 通信协议 / 开发指南 / 待决与规划分层；这次调整尚未提交。

## 2. 当前结论

- **目标**：把用户自己的 GitHub 项目 `icelemon-czy/claudeVoice`（给 Claude Code 会话打语音电话，语音服务是阿里云百炼 Qwen 实时语音）搬到桌面上的 ESP32-S31-Korvo-1，4.3 英寸 800×480 触摸屏作为状态面板。
- **后端 / 系统**：方案草稿默认采用**方案 B**——Mac 网关持有到 Qwen 的连接，板子只做音频和显示终端；网关形态 **B1**（扩展现有守护进程）还是 **B2**（独立网关进程）仍待定。方案 A/B 本身也还等用户确认。
- **前端**：屏幕中央是卡通陪伴角色「小伴」（淡紫小熊、短手），文案不用打电话的说法，改成陪伴 / 聊天口吻。当前认可的实现是 `../character-live-sample/`：姿势由参数驱动，切换状态时用约 420 ms 的 smoothstep 过渡，角色对象换页时保留，看起来是连续动作，不是突然切换。目前只在桌面 LVGL 模拟器里跑过，**尚未上板**。
- **仓库**：建议新建一个单独的仓库 `icelemon-czy/somaX`，不直接改 `icelemon-czy/claudeVoice`。用户已确认名字为 `somaX`。仓库**尚未创建**，也没有推送任何东西。（2026-12-16 记录；之后仓库已建立，远端为 `origin` = `git@github.com:icelemon-czy/somaX.git`，两份 Mac 指南已在 `5dd7e8e` 提交。）

## 3. 已定 / 草稿默认 / 待定

### 3.1 已定（用户已认可或明确要求）

| 事项 | 说明 | 依据 |
| --- | --- | --- |
| 目标平台 | ESP32-S31-Korvo-1，把 claudeVoice 搬到这块板上 | 用户要求；方案草稿第 1 节 |
| 不用打电话的说法 | 用户不喜欢打电话隐喻，更喜欢拟人、甚至卡通的表达 | 用户反馈 |
| 卡通角色 | 用户认可卡通角色，并要求更多细节、能动 | `character-ui-sample/角色样例说明.md` 第三轮 |
| 缩短手臂 | 用户说手有点长，于是把手臂缩短 | 同上，第四轮 |
| 实时连续动作 | 用户希望角色实时连续动作，而不是突然切换状态 | `character-live-sample/实时角色说明.md` |
| 当前前端实现 | `character-live-sample/`（实时角色「小伴」） | 用户看过录像后回复「不错」 |
| 陪伴文案 | 开始聊天 / 结束聊天 / 这次的聊天 / 聊完啦 等，见[板上界面与角色.md](01-device/板上界面与角色.md)第 4 节 | `character-live-sample/src/voice_ui.c` |

说明：「已认可的角色外观定稿」是 `character-ui-sample/`（短手、短爪），但它的动作是预渲染帧；`character-live-sample/` 是在这个外观之上做的实时版本。

### 3.2 草稿默认（方案草稿里的建议，用户还没确认）

| 事项 | 草稿默认 | 所在 |
| --- | --- | --- |
| Qwen 连接放在哪里 | 方案 B：Mac 网关持有，板子只收音频和状态 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 3 节 |
| 板级支持 | 用 esp-dev-kits 的 BSP `esp32_s31_korvo`；若改用 ESP-ADF 音频采集服务，则换成 esp_board_manager | [板上固件与音频.md](01-device/板上固件与音频.md)第 2 节 |
| 图形框架 | LVGL + `esp_lvgl_adapter` + 板级 BSP | [板上界面与角色.md](01-device/板上界面与角色.md)第 2 节 |
| 中文字体 | 开源中文字体按用字生成两三个字号 | [板上界面与角色.md](01-device/板上界面与角色.md)第 2 节 |
| 回声消除 | 板上 esp-sr AFE，近场全双工 `AFE_TYPE_FD`，输入格式 `MMR` | [板上固件与音频.md](01-device/板上固件与音频.md)第 5 节 |
| 局域网音频编码 | PCM16 原始数据 | [板上固件与音频.md](01-device/板上固件与音频.md)第 5 节 |
| 板与网关连接 | 局域网 WebSocket，一条连接同时传音频和控制 | [板与网关通信协议.md](03-protocol/板与网关通信协议.md)第 6 节 |
| 板上发起会话时接到哪个会话 | 网关当前绑定的会话 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 7 节 |
| 唤醒 | 和 claudeVoice 一样，开始后常听，不用唤醒词 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 7 节 |
| 重启后 | 不自动开始，回到待机页 | [Mac网关与云端对接.md](02-gateway/Mac网关与云端对接.md)第 8 节 |

### 3.3 待用户决定

沿用方案草稿第 10 节的 13 个问题，再加上仓库相关的两项：

1. Qwen 连接放在哪里：方案 B（草稿默认）还是方案 A？
2. 网关形态：B1（扩展 claudeVoice 守护进程，草稿倾向）还是 B2（独立网关进程）？是否接受改动 claudeVoice 仓库？
3. 从板上发起时接到哪个 Claude Code 会话？要不要在屏幕上选会话？
4. 屏幕要不要显示实时字幕？字号偏好？
5. 是否允许屏幕查看 Claude 的原始回复（可能含代码和路径）？
6. 记录页要不要保留上一次的内容？是否允许存到 SD 卡？
7. 四个物理按键是否按方案草稿 5.2 的建议映射？
8. 要不要唤醒词开始，还是保持「开始后常听」？
9. 点屏幕要不要能打断播报？
10. 局域网要不要加密（WSS）？
11. 要不要显示「Claude 在等你在电脑上确认权限」的提示？
12. 摄像头是否完全不用？
13. 扬声器用一个还是两个？放在板子哪一侧？
14. 新仓库名字已定为 `somaX`。是否新建单独仓库；网关部分要不要改原仓库 `icelemon-czy/claudeVoice`？
15. 前端上板时角色怎么绘制：把定稿绘制逻辑移植成 C，还是改走部件合成？（见[板上界面与角色.md](01-device/板上界面与角色.md)第 7 节）

## 4. 设计沿革（过程稿，不是现行设计）

| 阶段 | 目录 / 文件 | 说明 |
| --- | --- | --- |
| 早期线框 | `../wireframes.html`、`../img/wf_*.png` | 页面结构和信息架构的线框稿；页面结构后来仍沿用 |
| 方案草稿 | `../方案草稿.md`（及 .html / .pdf） | 后端 / 系统仍以它为准；第 6 节里的电话文案和 ui-music 视觉**已经不是**前端最终方向 |
| 音乐播放器风格 | `../ui-music/` | 按 LVGL Music Player demo 风格落地的视觉稿；用户明确说过没要音乐播放器 |
| 圆球 | `../orb-ui-study/` | 用 orb-ui 圆球做中心视觉的研究稿 |
| 卡通角色外观定稿 | `../character-ui-sample/` | 陪伴角色「小伴」，陪伴文案，短手；动作是预渲染帧 |
| 实时角色（现行） | `../character-live-sample/` | 在外观定稿之上改为参数驱动的实时连续动作 |

## 5. 未改动的已有内容

整理时只读取、没有修改：`方案草稿.md`、`方案草稿.pdf`、`方案草稿.html`、`ui-music/`、`orb-ui-study/`、`character-ui-sample/`、`character-live-sample/`。没有创建或推送任何 GitHub 仓库。

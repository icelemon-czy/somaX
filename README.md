# somaX

ESP32-S31-Korvo-1 上的语音陪伴助手。远端仓库为 `origin`：`git@github.com:icelemon-czy/somaX.git`。

整机分为**设备端**（Korvo-1 整机：硬件 + 板上固件）、**主机端**（Mac 网关 + Claude Code）和**云端**（百炼 Qwen 实时语音），设备端与主机端通过局域网 WebSocket 通信。架构图和阅读顺序见 [docs/README.md](docs/README.md)。

## 目录

| 目录 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 系统总览：整机架构图、文档导航、官方硬件资料 |
| [docs/01-device/](docs/01-device/) | 设备端：[硬件与外壳](docs/01-device/硬件与外壳.md)、[板上固件与音频](docs/01-device/板上固件与音频.md)、[板上界面与角色](docs/01-device/板上界面与角色.md) |
| [docs/02-gateway/](docs/02-gateway/) | 主机端：[Mac 网关与云端对接](docs/02-gateway/Mac网关与云端对接.md) |
| [docs/03-protocol/](docs/03-protocol/) | 两端接口：[板与网关通信协议](docs/03-protocol/板与网关通信协议.md) |
| [docs/04-guides/](docs/04-guides/) | 开发指南：[Mac 连接 Korvo 说明](docs/04-guides/Mac连接Korvo说明.md)、[Mac 开发环境搭建](docs/04-guides/Mac开发环境搭建.md) |
| [docs/05-decisions/](docs/05-decisions/) | 待决与规划：[查漏补缺与待决清单](docs/05-decisions/查漏补缺与待决清单.md)、[仓库规划](docs/05-decisions/仓库规划.md) |
| [docs/archive/](docs/archive/) | 历史归档：2026-12-16 合并版设计文档（.md / .pdf） |
| [hardware/](hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、预览图和来源说明 |
| `ui-sim/` | 桌面 LVGL 模拟器与实时角色「小伴」 |
| `firmware/` | 板上固件，尚未开始 |
| `gateway/` | Mac 网关，尚未开始 |
| `protocol/` | 板与网关之间的协议，尚未开始 |

官方硬件资料（用户指南、原理图、尺寸图、LCD 子板指南）集中列在 [硬件与外壳.md 第 9 节](docs/01-device/硬件与外壳.md)。

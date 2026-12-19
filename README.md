# somaX

ESP32-S31-Korvo-1 上的语音陪伴助手。远端仓库为 `origin`：`git@github.com:icelemon-czy/somaX.git`。

整机分为**设备端**（Korvo-1 整机：硬件 + 板上固件 `firmware/`）、**主机端**（独立的 somaX Mac 网关 `gateway/` + Mac 上新建的独立 Claude Project `somaxWorker`，作为后台 worker）和**云端**（百炼 Qwen 实时语音）。设备端与主机端通过**通信层**（局域网 WebSocket，网关用 mDNS `_somax._tcp` 广播）连接。somaX 是完全独立的项目，运行时不连接、不调用、也不修改其他项目。架构图和阅读顺序见 [docs/README.md](docs/README.md)。

## 目录

| 目录 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 系统总览：整机架构图、文档导航、建议阅读顺序、官方硬件资料、已定（D1～D6）/ 推荐默认（D7～D18）一览 |
| [docs/01-device/](docs/01-device/) | 设备端：[硬件与外壳](docs/01-device/硬件与外壳.md)、[板上固件与音频](docs/01-device/板上固件与音频.md)、[板上界面与角色](docs/01-device/板上界面与角色.md) |
| [docs/02-gateway/](docs/02-gateway/) | 主机端：[Mac 网关与云端对接](docs/02-gateway/Mac网关与云端对接.md)（独立 somaX 网关、百炼 Qwen、本地 `somaxWorker`） |
| [docs/03-protocol/](docs/03-protocol/) | 两端接口：[板与网关通信协议](docs/03-protocol/板与网关通信协议.md) |
| [docs/04-guides/](docs/04-guides/) | 开发指南：[Mac 连接 Korvo 说明](docs/04-guides/Mac连接Korvo说明.md)（硬件接线、串口识别与首次上板验证）、[Mac 开发环境搭建](docs/04-guides/Mac开发环境搭建.md)（Mac 环境安装与烧录 / 监视速查，ESP-IDF 正式路线为主） |
| [docs/05-decisions/](docs/05-decisions/) | 待决与规划：[查漏补缺与待决清单](docs/05-decisions/查漏补缺与待决清单.md)、[仓库规划](docs/05-decisions/仓库规划.md) |
| [docs/archive/](docs/archive/) | 历史归档：2026-12-16 合并版设计文档（.md / .pdf），只作历史记录 |
| [hardware/](hardware/enclosure/official-3d-case/) | 乐鑫官方 4 件套 3D 打印外壳 STL/STEP、预览图和来源说明 |
| `ui-sim/` | 桌面 LVGL 模拟器与实时角色「小伴」 |
| `firmware/` | 设备端板上固件（ESP-IDF ≥ 6.1），尚未开始 |
| `gateway/` | 主机端独立 somaX Mac 网关，尚未开始 |
| `protocol/` | 设备端与主机端之间的协议定义，尚未开始 |

Mac 上的后台 worker `somaxWorker` 计划放在本仓库之外的 `/Users/zhiyongchen/Projects/somaxWorker`（尚未创建），由 `gateway/` 以无头方式调用（`claude -p "<任务>" --output-format stream-json --verbose --resume <session_id> --permission-prompts none`），见[仓库规划.md](docs/05-decisions/仓库规划.md)第 2 节和 [Mac网关与云端对接.md](docs/02-gateway/Mac网关与云端对接.md)第 4 节。

## 决策状态

- **已定（D1～D6，2026-12-19）**：D1 方案 B，独立 somaX Mac 网关持有 Qwen 连接；D2 完全独立的 `somaX/gateway/` + 新建 `somaxWorker`；D3 外壳暂不阻塞开发，先打官方 4 件套；D4 先 1 个 4 Ω ≤3 W、PH2.0-2P 喇叭（已下单、待到货）；D5 按推荐按键映射；D6 开发期先按家庭 Wi-Fi 配置，NVS 预留手机网页配网。
- **推荐默认（D7～D18，尚未逐项确认）**：见 [docs/README.md 第 3 节](docs/README.md)和[查漏补缺与待决清单.md 第 6 节](docs/05-decisions/查漏补缺与待决清单.md)。

官方硬件资料（用户指南、原理图、尺寸图、LCD 子板指南、BSP、出厂示例、官方外壳）集中列在 [硬件与外壳.md 第 9 节](docs/01-device/硬件与外壳.md)。

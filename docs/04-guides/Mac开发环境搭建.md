# Mac 开发环境搭建：ESP-IDF 安装与烧录 / 监视速查

> **本文定位**：Mac 开发环境安装与烧录 / 监视速查，**以 ESP-IDF ≥ 6.1 正式路线为主**，附 Arduino 参考。
> **分工**：硬件接线、串口识别与首次上板验证见 [Mac连接Korvo说明.md](Mac连接Korvo说明.md)；接线、串口名、下载模式以那一份为准。somaX 正式开发路线为 **ESP-IDF ≥ 6.1**，Arduino 仅作快速验证串口和 GPIO37 RGB LED 的可选入门路径（示例见 [Mac连接Korvo说明.md](Mac连接Korvo说明.md) 第 2～3 章）。

适用硬件：ESP32-S31-Korvo-1 V1.1（板载 ESP32-S31-WROOM-3：16 MB Flash + 16 MB PSRAM），配套 4.3 英寸 LCD 子板 ESP32-S3-LCD-EV-Board-SUB3。  
适用电脑：MacBook Pro（Apple Silicon，arm64，macOS 26.6.2），用户目录 `/Users/zhiyongchen`。  
整理日期：2026-12-16。  
相关文档：USB 接线与串口识别见同目录 [Mac连接Korvo说明.md](./Mac连接Korvo说明.md)。

本文讲如何从零安装开发工具、选哪条开发路线、跑通第一个串口输出示例，以及烧录/监视命令。本文**不会**在你的 Mac 上替你安装任何软件；步骤供你自己执行。

官方用户指南对这块板的软件设置指向 **ESP-IDF Get Started**（见下文「推荐路线」）。Arduino 路线在芯片层面已有官方支持，但**没有**名为 Korvo-1 的专用板级包。

---

## 0. 先看结论

1. **两条路线都能编译到 ESP32-S31**，但面向这块板的多媒体外设（双麦、喇叭、摄像头、LCD），官方材料和 BSP/出厂示例都落在 **ESP-IDF** 上；长期做语音 + 屏幕，优先 ESP-IDF（C，也可写 C++）。
2. **ESP-IDF**：官方推荐用 **ESP-IDF Installation Manager（EIM）** 安装（适用于 IDF v6.0 及更新）。芯片目标名是 `esp32s31`。**ESP-IDF v6.1** 起加入 ESP32-S31（发布说明写的是 preview support）；当前稳定文档对应 **v6.1.1**。
3. **Arduino**：官方 Arduino-ESP32 **4.0.0**（基于 ESP-IDF v6.1.1）起支持 ESP32-S31；板子菜单名是 **ESP32S31 Dev Module**，**没有** Korvo-1 专用项。稳定包地址见第 5 节。
4. **板载有摄像头**：用户指南写明 onboard DVP camera，包装含已安装的摄像头模组。不是「没有摄像头」。
5. **板载 RGB LED 在 GPIO37**，是**可寻址 RGB LED**（用户指南；BSP/出厂示例按 WS2812 驱动），不是普通「拉高/拉低」的 GPIO 灯。本文最小示例用**串口输出**；Arduino 驱动 GPIO37 RGB LED 的例子（Arduino 核心的 `rgbLedWrite(37, r, g, b)`，不用 `LED_BUILTIN` / `RGB_BUILTIN`）见 [Mac连接Korvo说明.md](Mac连接Korvo说明.md) 3.3 节，该例子尚未在板上验证。
6. 接线、找串口、`screen` 监视：见 [Mac连接Korvo说明.md](./Mac连接Korvo说明.md) 第 1、4 章。串口名要等板子插上后用插拔对比确认；下文用 `PORT` 占位。

---

## 1. 这台 Mac 的前置检查清单（2026-12-16 只读结果）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 架构 | Apple Silicon arm64 | 与 EIM / Homebrew bottle 匹配 |
| 系统 | macOS 26.6.2 | — |
| Homebrew | 已有，`/opt/homebrew/bin/brew`（7.0.19） | ESP-IDF 前置依赖、EIM、arduino-cli 都可用 brew |
| Git | Apple Git 2.50.1 | 可用 |
| 系统 Python | 3.9.6 | **低于** ESP-IDF 要求（稳定版文档写 ≥3.10；master/latest 文档写 ≥3.11）。安装步骤里用 brew 安装 python，不要指望系统自带的 3.9.6 |
| ESP-IDF / EIM | **未安装** | 无 `idf.py`，此前也未见 `~/.espressif`、`~/esp`、EIM |
| esptool | **未安装**（独立命令） | 装好 ESP-IDF 后由 IDF 环境提供；Arduino 核心也会自带烧录工具 |
| arduino-cli | **未安装** | 可选；也可用 Arduino IDE |
| 板子串口 | 检查时未连接 | 当时只有 `cu.Bluetooth-Incoming-Port`、`cu.debug-console` |

硬件接线提醒（细节与出处见连接说明）：

- 烧录/串口用主板 **UART** USB-C；**Power** 口仅供电、无数据。
- 线必须能传数据。
- macOS 一般已有 USB 串口驱动；插上后用 `ls /dev/cu.*` 对比。

---

## 2. 两条开发路线对比

| | **ESP-IDF** | **Arduino（Arduino-ESP32）** |
| --- | --- | --- |
| 语言 | 以 **C** 为主，也可用 C++ | 工程/.ino 是 **C++** |
| 维护方 | Espressif 官方主推框架 | Espressif 维护的 Arduino 核心 |
| 上手 | 需装 EIM/工具链，命令行或 VS Code / Espressif-IDE | 对用过 Arduino 的人更熟；IDE 或 arduino-cli |
| 功能覆盖 | 全：Wi-Fi/BT、音频、显示、摄像头、USB OTG、ESP-SR 等 | 核心 API + 大量 Arduino 库；新 SoC 外设深度不如 IDF 完整 |
| 与本板关系 | 用户指南「Software Setup」直接指向 ESP-IDF Get Started；有 factory_demo、板级 BSP | 支持芯片 **ESP32-S31**；boards.txt **无** Korvo-1 板名，选 **ESP32S31 Dev Module** |
| 双麦 / 喇叭 / 摄像头 / LCD | 出厂示例与 BSP 覆盖显示触摸、DVP 摄像头、编解码录音放音、WS2812、按键、SD 等 | 无官方 Korvo BSP；外设要自己按原理图/引脚表做驱动，成本高 |
| 适合 | 语音助手、HMI、量产向固件 | 快速验证串口/Wi-Fi/简单逻辑；学习曲线平缓 |

**一句话**：玩透这块板 → **ESP-IDF**；只想先熟悉烧录和串口、或写个小试验 → **Arduino** 可以，但不要指望有「一键选 Korvo-1」的板级支持。

---

## 3. 推荐语言与路线（结合本板外设）

本板外设（用户指南）：

- 双麦克风阵列 + ES8389 编解码 + NS4150B 功放 / 扬声器接口
- **板载 DVP 摄像头**（包装含已安装模组）
- 4.3 英寸 800×480 LCD 子板（SUB3，RGB 接口）
- 四颗功能键、GPIO37 可寻址 RGB LED、microSD 等

官方软件入口是 ESP-IDF；factory_demo 用 IDF 验证 RGB 屏+触摸、摄像头预览、音频、WS2812、按键、SD。因此：

- **推荐主路线：ESP-IDF，代码以 C 为主**（组件与示例大多是 C；需要时也可在工程里用 C++）。
- Arduino 路线的价值是：**你以前用过 Arduino**，用 Serial 示例最快确认「Mac ↔ UART ↔ 芯片」整条链路。做双麦唤醒、LCD UI、摄像头预览时，再回到 ESP-IDF + 官方示例/BSP 更省事。

---

## 4. 安装 ESP-IDF（从零，官方当前推荐：EIM）

出处：ESP-IDF《Installation of ESP-IDF and Tools on macOS》（稳定版文档对应 v6.1.1；并注明 EIM 是 IDF **v6.0 及更新**的默认推荐方式；v6.0 之前的旧版 legacy 安装方式仍有文档，但本文按推荐路径写）。

### 4.1 版本与目标芯片

| 项 | 内容 | 出处 |
| --- | --- | --- |
| 目标名 | `esp32s31`（命令：`idf.py set-target esp32s31`） | ESP-IDF《Start a Project on Linux and macOS》 |
| 首次支持 | Espressif 工程师说明：正式支持放进 **release/v6.1**；此前请用 master | GitHub issue IDFGH-17726 |
| v6.1 发布说明 | Added preview support for ESP32-S31 | ESP-IDF Release v6.1 |
| 当前稳定文档 | **v6.1.1**，已有完整的 esp32s31 Get Started | stable Get Started |

建议：用 EIM 的 **Easy Installation** 安装**当前最新稳定版**（撰写时文档指向 v6.1.1）。若向导里可选版本，选 **v6.1.1 或更新的 6.1.x / 后续稳定版**，不要用低于 v6.1、且不含 S31 的旧版。

### 4.2 安装 Homebrew 前置依赖

```bash
brew install libgcrypt glib pixman sdl2 libslirp dfu-util cmake python
```

说明：

- 稳定版（v6.1.1）中文/英文 macOS 安装文档写：**Python 最低 3.10**。
- master/latest 英文 macOS 安装文档写：**Python 最低 3.11**。
- 你机器上的 `/usr/bin/python3` 是 **3.9.6**，两条要求都不够；上面这条 brew 安装 python 是官方步骤的一部分，用来满足依赖（EIM 自身的 Python 要求见 EIM 文档）。

### 4.3 安装 EIM

官方推荐可用 Homebrew 保持 EIM 更新：

```bash
brew tap espressif/eim
```

然后二选一：

```bash
# GUI（多数人）
brew install --cask eim-gui

# 或 CLI
brew install eim
```

也可从 Espressif 下载页获取在线/离线安装包（GUI 或 CLI），见 ESP-IDF Installation Manager 文档。

### 4.4 用 EIM 安装 ESP-IDF

**GUI（推荐）：**

1. 打开 EIM（`eim`）。
2. `New Installation` → `Start Installation`。
3. `Easy Installation` → `Start Easy Installation`（装最新稳定版与默认设置）。
4. 检查通过后 `Start Installation`，等到 `Installation Complete`。

需要指定版本或路径时用 **Custom Installation**（见 EIM「Expert Installations」）。

**CLI：**

```bash
# 非交互：最新稳定版 + 默认设置
eim install

# 或交互向导
eim wizard

# 指定版本示例（请按 EIM 当时列出的版本填写）
eim install -i v6.1.1
```

安装成功后，终端会提示用 **activation script** 激活环境（路径以你机器上打印为准）。文档示例形如：

```bash
source "/Users/username/.espressif/tools/activate_idf_vX.Y.Z.sh"
```

把 `username` 和脚本名换成你安装完成后打印的那一行。也可用 EIM GUI：`Manage Installations` → `Open Dashboard` → 选版本 → `Open IDF Terminal`。

### 4.5 验证

在**已激活**的终端中：

```bash
idf.py --version
which idf.py
echo $IDF_PATH
```

应能看到版本号，且 `IDF_PATH` 非空。

---

## 5. 安装 Arduino 支持（IDE 或 arduino-cli）

### 5.1 官方是否支持 ESP32-S31 / Korvo-1？

| 问题 | 结论 | 出处 |
| --- | --- | --- |
| 是否支持 SoC ESP32-S31？ | **支持**（Stable / Development 均为 Yes） | Arduino-ESP32 Getting Started · Supported SoCs |
| 从哪个核心版本开始？ | **Arduino-ESP32 4.0.0**（基于 ESP-IDF v6.1.1）加入 ESP32-S31 | GitHub Release 4.0.0（含 esp32s31-libs，PR 说明 add support for ESP32-S31） |
| 板子菜单叫什么？ | **ESP32S31 Dev Module** | boards.txt 中 `esp32s31.name` |
| 有没有 Korvo-1 专用板？ | **没有**（boards.txt 中无 korvo 字样） | 同上 |
| FQBN（arduino-cli） | `esp32:esp32:esp32s31` | 包名 esp32 + 板 ID esp32s31 |

本板 Flash 为 **16 MB**：在 IDE 的 Tools → Flash Size 选 **16MB**；arduino-cli 可在 FQBN 上加 `FlashSize=16M`（对应 `menu.FlashSize.16M`）。默认 boards.txt 里是 4MB，**不改的话与模组容量不一致**。

### 5.2 Arduino IDE + Boards Manager（适合图形界面）

出处：Arduino-ESP32《Installing》

1. 安装 Arduino IDE **1.8 或更新**（建议 2.x）：https://www.arduino.cc/en/software
2. macOS：`Arduino` → `Settings/Preferences`。
3. **Additional Board Manager URLs** 填入（稳定版）：

```text
https://espressif.github.io/arduino-esp32/package_esp32_index.json
```

国内若 GitHub 访问慢，可用中国镜像（官方 Installing 文档给出）：

```text
https://git.espressif.com.cn/espressif/arduino-esp32/raw/branch/gh-pages/package_esp32_index_cn.json
```

4. `Tools` → `Board` → `Boards Manager`，搜索并安装 **esp32** by Espressif（**≥ 4.0.0**）。国内镜像包请选带 `-cn` 后缀的版本，并按官方说明手动更新。
5. 重启 IDE。
6. `Tools` → `Board` → 选择 **ESP32S31 Dev Module**。
7. `Tools` → `Port` 选插上板子后出现的串口；`Flash Size` 选 **16MB (128Mb)**。

### 5.3 arduino-cli（适合命令行）

Homebrew 公式存在且支持 Apple Silicon：

```bash
brew install arduino-cli
arduino-cli version
```

配置第三方包索引并安装核心（第三方核心配置方式见 Arduino CLI Getting Started；URL 用 Espressif 官方 Installing 文档中的稳定版链接）：

```bash
arduino-cli config init
arduino-cli config add board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
# 国内可改用上面的 package_esp32_index_cn.json

arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli core list
arduino-cli board listall esp32s31
```

应能看到 **ESP32S31 Dev Module** 与 FQBN `esp32:esp32:esp32s31`。

---

## 6. 最小示例

串口波特率：IDF Monitor 默认 **115200**（与连接说明、官方串口文档一致）。烧录阶段 esptool 可能用更高波特（文档示例常见 460800），那是烧录速度，不是监视波特率。

`PORT` 请换成实际设备，例如 `/dev/cu.usbserial-XXXX` 或 `/dev/cu.SLAB_USBtoUART`（以插拔对比为准）。

### 6.1 ESP-IDF：官方 hello_world（串口输出）

出处：ESP-IDF《Start a Project on Linux and macOS from Command Line》；示例源码在 IDF 树内 `examples/get-started/hello_world`。

**先激活 IDF 环境**，然后：

```bash
mkdir -p ~/esp
cd ~/esp
cp -r $IDF_PATH/examples/get-started/hello_world .
cd ~/esp/hello_world

idf.py set-target esp32s31
# menuconfig 对 hello_world 可跳过
idf.py build
idf.py -p PORT flash
idf.py -p PORT monitor
# 或一步：
# idf.py -p PORT flash monitor
```

监视器里应出现 `Hello world!` 以及芯片信息（文档示例输出中会看到 `esp32s31`）。退出监视：**Ctrl+]**。

路径中不要有空格（官方 Important 提示）。

**关于「点灯」：** 本板状态灯是 **GPIO37 可寻址 RGB LED**，不能当成普通 GPIO 灯用 `gpio_set_level` 闪一下就当验证成功。要用 `led_strip` / 板级 BSP 的 WS2812 API。更完整的外设验证请用官方 factory_demo（IDF 工程；其 README 仍写 `idf.py --preview set-target esp32s31`，而当前稳定 Get Started 使用不带 `--preview` 的 `set-target`——若你本机稳定版去掉 `--preview` 能配置成功，以本机 IDF 行为为准）。

### 6.2 Arduino：串口 Hello（可在 ESP32-S31 上编译）

因核心已支持 `esp32s31`，下面 sketch **可以**按 ESP32S31 Dev Module 编译烧录。这是串口示例，不是 WS2812 点灯。

```cpp
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("Hello from ESP32-S31");
}

void loop() {
  Serial.println("alive");
  delay(1000);
}
```

**Arduino IDE：** 选好 Board / Port / Flash Size 16MB → Upload；`Tools` → `Serial Monitor`，波特率 115200。

**arduino-cli**（假设草图目录为 `~/esp/arduino_hello`，内含 `arduino_hello.ino`）：

```bash
arduino-cli compile --fqbn esp32:esp32:esp32s31:FlashSize=16M ~/esp/arduino_hello
arduino-cli upload -p PORT --fqbn esp32:esp32:esp32s31:FlashSize=16M ~/esp/arduino_hello
arduino-cli monitor -p PORT -c baudrate=115200
```

说明：`FlashSize=16M` 对应 boards.txt 中 `menu.FlashSize.16M`。若本机选项名不同，先运行 `arduino-cli board details -b esp32:esp32:esp32s31` 查看。

**Arduino 点灯**：用 Arduino 核心自带的 `rgbLedWrite()` 驱动 GPIO37 RGB LED 的例子见 [Mac连接Korvo说明.md](Mac连接Korvo说明.md) 3.3 节。注意通用板型 **ESP32S31 Dev Module** 的 `RGB_BUILTIN` 是 GPIO60，不是 Korvo-1 的 GPIO37，所以不要用 `LED_BUILTIN` / `RGB_BUILTIN`。该例子尚未在板上验证；不使用未经验证的第三方 WS2812 库。

---

## 7. 烧录与监视命令速查

### 7.1 ESP-IDF

```bash
# 激活环境后
idf.py set-target esp32s31
idf.py build
idf.py -p PORT flash
idf.py -p PORT monitor
idf.py -p PORT flash monitor
```

底层烧录工具在激活环境后为 **esptool**（文档日志示例：`esptool --chip esp32s31 -p …`）。一般不必手写完整 esptool 命令。

手动进下载模式（自动下载失败时）：按住 **Boot**，按一下 **Reset**，先松 Reset 再松 Boot。详见连接说明。

### 7.2 Arduino

```bash
arduino-cli board list
arduino-cli compile --fqbn esp32:esp32:esp32s31:FlashSize=16M <草图目录>
arduino-cli upload -p PORT --fqbn esp32:esp32:esp32s31:FlashSize=16M <草图目录>
arduino-cli monitor -p PORT -c baudrate=115200
```

IDE：图形界面 Upload + Serial Monitor（115200）。

### 7.3 仅看串口、尚未装 IDF/Arduino 时

见 [Mac连接Korvo说明.md](./Mac连接Korvo说明.md)：`screen PORT 115200`。

---

## 8. 常见问题

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| `idf.py` 找不到 | 未激活 IDF 环境 | `source` 安装结束时打印的 activate 脚本，或用 EIM「Open IDF Terminal」 |
| `idf.py set-target esp32s31` 失败 | IDF 过旧（低于 v6.1）或不含 S31 | 用 EIM 安装 ≥ v6.1.1 稳定版 |
| 系统 Python 太旧 | 3.9.6 低于文档要求 | 按官方步骤用 brew 安装 python，让 EIM/IDF 使用其环境 |
| 找不到串口 | 插了 Power 口、充电线、未上电 | 改插 UART；换数据线；见连接说明 |
| 烧录失败 | 未进下载模式、串口被占用 | Boot+Reset 手动下载；关掉占用串口的程序 |
| Arduino 编译选错板 | 选成了 ESP32-S3 等 | 选 **ESP32S31 Dev Module**，核心 ≥ 4.0.0 |
| Flash 容量不对 | 默认 4MB | 改为 **16MB** |
| 想「闪一下板载灯」却没反应 | 当普通 GPIO 灯用了 | GPIO37 是可寻址 RGB LED，需 WS2812 / led_strip 类驱动 |
| 国内下载慢 | GitHub / 默认索引 | Arduino 用官方 `_cn` 镜像 URL；EIM 安装时可按向导选镜像（若有） |

---

## 9. 尚不确定或需你本机确认的点

- **串口设备名**：板子未接时无法确认；插上后 `ls /dev/cu.*` 对比。
- **EIM 激活脚本的准确文件名**：以你安装结束时打印的 `source "…"` 为准（文档示例版本号可能与你装的不同）。
- **Python 最低版本**：稳定版文档写 3.10，latest 写 3.11；以你所选 IDF 版本对应文档为准。
- **factory_demo 的 `--preview`**：仓库 README 仍带该参数；稳定 Get Started 的 hello_world **不带**。以你本机 `idf.py set-target` 行为为准。
- **Arduino 对 Korvo 外设**：芯片支持 ≠ 板级支持；双麦/LCD/摄像头在 Arduino 上无官方一站式包。
- **WS2812 库在 Arduino 上的具体 API**：本文未验证，故未给点灯 sketch。
- **部分 IDF 示例可能不支持 ESP32-S31**：官方写明部分 example 因硬件不具备而不支持；编译前看该示例 README 的 Supported Targets。

---

## 10. 建议的落地顺序

1. 按 [Mac连接Korvo说明.md](./Mac连接Korvo说明.md) 用 UART 口接上板，确认 `/dev/cu.*` 多出一个串口。
2. 用 EIM 安装 ESP-IDF（≥ v6.1.1），跑通 hello_world + `idf.py -p PORT flash monitor`。
3. （可选）装 Arduino IDE 或 arduino-cli，选 ESP32S31 Dev Module，烧串口 Hello，熟悉你习惯的工具链。
4. 需要验证屏/摄像头/音频时，转向 ESP-IDF 的 factory_demo / 板级 BSP，而不是硬在 Arduino 里拼外设。

---

## 参考来源

- ESP32-S31-Korvo-1 V1.1 用户指南（英）：https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 用户指南（中）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP-IDF Get Started（stable / ESP32-S31）：https://docs.espressif.com/projects/esp-idf/en/stable/esp32s31/get-started/index.html
- ESP-IDF macOS 安装（stable）：https://docs.espressif.com/projects/esp-idf/en/stable/esp32s31/get-started/macos-setup.html
- ESP-IDF macOS 安装（中文 stable）：https://docs.espressif.com/projects/esp-idf/zh_CN/stable/esp32s31/get-started/macos-setup.html
- ESP-IDF Linux/macOS 开始工程：https://docs.espressif.com/projects/esp-idf/en/latest/esp32s31/get-started/linux-macos-start-project.html
- ESP-IDF Installation Manager：https://docs.espressif.com/projects/idf-im-ui/en/latest/index.html
- EIM Homebrew：brew tap espressif/eim（https://github.com/espressif/homebrew-eim ）
- ESP-IDF v6.1 发布说明（S31 preview support）：https://github.com/espressif/esp-idf/releases/tag/v6.1
- IDFGH-17726（S31 进 release/v6.1）：https://github.com/espressif/esp-idf/issues/18659
- Arduino-ESP32 Installing：https://docs.espressif.com/projects/arduino-esp32/en/latest/installing.html
- Arduino-ESP32 Getting Started / Supported SoCs：https://docs.espressif.com/projects/arduino-esp32/en/latest/getting_started.html
- Arduino-ESP32 4.0.0：https://github.com/espressif/arduino-esp32/releases/tag/4.0.0
- Arduino CLI Getting Started：https://arduino.github.io/arduino-cli/latest/getting-started/
- Homebrew arduino-cli：https://formulae.brew.sh/formula/arduino-cli
- factory_demo：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo
- 同目录连接说明：[Mac连接Korvo说明.md](./Mac连接Korvo说明.md)

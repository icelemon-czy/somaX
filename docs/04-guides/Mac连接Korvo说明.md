# Mac 连接 Korvo 说明：硬件接线、串口识别与首次上板验证

> **本文定位**：硬件接线、串口识别与首次上板验证指南。
> **开发路线**：somaX 正式开发路线为 **ESP-IDF ≥ 6.1**（安装、编译、烧录见 [Mac开发环境搭建.md](Mac开发环境搭建.md)）。本文第 2～3 章的 Arduino 流程仅作快速验证串口和 GPIO37 RGB LED 的可选入门路径，第 5 章的 ESP-IDF 安装步骤与 [Mac开发环境搭建.md](Mac开发环境搭建.md) 重复，以那一份为准。
> 原来的标题是《Mac 开发 ESP32-S31-Korvo-1 V1.1 指南》，2026-12-19 审校时改为与文件名一致。

适用硬件：ESP32-S31-Korvo-1 V1.1（板载 ESP32-S31-WROOM-3 模组），配套 4.3 英寸 LCD 子板 ESP32-S3-LCD-EV-Board-SUB3。
适用电脑：MacBook Pro（Apple M5 Pro，macOS 26.6.2），用户目录 `/Users/zhiyongchen`。
整理日期：2026-12-16。本文由原来的《Mac 连接 Korvo 说明》扩展而来，原来的连接内容全部保留在第 1 章。

本文讲怎样把 ESP32-S31-Korvo-1 接到这台 Mac 上、确认串口正常，以及首次上板验证。第 2～3 章用 **Arduino** 做可选的快速验证；正式开发用 **ESP-IDF（C 语言）**，见 [Mac开发环境搭建.md](Mac开发环境搭建.md)。每一条硬件或软件说法都注明了出处；官方文档没写的、或是推断出来的，文中会直接标明。

> 核对说明（2026-12-16）：本文没有在这台 Mac 上安装任何软件，也没有编译或烧录过任何程序。Arduino 对 ESP32-S31 的支持情况，是查阅 arduino-esp32 官方仓库（4.0.0 标签和 master 分支）、发布说明和 Boards Manager 索引后得出的。

---

## 章节目录

| 章节 | 内容简介 |
| --- | --- |
| [1. 硬件准备与接线](#1-硬件准备与接线) | 板子和包装里有什么，两个 USB-C 口的区别，要用什么数据线，macOS 驱动，怎么确认 Mac 认出了板子，以及下载模式和 LCD 子板的装法。 |
| [2. 开发环境安装（Arduino，可选入门路径）](#2-开发环境安装arduino可选入门路径) | 先说明 Arduino 支持 ESP32-S31 芯片、但没有 Korvo-1 专用板型，再写在 Mac 上安装 Arduino IDE、添加 ESP32 开发板地址、选择 ESP32S31 Dev Module，并给出 arduino-cli 的命令行做法。 |
| [3. 第一个程序（Arduino，可选入门路径）](#3-第一个程序arduino可选入门路径) | 用 Arduino 的 C/C++ 写两个小程序：串口每秒打印一行，以及让板载可寻址 RGB LED（GPIO37）闪烁；然后选串口、上传，并确认运行结果。 |
| [4. 串口调试](#4-串口调试) | 用 Arduino IDE 的串口监视器、macOS 自带的 screen 或 arduino-cli monitor，以 115200 波特率查看板子打印的日志，以及打不开串口时怎么查。 |
| [5. ESP-IDF（正式开发路线）](#5-esp-idf正式开发路线) | 什么时候该从 Arduino 换到官方的 ESP-IDF（C 语言），在 macOS 上从零安装 ESP-IDF 的步骤，以及编译、烧录、监视 hello_world 示例的命令。 |
| [6. 参考资料](#6-参考资料) | 本文引用的乐鑫官方 BSP、出厂示例、esp-sr 文档和官方网址。 |
| [7. 还不确定的地方](#7-还不确定的地方) | 官方文档没写、要等板子实际接上或程序实际跑过才能确认的事项。 |

---

## 1. 硬件准备与接线

### 1.1 先看结论

1. 数据线要插在主板标着 **UART** 的那个 USB-C 口上。标着 **Power** 的 USB-C 口“仅作开发板的供电接口，无数据通信”。（出处：用户指南·组件介绍 第 1、2 项）
2. 必须用**能传数据**的 USB 线。官方提醒：“部分数据线仅可用于充电，无法用于数据传输和编程。”（出处：用户指南·必备硬件）
3. 官方说 macOS 等系统“已预装所需驱动，开发板插入后可自动识别”。（出处：用户指南·软件设置）
4. 在 Mac 上用 `ls /dev/cu.*` 查看串口，用 `screen <串口> 115200` 打开串口监视。（出处：ESP-IDF《与 ESP32-S31 创建串口连接》）
5. 需要手动进入下载模式时：按住 Boot 键，按一下 Reset 键，然后先松开 Reset、再松开 Boot。（出处：用户指南·自动下载）

### 1.2 板子和包装

- 官方介绍：ESP32-S31-Korvo-1 V1.1 是面向智能音频与人机交互（HMI）应用的多媒体开发板，搭载 ESP32-S31-WROOM-3 模组，配备双麦克风阵列、扬声器输出、microSD 卡槽和板载 DVP 摄像头，支持语音识别与语音唤醒，并配套 4.3 英寸 LCD 子板（ESP32-S3-LCD-EV-Board-SUB3）。（出处：用户指南·简介）
- 模组：ESP32-S31-WROOM-3 配置 16 MB SPI flash，芯片内置 16 MB PSRAM。（出处：用户指南·组件介绍）
- 板载 RGB LED：用户指南写的是“可寻址 RGB 发光二极管，由 GPIO37 驱动”。板级支持包（BSP）里对应的定义是 `BSP_LED_WS2812 (GPIO_NUM_37)`，也就是一颗 WS2812 灯珠。（出处：用户指南·组件介绍；BSP 主头文件 `include/bsp/esp32_s31_korvo.h`，见[官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo)中 `bsp_esp32_s31_korvo.c` 的初始化代码和 `bsp_led.h`）
- 包装内含：**ESP32-S31-Korvo-1 V1.1 主板（含已安装的摄像头模组）** 和 **LCD 子板：ESP32-S3-LCD-EV-Board-SUB3**。（出处：用户指南·内含组件和包装）

官方列出的必备硬件（出处：用户指南·必备硬件）：

- ESP32-S31-Korvo-1 V1.1
- LCD 子板：ESP32-S3-LCD-EV-Board-SUB3
- 一个或两个扬声器
- 两条 USB 2.0 数据线（标准 A 型转 Type-C 型）
- 电脑（Windows、Linux 或 macOS）

包装里只有主板（含已安装的摄像头模组）和 LCD 子板，**没有扬声器和 USB 线**，这两样要另外准备。

关于数据线，有两点要注意：

- 官方写的线是“标准 A 型转 Type-C 型”，也就是电脑一端是 USB-A。这台 MacBook Pro 的接口是 USB-C / Thunderbolt，所以要么用 **USB-C 转 USB-C 的数据线**，要么用 USB-A 转 USB-C 线加一个 USB-C 转 USB-A 转接头。官方文档没有专门讲 Mac 这一侧用哪种线，这里只是按接口形状推出来的；不管用哪种，都要确认线能传数据。
- 只做烧录和看日志，一根线接 UART 口就够了，因为 UART 口“可用作开发板的供电接口”。官方写“两条”，是因为硬件设置步骤里要求两个 USB 口都接上（见 1.6 节）。

扬声器：官方写扬声器输出端口最高可驱动 4 Ω、3 W 扬声器，引脚间距 2.00 mm（出处：用户指南·组件介绍 第 9、17 项）。只验证 Mac 和板子的 USB 连接、或跑第 3 章的小程序时，不接扬声器也可以。

### 1.3 两个 USB-C 口的区别

| 接口 | 官方说明 |
| --- | --- |
| USB Type-C Port (**Power**) | 仅作开发板的供电接口，无数据通信。 |
| USB Type-C Port (**UART**) | 可用作开发板的供电接口，可烧录固件至芯片，也可作为通信接口，通过板载 USB 转 UART 桥接器与 ESP32-S31 芯片通信。 |

（出处：用户指南·组件介绍 第 1、2 项。供电说明一节也写了：“两个 USB Type-C 口都可以为开发板供电，其中 Power 口仅用于供电，UART 口可以供电，也可以用于数据传输。”）

之前的笔记说“烧录和串口日志用 UART 口，Power 口只能供电”，和官方用户指南一致。

板子上还有一个 USB 2.0 Type-A 口，它接的是 ESP32-S31 的 USB OTG，板子在这里作 USB Host 去接别的 USB 设备（出处：用户指南·组件介绍 第 5 项），**不是**用来连 Mac 的。

### 1.4 板载 USB 转 UART 桥接芯片

用户指南只写了“单芯片 USB 转 UART 桥接器，可提供高达 3 Mbps 的传输速率”，没有写芯片型号。官方原理图（ESP32-S31-Korvo-1 V1.1，文件名 `sch_esp32-s31-korvo-1_v1.1_2026`）的 “USB to UART” 部分标的是 **CP2102N**，框图里写的是 CP2102。也就是说，UART 口在 Mac 眼里是一个 Silicon Labs CP210x 串口设备。

### 1.5 LCD 子板怎么装

- 官方硬件设置第 1 步：“将 LCD 子板连接至 LCD 子板连接器。”（出处：用户指南·硬件设置）
- 版本说明：V1.1 “采用哑光黑色油墨，PCB 尺寸变大，LCD 子板安装之后叠放在主板之上。”（出处：用户指南·硬件版本）
- 子板参数：SUB3 是 4.3 英寸、RGB565 接口、800x480 触摸屏，LCD 驱动 ST7262E43，触摸驱动 GT1151。（出处：ESP32-S3-LCD-EV-Board 用户指南）
- 官方没有写插接方向、排线朝向之类的细节，装的时候对照用户指南里的板子图片。
- 只验证 USB 串口连接、或跑第 3 章的串口打印和小灯程序时，官方没有说必须先装 LCD 子板。

### 1.6 官方硬件设置步骤

（出处：用户指南·硬件设置）

1. 将 LCD 子板连接至 LCD 子板连接器。
2. 连接扬声器至扬声器输出端口。
3. 插入 USB 数据线，分别连接 PC 与开发板的两个 USB 端口。
4. 打开电源开关。
5. 此时，红色电源指示灯应亮起。

通电前先确认开发板完好无损（出处：用户指南·开始开发应用）。

说明：

- 第 3 步要求两个 USB 口都接。只想让 Mac 看到串口、烧录程序时，接 UART 口这一根就行，因为 UART 口本身就能供电。这一点是根据组件说明推出来的，官方没有单独写“只接 UART 口”。
- 如果外接大功率喇叭，并且同时用 USB Type-A 口对外供电，官方要求开发板总输入电流满足 3 A；并说“USB 供电使用专用的数据线，与用于上传应用程序的 USB 数据线分开”。（出处：用户指南·供电说明）
- 电源开关：拨向 ON 一侧上电，拨离 ON 一侧掉电。（出处：用户指南·组件介绍 第 4 项）

### 1.7 macOS 怎么识别这块板子

**要不要装驱动**

- 用户指南：“开发板使用 USB 端口与电脑通信。大多数操作系统（Windows、Linux、macOS）已预装所需驱动，开发板插入后可自动识别。如无法识别设备或无法建立串口连接，请参考《与 ESP32-S31 创建串口连接》获取安装驱动的详细步骤。”
- ESP-IDF 串口连接文档：列出了 CP210x 和 FTDI 的驱动链接，并说“以上驱动仅供参考……一般情况下，当 ESP32-S31 开发板与 PC 连接时，对应驱动程序应该已经被打包在操作系统中，并已经自动安装。”
- 这台 Mac 的检查结果：系统里有 Apple 自带的 USB 串口驱动扩展，其中包括 `com.apple.DriverKit-AppleUSBSLCOM.dext`（Silicon Labs 系列）和 `com.apple.DriverKit-AppleUSBSerial.dext`。这是在 Mac 上只读查到的，不是官方文档的说法。

结论：正常情况下不用装驱动。如果插上后 `ls /dev/cu.*` 里没有多出串口，再按 ESP-IDF 文档去查驱动。

**串口设备名长什么样**

官方文档给 macOS 举的例子有两种写法：

- 烧录示例：`/dev/cu.usbserial-1401`
- 查看端口的示例输出：`/dev/cu.Bluetooth-Incoming-Port /dev/cu.SLAB_USBtoUART /dev/cu.SLAB_USBtoUART7`

（出处：ESP-IDF《与 ESP32-S31 创建串口连接》）

这块板子插上以后具体叫哪个名字，官方没有写。另外，芯片自带的 USB 串口/JTAG 一般会显示成 `/dev/cu.usbmodem*`，但 Korvo-1 的 UART 口走的是板载 CP2102N 桥接器，所以不要预设名字。**以插拔前后对比多出来的那一项为准。**

**列出串口**

官方方法：下面的命令运行两次，先拔掉板子运行一次，再插上板子运行一次，第二次多出来的就是板子的串口。（出处：ESP-IDF《与 ESP32-S31 创建串口连接》·在 Linux 和 macOS 上查看端口）

```bash
ls /dev/cu.*
```

2026-12-16 在这台 Mac 上运行的结果（当时板子没有接上）：

```text
/dev/cu.Bluetooth-Incoming-Port
/dev/cu.debug-console
```

### 1.8 下载模式

一般情况下烧录工具会自动让板子进入下载模式。用户指南写了两种进入下载模式的方式（出处：用户指南·硬件设置选项·自动下载）：

- 手动按下 Boot 和 RST 键，然后先松开 RST，再松开 Boot 键。
- 由软件自动执行下载。软件利用串口的 DTR 和 RTS 信号来控制开发板的 EN、GPIO61 管脚的状态。

组件说明里 Boot 键的描述是：“下载按键。按住 Boot 键的同时按一下 Reset 键进入‘固件下载’模式，通过串口下载固件。”（出处：用户指南·组件介绍 第 28 项）

ESP-IDF 的说法：“如果设备不支持自动下载模式，则需要手动进入下载模式。请按住 `BOOT` 按钮，同时按一下 `RESET` 按钮。之后，松开 `BOOT` 按钮。”（出处：ESP-IDF《与 ESP32-S31 创建串口连接》）

### 1.9 检查连接是否正常

1. 按 1.6 节接好线（数据线接 **UART** 口），打开电源开关，确认红色电源指示灯亮起。
2. 在 Mac 终端里运行：

   ```bash
   ls /dev/cu.*
   ```

   和没插板子时比，应该多出一个串口。
3. 打开串口监视：

   ```bash
   screen /dev/cu.<第 2 步找到的名字> 115200
   ```

4. 按一下板子上的 **Reset** 键，看有没有启动日志。官方说：“如果打印出的日志是可读的（而不是乱码），则表示串口连接正常。”日志内容取决于板子上现在装的程序。（出处：ESP-IDF《与 ESP32-S31 创建串口连接》·确认串口连接 / 输出示例）
5. 看完按 `Ctrl-A`、`K` 退出 screen。

如果板子上还没有能打印日志的程序，屏幕上可能什么都不显示，这不一定说明连接失败。官方列出的原因里就有“应用程序是否会输出日志”。

### 1.10 连接常见问题

| 现象 | 可能原因 | 怎么处理 | 出处 |
| --- | --- | --- | --- |
| 插上后电源灯不亮 | 没上电、电源开关没拨到 ON、线或供电有问题 | 检查电源开关在 ON 一侧，换一根线或换一个 Mac 接口 | 用户指南·组件介绍、硬件设置 |
| 电源灯亮，但 `ls /dev/cu.*` 没有多出串口 | 插到了 **Power** 口；线只能充电；驱动没加载 | 改插 **UART** 口；换一根确认能传数据的线；仍不行就按 ESP-IDF 文档查驱动 | 用户指南·组件介绍、必备硬件、软件设置 |
| 打不开串口，或烧录时提示串口被占用 | 别的程序（比如没退出的 screen、Arduino IDE 的串口监视器）还开着这个串口 | 先关掉其他串口工具再试。可以用 `lsof /dev/cu.<名字>` 看是谁占用了（这是 macOS 自带命令，不是官方文档里的） | ESP-IDF 串口连接文档·故障排除（“其他程序是否正在使用该串口”） |
| 串口能打开，但没有日志 | 没按 Reset；选错串口；波特率不对；程序本身不输出日志 | 按一下 Reset；重新用插拔对比确认串口；确认波特率 115200 | ESP-IDF 串口连接文档·故障排除 |
| 日志是乱码 | 波特率和程序不一致 | 先用默认的 115200 试；如果程序改过控制台波特率，按程序的设置改 | ESP-IDF 串口连接文档（默认 115200） |
| 烧录失败，连不上 | 自动下载没成功 | 按 1.8 节手动进入下载模式后再烧录 | 用户指南·自动下载；ESP-IDF 串口连接文档 |

### 1.11 以后通过 Wi-Fi 连接（另外一件事）

ESP32-S31-WROOM-3 模组支持 2.4 GHz Wi-Fi 6（出处：用户指南·组件介绍 第 22 项）。板子上的程序联网以后，可以通过 Wi-Fi 和网络上的服务通信，但这需要先用 USB 把程序烧进去，出问题时也要靠 USB 串口看日志。所以第一次连接 Mac、第一次烧录，还是按本章用 UART 口。

### 1.12 这台 Mac 目前的状态（2026-12-16 只读检查）

- 机型：MacBook Pro，Apple M5 Pro，24 GB，macOS 26.6.2。
- 串口：`/dev/cu.*` 里只有 `cu.Bluetooth-Incoming-Port` 和 `cu.debug-console`，USB 列表里也没有外接设备，说明检查时板子没有接到这台 Mac 上。
- ESP-IDF：没有找到 `idf.py`，也没有 `~/.espressif`、`~/esp` 或 EIM 应用。
- esptool：命令行里没有 `esptool` / `esptool.py`，系统 Python 里也没有安装 esptool 包。
- 已有的工具：`/usr/bin/screen`、`/usr/bin/python3`（Python 3.9.6）、Homebrew（`/opt/homebrew/bin/brew`）。
- 官方 macOS 安装文档说 ESP-IDF 要求 Python 至少 3.11，系统自带的 3.9.6 低于这个要求；官方推荐用 ESP-IDF 安装管理器 (EIM) 安装。（出处：ESP-IDF《在 macOS 上安装 ESP-IDF 及工具链》）
- Arduino IDE、arduino-cli：2026-12-16 21:14 再查了一次，`/Applications` 里没有 Arduino IDE，命令行里没有 `arduino-cli`，也没有 `~/Library/Arduino15`。

这次检查没有安装任何软件，没有烧录，也没有改动 Mac 上的文件。

---

## 2. 开发环境安装（Arduino，可选入门路径）

> 本节是 Arduino 可选入门路径，只用于快速验证串口。somaX 正式开发请按 [Mac开发环境搭建.md](Mac开发环境搭建.md) 安装 ESP-IDF ≥ 6.1。

### 2.1 先弄清楚：Arduino 支持到什么程度

结论（2026-12-16 核对）：

- **Arduino 官方的 ESP32 核心（arduino-esp32）支持 ESP32-S31 芯片。** 依据：
  - 发布说明：*ESP32 Arduino Release 4.0.0 based on ESP-IDF v6.1.1*，发布于 2026-11-19（北京时间 09:45），其中一条是 “Release v4.0.0 and add support for ESP32-S31”。
  - 官方文档 Supported SoC's 表里，ESP32-S31 的 Stable 和 Development 两栏都是 Yes。
  - 4.0.0 的 `boards.txt` 里有 `esp32s31.name=ESP32S31 Dev Module`（`build.mcu=esp32s31`）。
  - 3.3.x 系列最新的 3.3.13 的 `boards.txt` 里没有 esp32s31，所以要用 **4.0.0 或更新的 4.x 版本**，不能用 3.x。
- **没有 ESP32-S31-Korvo-1 专用的 Arduino 板型。** 4.0.0 的 `boards.txt` 里，基于 esp32s31 的板型只有三个：`ESP32S31 Dev Module`、`Espressif ESP-Mosaico V1.2`、`Wireless-Tag WT9932S31-TINY`，没有 Korvo。当前 master 分支多了一个 `UM FeatherS31[D]`，也没有 Korvo。所以在 Arduino 里选的是通用的 **ESP32S31 Dev Module**，不是 Korvo-1。
- **通用板型的默认引脚不是按 Korvo-1 定的。** 4.0.0 里 esp32s31 的引脚文件 `variants/esp32s31/pins_arduino.h` 把 `PIN_RGB_LED` 定义成 **60**（文件注释写的是 “ESP32-S31 EV Function board”），而 Korvo-1 的 RGB LED 在 **GPIO37**。所以不能直接用 `LED_BUILTIN` / `RGB_BUILTIN` 去点 Korvo-1 的灯，第 3 章的例子直接写 GPIO37。
- Korvo-1 用户指南的“软件设置”一节只指向 ESP-IDF 快速入门；“其他开发框架选项”列出了 ESP-BLE、ESP-Brookesia、ESP-GMF 等，没有列 Arduino。也就是说，官方板级文档没有给 Arduino 的 Korvo-1 用法，双麦、扬声器、摄像头、LCD 这些板载外设在 Arduino 下怎么用，本文没有找到官方说明。

所以：**用 Arduino 在 Korvo-1 上跑串口打印、点灯这类基础程序是可行的路线（芯片受支持），但板载音频、屏幕、摄像头等要用官方 BSP 的功能，应以 ESP-IDF 为主（见第 5 章）。** 上面说的“可行”是根据芯片支持情况推断的，这块板子上还没有实际编译、烧录验证过。

### 2.2 安装 Arduino IDE

1. 从 Arduino 官网下载页 <https://www.arduino.cc/en/software> 下载 macOS 版 Arduino IDE，装到“应用程序”。（出处：arduino-esp32《Installing》·macOS：“Install the latest Arduino IDE from arduino.cc”）
2. 打开 Arduino IDE。第一次打开时如果 macOS 提示来自互联网的应用，按系统提示允许打开。

### 2.3 添加 ESP32 开发板地址（Boards Manager URL）

稳定版地址（出处：arduino-esp32《Installing》·Installing using Arduino IDE）：

```text
https://espressif.github.io/arduino-esp32/package_esp32_index.json
```

国内网络下载慢时，乐鑫国内镜像地址是（与 [Mac开发环境搭建.md](Mac开发环境搭建.md) 5.2 节一致）：

```text
https://git.espressif.com.cn/espressif/arduino-esp32/raw/branch/gh-pages/package_esp32_index_cn.json
```

操作步骤（出处：Arduino 帮助中心《Add third-party platforms to the Boards Manager in Arduino IDE》）：

1. 在菜单栏打开设置：macOS 上是 **Arduino IDE > Settings**。（乐鑫文档写的是 “Preferences”，那是旧版 IDE 的叫法。）
2. 找到靠下的 **Additional boards manager URLs**（附加开发板管理器网址）。
3. 点输入框右边的按钮，打开网址列表窗口。
4. 粘贴上面的稳定版地址，一行一个。
5. 点 OK 关闭网址窗口，再点 OK 保存。

### 2.4 安装 esp32 平台，版本选 4.0.0 或更新

1. 打开开发板管理器（Boards Manager），搜索 **esp32**，安装由 Espressif Systems 提供的 esp32 平台。（出处：arduino-esp32《Installing》：“Open Boards Manager from Tools > Board menu and install *esp32* platform”）
2. 安装时在版本下拉框里确认选的是 **4.0.0 或更高的 4.x 版本**。3.3.x 不包含 ESP32-S31（见 2.1 节）。
3. 装完后重启 Arduino IDE。（出处：arduino-esp32《Installing》）

2026-12-16 查看稳定版索引 `package_esp32_index.json`，最新版本是 4.0.0。

### 2.5 选择板型：ESP32S31 Dev Module

- 菜单 **Tools > Board** 里找到 esp32 平台，选择 **ESP32S31 Dev Module**。也可以用工具栏上的开发板选择下拉框，选 “Select other board and port...”，在 Boards 里输入 S31 筛选。（出处：Arduino 帮助中心《Select board and port in Arduino IDE》）
- 因为没有 Korvo-1 板型，这里**不要找 “Korvo”**，找不到是正常的。
- 板型选项（来自 4.0.0 的 `boards.txt`，菜单默认值）：
  - Flash Size 默认 **4MB**，可选 8MB、16MB、32MB。Korvo-1 的模组是 16 MB SPI flash。与 [Mac开发环境搭建.md](Mac开发环境搭建.md) 一致，建议在 Tools 菜单里把 Flash Size 改成 **16MB**；第 3 章的小程序不改也能运行。
  - USB CDC On Boot 默认 **Disabled**，此时 `Serial` 走 UART0，经板载 USB 转 UART 桥接到 UART 口（推断：依据是 Korvo-1 的 UART 口通过板载桥接器与芯片通信，见 1.3 节）。保持默认即可。
  - Partition Scheme 里有一项 **ESP SR 16M (3MB APP/6MB SPIFFS/3.9MB MODEL)**，留给以后做语音识别时参考。

### 2.6 用命令行 arduino-cli（可选）

如果你更习惯终端，可以用 arduino-cli。以下命令来自 arduino-cli 官方文档（Getting Started、Installation、monitor 命令页），板型名按 2.1 节核对的结果填写：

```bash
brew install arduino-cli
arduino-cli config init
```

把 ESP32 的索引地址加进配置：编辑 `arduino-cli config init` 生成的配置文件（官方示例路径是 `~/.arduino15/arduino-cli.yaml`），在 `board_manager.additional_urls` 里加入 2.3 节的稳定版地址。也可以不加，每次命令带 `--additional-urls`。

```bash
arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli board listall s31
```

`board listall s31` 的结果里应该能看到 **ESP32S31 Dev Module**，对应的 FQBN 是 `esp32:esp32:esp32s31`（按 `boards.txt` 里的板型标识 `esp32s31` 推出）。如果装到的是 3.x 版本，就看不到它，需要指定安装 4.0.0：`arduino-cli core install esp32:esp32@4.0.0`（版本号写法按 arduino-cli 的惯例，本文没有实际运行验证）。

编译和上传（草图目录名要和 .ino 文件名一致，这是 Arduino 的规则）：

```bash
arduino-cli compile --fqbn esp32:esp32:esp32s31 <草图目录>
arduino-cli upload -p /dev/cu.<串口名> --fqbn esp32:esp32:esp32s31 <草图目录>
```

---

## 3. 第一个程序（Arduino，可选入门路径）

> 这两个例子尚未在板上实际运行过。

### 3.1 用什么语言

Arduino 草图（.ino 文件）用的是 Arduino 风格的 **C/C++**：语法和 C/C++ 一样，程序结构是固定的 `setup()`（上电运行一次）和 `loop()`（反复运行），可以直接调用 Arduino 核心提供的函数，例如 `Serial`、`delay()`、`rgbLedWrite()`。你以前用过 Arduino，写法是一样的。

### 3.2 例一：串口每秒打印一行

这个例子不依赖任何板载外设，最适合先验证“能编译、能上传、能看到输出”。

1. Arduino IDE 里新建草图，保存为 `korvo_hello`（会生成 `korvo_hello/korvo_hello.ino`）。
2. 把内容替换成：

```cpp
// korvo_hello：每秒通过串口打印一行
// 板型：ESP32S31 Dev Module（arduino-esp32 4.0.0 或更新）

void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("Hello from ESP32-S31-Korvo-1!");
  delay(1000);
}
```

波特率用 115200，和 ESP32-S31 控制台默认波特率一致（出处：ESP-IDF 串口连接文档）。

### 3.3 例二：让板载 RGB LED 闪烁

Korvo-1 的板载灯是**可寻址 RGB LED（WS2812），由 GPIO37 驱动**（见 1.2 节），不是普通的高低电平 LED，所以不能用 `digitalWrite(37, HIGH)` 这种写法，要用 Arduino 核心的 `rgbLedWrite(pin, r, g, b)`。

注意两点：

- 不要用 `LED_BUILTIN` 或 `RGB_BUILTIN`：ESP32S31 Dev Module 里它们对应 GPIO60，不是 Korvo-1 的 GPIO37（见 2.1 节）。官方示例 `BlinkRGB` 用的就是 `RGB_BUILTIN`，直接拿来用在 Korvo-1 上不会点亮这颗灯。
- BSP 用 `led_strip` 驱动这颗灯，颜色顺序配置为 GRB；Arduino 的 `rgbLedWrite()` 默认也按 WS2812B 的 GRB 顺序发送。所以颜色应当对得上（推断，未在板上验证）。如果实际颜色和代码写的不一致，可以改用 `rgbLedWriteOrdered()` 指定颜色顺序。

```cpp
// korvo_rgb_blink：让 Korvo-1 板载可寻址 RGB LED（WS2812，GPIO37）闪烁
// 板型：ESP32S31 Dev Module（arduino-esp32 4.0.0 或更新）

const uint8_t KORVO_RGB_LED_PIN = 37;  // BSP: BSP_LED_WS2812 = GPIO_NUM_37

void setup() {
  Serial.begin(115200);
  rgbLedWrite(KORVO_RGB_LED_PIN, 0, 0, 0);  // 先熄灭
}

void loop() {
  rgbLedWrite(KORVO_RGB_LED_PIN, 32, 0, 0);  // 红色，亮度较低
  Serial.println("RGB LED on");
  delay(500);

  rgbLedWrite(KORVO_RGB_LED_PIN, 0, 0, 0);   // 熄灭
  Serial.println("RGB LED off");
  delay(500);
}
```

亮度值 32 是本文为了不太刺眼选的，不是官方给的值。

### 3.4 选择串口

1. 数据线接板子的 **UART** 口，连到 Mac，打开电源开关。
2. 在终端运行 `ls /dev/cu.*`，按 1.7 节的插拔对比找到板子的串口名。
3. 在 Arduino IDE 里选串口：工具栏开发板选择下拉框里点这个串口，或用菜单 **Tools > Port**。（出处：Arduino 帮助中心《Select board and port in Arduino IDE》）
4. 确认板型是 **ESP32S31 Dev Module**。

### 3.5 上传

1. 可以先点工具栏左边的**对勾**（验证）只编译，看有没有错误。（出处：Arduino 文档《How to upload a sketch with the Arduino IDE 2》）
2. 点工具栏上的**向右箭头**（上传）。IDE 会先编译，再上传到板子。
3. 上传完成后，右下角会弹出提示；出错信息也会显示在这里或底部的输出窗口。
4. 如果上传失败、提示连不上，按 1.8 节手动进入下载模式后再上传。
5. 用 arduino-cli 的话，命令见 2.6 节。

上传会覆盖板子上原来的程序（包括出厂程序）。想恢复出厂示例，见[官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo)说明里的 ESP-IDF 编译烧录命令。

### 3.6 确认运行结果

- 例一：打开串口监视器（第 4 章），波特率 115200，应该每秒出现一行 `Hello from ESP32-S31-Korvo-1!`。
- 例二：板载 RGB LED 每 0.5 秒亮一次红灯、灭一次；串口同时每 0.5 秒交替打印 `RGB LED on` 和 `RGB LED off`。
- 这两个例子都还没有在这块板子上实际运行过。

---

## 4. 串口调试

### 4.1 Arduino IDE 的串口监视器

1. 上传完成后，点 Arduino IDE 右上角的 **Serial Monitor** 按钮，监视器会出现在底部输出区的一个标签页里。（出处：Arduino 文档《Using the Serial Monitor tool》）
2. 在监视器的波特率设置里选 **115200**。
3. 串口监视器占用串口。再上传之前如果遇到串口被占用，先关掉它。

### 4.2 用 macOS 自带的 screen（不需要装 ESP-IDF，也不需要 Arduino IDE）

官方说明：macOS 提供了“屏幕”(screen) 命令，不需要另外安装串口终端程序。（出处：ESP-IDF《与 ESP32-S31 创建串口连接》·macOS 操作系统）

```bash
screen /dev/cu.device_name 115200
```

把 `device_name` 换成 1.7 节找到的串口名，例如（名字只是举例）：

```bash
screen /dev/cu.usbserial-1401 115200
```

- 波特率：官方写“ESP32-S31 的控制台波特率默认为 115200”。
- 退出：按 `Ctrl-A`，再按 `K`。
- 看完后要先退出 screen。官方提醒：如果直接关掉终端窗口而没有退出 screen，之后上传固件时会无法访问串口。
- 这台 Mac 上已有 `/usr/bin/screen`。

### 4.3 用 arduino-cli monitor（如果装了 arduino-cli）

```bash
arduino-cli monitor -p /dev/cu.<串口名> --config 115200
```

（出处：arduino-cli `monitor` 命令文档）

### 4.4 用 ESP-IDF 的监视器（装好 ESP-IDF 以后）

```bash
idf.py monitor
```

- 可以和烧录一起用：`idf.py flash monitor`（出厂示例的 README 就是这样写的）。
- 指定串口：`idf.py monitor -p /dev/cu.xxx`（`-p` 的用法见串口连接文档里的烧录命令）。
- 退出：`Ctrl + ]` 或 `Ctrl + X`。
- 按 `Ctrl + R` 可以通过 RTS 线复位开发板。

（出处：ESP-IDF《IDF 监视器》）

### 4.5 看不到日志时

同一个串口同一时间只能被一个程序打开。先确认 Arduino IDE 串口监视器、screen、`idf.py monitor` 没有同时开着；其他排查见 1.10 节的表格。

---

## 5. ESP-IDF（正式开发路线）

> somaX 正式开发路线为 ESP-IDF ≥ 6.1。完整的安装说明、版本选择和烧录 / 监视速查见 [Mac开发环境搭建.md](Mac开发环境搭建.md) 第 4、6、7 节，本节只保留简要步骤。

### 5.1 什么时候用 ESP-IDF

ESP-IDF 是乐鑫官方的开发框架，用 **C 语言** 写程序（也支持 C++），Korvo-1 的用户指南“软件设置”指向的就是 ESP-IDF。下面这些情况建议用 ESP-IDF：

- 要用板载外设：官方 BSP `esp32_s31_korvo` 提供了音频（ES8389 编解码器，双麦和扬声器）、LCD 和触摸、摄像头、按键、WS2812 LED 的接口，见[官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo)里的 `bsp_audio.h`、`bsp_display.h`、`bsp_button.h`、`bsp_led.h`。BSP 要求 ESP-IDF `>=6.1.0`（同目录 `idf_component.yml`）。
- 要做语音识别、唤醒词、回声消除：用乐鑫的 esp-sr，见 [esp-sr 仓库](https://github.com/espressif/esp-sr)的 README 和音频前端（AFE）文档。arduino-esp32 4.0.0 里也带了一个 `ESP_SR` 库，但它在 Korvo-1 上能不能用，本文没有核实。
- 要参考或恢复出厂示例：出厂示例是 ESP-IDF 工程（[官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo)）。

只想先跑通串口打印、点灯，用第 2、3 章的 Arduino 就够了。

### 5.2 在 macOS 上从零安装 ESP-IDF

这台 Mac 目前没有装 ESP-IDF（见 1.12 节）。以下按官方《在 macOS 上安装 ESP-IDF 及工具链》整理，这是 ESP-IDF v6.0 及以上版本推荐的安装方式。

**第一步：用 Homebrew 安装依赖**

```bash
brew install libgcrypt glib pixman sdl2 libslirp dfu-util cmake python
```

官方说明 ESP-IDF 要求 Python 版本至少为 3.11。

**第二步：安装 ESP-IDF 安装管理器（EIM）**

```bash
brew tap espressif/eim
brew install --cask eim-gui   # 图形界面版
# 或
brew install eim             # 命令行版
```

也可以从乐鑫官网下载 EIM 的安装程序（在线或离线，GUI 或 CLI）。

**第三步：用 EIM 安装 ESP-IDF**

- 图形界面：打开 eim 应用，在“新安装”下点“开始安装”，再在“简易安装”下点“开始简易安装”，按默认设置安装最新稳定版；要选版本或改安装路径，用“自定义安装”。
- 命令行：`eim install`（默认设置安装最新稳定版），或 `eim wizard` 进入交互式向导；指定版本例如 `eim install -i v5.4.2`（官方示例）。
- BSP 和出厂示例要求 ESP-IDF 6.1.0 或更高，安装时确认版本满足这一点。

### 5.3 激活环境

每个新开的终端都要先激活 ESP-IDF 环境。EIM 安装完成后会打印激活命令，例如（出处：ESP-IDF《在 Linux 或 macOS 上通过命令行构建项目》）：

```bash
source "/Users/username/.espressif/tools/activate_idf_v5.4.2.sh"
```

实际路径和版本号以安装完成后打印的那一行为准。也可以在 EIM 图形界面的“管理安装”里打开 IDF 终端。

### 5.4 第一个 ESP-IDF 程序：hello_world

```bash
mkdir -p ~/esp
cd ~/esp
cp -r $IDF_PATH/examples/get-started/hello_world .
cd ~/esp/hello_world
idf.py set-target esp32s31
idf.py build
idf.py -p /dev/cu.<串口名> flash
idf.py -p /dev/cu.<串口名> monitor
```

- 官方提醒：ESP-IDF 编译系统不支持路径中带空格。
- `hello_world` 用默认配置就能运行，可以跳过 `idf.py menuconfig`。
- 不写 `-p` 时，`idf.py` 会尝试自动找串口。
- `idf.py flash` 会先编译再烧录；也可以一次完成烧录和监视：`idf.py -p /dev/cu.<串口名> flash monitor`。
- 监视器里在启动日志之后会看到 `Hello world!`，然后每秒倒计时重启。退出按 `Ctrl+]`。
- 出厂示例 README 里的 `idf.py --preview set-target esp32s31` 带了 `--preview`；当前 latest 版入门文档写的是不带 `--preview` 的 `idf.py set-target esp32s31`。

（出处：ESP-IDF《在 Linux 或 macOS 上通过命令行构建项目》）

hello_world 的主文件 `main/hello_world_main.c` 是 C 语言，入口是 `app_main()`，开头就是：

```c
void app_main(void)
{
    printf("Hello world!\n");
    ...
}
```

---

## 6. 参考资料

### 6.1 本文引用的乐鑫官方资料

下表列出本文引用的乐鑫官方 BSP 头文件、出厂示例说明和 esp-sr 文档，以及对应的官方网址。

| 文件 | 内容 | 官方出处 |
| --- | --- | --- |
| `bsp_led.h` | BSP 的 LED 接口：注明是 WS2812 LED，提供 `bsp_led_init()`、`bsp_led_set_rgb()`、`bsp_led_clear()`。引脚 GPIO37 定义在 BSP 主头文件 `include/bsp/esp32_s31_korvo.h` 里。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `bsp_audio.h` | BSP 的音频接口（ES8389 编解码器）：初始化 I2S、创建扬声器和麦克风设备，默认 48 kHz、16 位、双声道。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `bsp_button.h` | BSP 的按键接口：四个 ADC 分压按键 VOLUP、VOLDOWN、MODE、SET。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `bsp_display.h` | BSP 的显示接口：LCD 800×480、RGB565（16 位）等参数。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `bsp_esp32_s31_korvo.c` | BSP 的实现源码，包括用 `led_strip` 在 `BSP_LED_WS2812` 上初始化 WS2812、音频、按键、显示和摄像头的初始化。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `bsp_idf_component.yml` | BSP 组件的依赖清单：目标 `esp32s31`，要求 ESP-IDF `>=6.1.0`，依赖 `led_strip`、`esp_codec_dev`、`esp_video` 等。 | [官方 Korvo BSP 目录](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo) |
| `factory_README.md` | 出厂示例 factory_demo 的说明：LCD 和触摸、摄像头预览、录音回放、按键、WS2812 状态灯、USB HID、SD 卡，以及 `idf.py --preview set-target esp32s31` / `build` / `flash monitor` 命令。 | [官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo) |
| `fd_idf_component.yml` | 出厂示例的依赖清单，依赖本地 BSP `esp32_s31_korvo`，要求 ESP-IDF `>=6.1.0`。 | [官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo) |
| `fd_sdkconfig.defaults` | 出厂示例的默认配置：`CONFIG_IDF_TARGET="esp32s31"`，16MB flash，开启 PSRAM，摄像头 OV3660 / SC101 等。 | [官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo) |
| `fd_README.md` | 只有一行 “Add the exported UI files here.”，是出厂示例 UI 目录的占位说明。 | [官方出厂示例 factory_demo](https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo) |
| `esp-sr-README.md` | esp-sr 语音识别框架说明，支持目标里包含 ESP32-S31。 | [esp-sr 仓库](https://github.com/espressif/esp-sr) |
| `esp-sr-afe.md` | esp-sr 音频前端（AFE）文档，含 ESP32-S31 的性能数据。 | [esp-sr 仓库](https://github.com/espressif/esp-sr) |
| `esp-sr-CHANGELOG.md` | esp-sr 更新记录，其中有 “Support ESP32-S31”。 | [esp-sr 仓库](https://github.com/espressif/esp-sr) |
| `ad.json` | ESP Component Registry 上 `espressif/esp_lvgl_adapter` 组件的信息（JSON）。 | [ESP Component Registry：esp_lvgl_adapter](https://components.espressif.com/components/espressif/esp_lvgl_adapter) |

### 6.2 官方网址

- ESP32-S31-Korvo-1 V1.1 用户指南（中文）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 用户指南（英文）：https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s31/esp32-s31-korvo-1/user_guide.html
- ESP32-S31-Korvo-1 V1.1 原理图（PDF）：https://dl.espressif.com/schematics/esp32-s31-korvo-1-schematics.pdf
- ESP32-S3-LCD-EV-Board 用户指南（LCD 子板 SUB3）：https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-lcd-ev-board/user_guide.html
- ESP-IDF 与 ESP32-S31 创建串口连接：https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32s31/get-started/establish-serial-connection.html
- ESP-IDF 快速入门（ESP32-S31）：https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32s31/get-started/index.html
- ESP-IDF 在 macOS 上安装：https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32s31/get-started/macos-setup.html
- ESP-IDF 在 Linux 或 macOS 上通过命令行构建项目：https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32s31/get-started/linux-macos-start-project.html
- ESP-IDF 监视器：https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32s31/api-guides/tools/idf-monitor.html
- 出厂示例 factory_demo：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/factory_demo
- Korvo BSP 目录（含主头文件 `include/bsp/esp32_s31_korvo.h`，其中定义 `BSP_LED_WS2812 (GPIO_NUM_37)`）：https://github.com/espressif/esp-dev-kits/tree/master/examples/esp32-s31-korvo/examples/common_components/esp32_s31_korvo
- arduino-esp32 安装说明：https://docs.espressif.com/projects/arduino-esp32/en/latest/installing.html
- arduino-esp32 支持的芯片：https://docs.espressif.com/projects/arduino-esp32/en/latest/getting_started.html
- arduino-esp32 4.0.0 发布说明：https://github.com/espressif/arduino-esp32/releases/tag/4.0.0
- Arduino IDE 添加第三方开发板地址：https://support.arduino.cc/hc/en-us/articles/360016466340-Add-third-party-platforms-to-the-Boards-Manager-in-Arduino-IDE
- Arduino IDE 选择开发板和端口：https://support.arduino.cc/hc/en-us/articles/4406856349970-Select-board-and-port-in-Arduino-IDE
- Arduino IDE 2 上传程序：https://docs.arduino.cc/software/ide-v2/tutorials/getting-started/ide-v2-uploading-a-sketch
- Arduino IDE 2 串口监视器：https://docs.arduino.cc/software/ide-v2/tutorials/ide-v2-serial-monitor/
- arduino-cli 入门：https://arduino.github.io/arduino-cli/latest/getting-started/

---

## 7. 还不确定的地方

- 板子在这台 Mac 上实际显示的串口名：官方没写，要等插上后用 `ls /dev/cu.*` 确认。
- USB 转 UART 桥接芯片型号：用户指南没写，型号 CP2102N 来自官方原理图。
- Mac 这一侧用什么线：官方只写了“标准 A 型转 Type-C 型”，没讲 Mac 的 USB-C 口怎么接。
- LCD 子板的插接方向：官方只写了“连接至 LCD 子板连接器”，没有写方向细节。
- 只接 UART 口、不接 Power 口能不能正常工作：根据“UART 口可用作供电接口”推断可以，官方没有单独说明。
- 板子出厂时装的程序会打印什么日志：没有资料说明。
- Arduino 在这块板上的实际效果：arduino-esp32 4.0.0 支持 ESP32-S31 芯片，但没有 Korvo-1 板型，第 3 章的两个例子也没有编译或烧录到板子上验证过；`Serial` 是否确实从 UART 口输出、RGB 颜色顺序是否一致，都是推断。
- Arduino 下使用 Korvo-1 的双麦、扬声器、摄像头、LCD：没有找到官方说明。
- 这台 Mac 上没有装 Arduino IDE，也没有装 arduino-cli（2026-12-16 21:14 检查）。

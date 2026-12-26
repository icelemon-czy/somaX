# Soma Device ↔ Gateway Protocol (`v1`)

本目录定义 ESP32-S31-Korvo-1 设备端（`firmware/`）与独立 Mac 网关（`gateway/`）之间的通信协议规范，与 [`docs/03-protocol/板与网关通信协议.md`](../docs/03-protocol/板与网关通信协议.md) 保持完全一致。

## 1. 传输与发现

- **传输层**：局域网明文 WebSocket（D17，配对令牌认证），路径 `/ws`，默认端口 `8765`。
  - 文本帧（Text Frame）：UTF-8 JSON 控制与界面事件。
  - 二进制帧（Binary Frame）：带 14 字节小端帧头的 PCM16 原始音频帧。
- **局域网发现（mDNS，D7）**：
  - 服务类型：`_lulu._tcp`（域 `local.`）
  - TXT 记录：`ver=1`, `proto=lulu-ws-v1`, `path=/ws`, `pairing=1`

## 2. 二进制音频帧格式（14 字节小端帧头）

| 偏移 | 字段 | 类型 | 说明 |
| --- | --- | --- | --- |
| 0 | `magic` | `uint16 LE` | 固定 `0x5853`（线序 ASCII `"SX"`） |
| 2 | `ver` | `uint8` | 协议版本，当前为 `1` |
| 3 | `kind` | `uint8` | `1` = 上行音频（板→网关），`2` = 下行音频（网关→板），`3` = 提示音（网关→板） |
| 4 | `seq` | `uint32 LE` | 该方向单调递增帧序号 |
| 8 | `response_id_hash` | `uint32 LE` | 下行 `response_id` 的 FNV-1a 32-bit 哈希；上行填 `0` |
| 12 | `length` | `uint16 LE` | 紧随其后的 PCM16 负载字节数 |
| 14 | `payload` | `uint8[length]` | PCM16 Little-Endian 单声道原始采样 |

### 标准音频参数

| 方向 | `kind` | 采样率 | 声道 / 位深 | 帧长 | 每帧采样数 | 每帧负载字节数 |
| --- | --- | --- | --- | --- | --- | --- |
| 板→网关（上行） | `1` | 16 kHz | 1 ch / PCM16 LE | 20 ms | 320 | **640 B** |
| 网关→板（下行） | `2` | 24 kHz | 1 ch / PCM16 LE | 20 ms | 480 | **960 B** |
| 网关→板（提示音） | `3` | 24 kHz | 1 ch / PCM16 LE | 20 ms | 480 | **960 B**（尾帧可不足） |

## 3. JSON 消息总览

完整结构与枚举定义见 [`schema/messages.schema.json`](schema/messages.schema.json)，二进制帧定义见 [`schema/audio-frame.json`](schema/audio-frame.json)，逐条示例见 [`examples/messages.jsonl`](examples/messages.jsonl)。

- **板→网关**：`hello`, `pair.request`, `call.start`, `call.hangup`, `audio.mute`, `volume`, `barge_in`, `ui.dnd`, `camera.state`, `ping`, `pong`
- `camera.state` 由固件发送、网关校验，但没有写进 `schema/messages.schema.json`。
- **网关→板**：`hello_ack`, `pair.ack`, `device.control`, `audio.flush`, `cue`, `ui.state`, `ui.user_transcript`, `ui.assistant_caption`, `ui.task`, `ui.result`, `ui.stats`, `ui.error`, `ui.notice`, `ui.session`, `ui.mood`, `ping`, `pong`

### `ui.task` 状态枚举

`queued`（排队） | `running`（进行中） | `done`（已完成） | `failed`（失败） | `cancelled`（已取消） | `timeout`（超时） | `needs_user`（需在电脑处理）

`ui.result` 仍带口语化 `summary`。可选字段 `detail` 是给设备「任务」页显示的较长结果文字；没有 `detail` 时页面退回显示 `summary`。设备重连后，网关在 `hello_ack` 之后会重发最近几条 `ui.task`，以及已有结果的 `ui.result`，用来恢复任务页。

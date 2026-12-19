# somaX Mac Gateway (`gateway/`)

独立运行在 Mac 上的 somaX 主机端网关进程，负责：
- 通过 mDNS (`_somax._tcp`) 广播局域网服务并接受 Korvo-1 WebSocket 连接（`/ws`）
- 双向转发 16 kHz 上行 / 24 kHz 下行 PCM16 20 ms 音频帧（14 字节小端帧头）
- 持有到阿里云百炼 Qwen 实时语音的 WSS 连接（支持 `live` 与离线 `mock` 模式）
- 通过无头 `claude -p ... --output-format stream-json --verbose --permission-prompts none` 异步驱动 `/Users/zhiyongchen/Projects/somaxWorker`（单并发队列、`--resume` 持久化上下文、15 分钟超时、权限拒绝自动标记 `needs_user`）

## 快速开始

```bash
cd /Users/zhiyongchen/Projects/somaX/gateway
npm install
npm test
```

### 1. 离线 Mock 模式启动（无需百炼 API Key）

```bash
SOMAX_QWEN_MODE=mock SOMAX_MDNS_ENABLED=false SOMAX_CAFFEINATE=false npm run dev
```

另开终端运行本机模拟设备端客户端：

```bash
npm run mock-device -- --url ws://127.0.0.1:8765/ws --scripted
```

### 2. 真实百炼模式启动

先创建 `~/.config/somax/.env`（参考 `~/.config/somax/.env.example`），填入 `DASHSCOPE_API_KEY` 并执行 `chmod 600 ~/.config/somax/.env`，然后：

```bash
npm run dev
```

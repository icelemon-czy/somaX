# Soma Mac Gateway (`gateway/`)

独立运行在 Mac 上的 Soma 主机端网关进程，负责：
- 通过 mDNS (`_lulu._tcp`) 广播局域网服务并接受 Korvo-1 WebSocket 连接（`/ws`）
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

## Camera / vision notes (Soma)

- Device UI camera toggle reports `camera.state` to the gateway so `control_camera status` matches the on-device preview.
- Appearance / "look at me" requests should use `see_camera` (works even if preview is off; the board can capture temporarily).
- While the preview is on, firmware skips 24fps JPEG clip decode and only converts full 640x480 frames when a snapshot is pending, to keep the inline preview smoother.

## 其他模块

- **本地记忆中枢** `src/memory/`：见 [docs/02-gateway/本地记忆中枢.md](../docs/02-gateway/本地记忆中枢.md)。手动审校：`npm run memory:consolidate`。
- **唤醒词** `src/kws/`：调用 `scripts/kws-worker.py`，模型和关键词文件在 `~/.config/somax/kws-model/`。
- **主动陪伴** `src/proactive/`：主动语音默认关闭；沉默视觉陪伴默认开启，只发屏幕气泡。
- **视觉** `src/vision/`：处理板上拍照。
- **技能系统** `src/skills/`：实时会话工具的注册表，包括硬件热技能（`control_device` 可打开地图页）、Mac 电脑即时技能（`mac_app`、`mac_media`、`mac_info`、`mac_screen`）和 `~/.config/somax/skills/<slug>/SKILL.md` 冷技能（经 `run_skill` 执行）。查看：`GET /api/skills`；热重载：`POST /api/skills/reload`。见 [docs/02-gateway/技能系统.md](../docs/02-gateway/技能系统.md)。
- 健康检查：`GET http://127.0.0.1:8765/health`。


## 开机自启（macOS LaunchAgent）

独立标签 `io.somax.gateway`，**不会**安装或修改 `io.soma.gateway`。

```bash
./scripts/install-launch-agent.sh     # 写入 ~/Library/LaunchAgents/io.somax.gateway.plist 并 load
./scripts/uninstall-launch-agent.sh   # 仅移除该 LaunchAgent
```

包装脚本在 `8765` 已被占用时以退出码 0 结束，配合 `KeepAlive.SuccessfulExit=false`，避免与手动启动的网关抢端口；下次登录/重启且端口空闲时再拉起。日志：`~/.config/somax/logs/gateway-launchd.log` 与 `/tmp/somax-gateway-live.log`。

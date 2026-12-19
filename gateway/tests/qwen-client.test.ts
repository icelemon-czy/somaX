import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer, type WebSocket } from "ws";
import { LiveQwenRealtimeClient } from "../src/qwen/client.js";

describe("LiveQwenRealtimeClient over local mock WSS", () => {
  it("authenticates, configures session, streams audio/captions/tools, cancels, and reconnects", async () => {
    const received: Array<Record<string, unknown>> = [];
    let authHeader = "";
    let queryModel = "";
    let connCount = 0;

    const wss = new WebSocketServer({ port: 0 });
    const addr = wss.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    wss.on("connection", (ws: WebSocket, req) => {
      connCount++;
      authHeader = String(req.headers.authorization ?? "");
      const u = new URL(req.url ?? "/", "http://localhost");
      queryModel = u.searchParams.get("model") ?? "";

      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        received.push(msg);

        if (msg.type === "input_audio_buffer.append") {
          ws.send(JSON.stringify({ type: "input_audio_buffer.speech_started" }));
          ws.send(
            JSON.stringify({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "item_1",
              transcript: "你好"
            })
          );
          ws.send(JSON.stringify({ type: "response.created", response: { id: "resp_1" } }));
          ws.send(
            JSON.stringify({
              type: "response.audio.delta",
              response_id: "resp_1",
              delta: Buffer.alloc(960, 1).toString("base64")
            })
          );
          ws.send(
            JSON.stringify({
              type: "response.audio_transcript.delta",
              response_id: "resp_1",
              delta: "你好呀"
            })
          );
          ws.send(
            JSON.stringify({
              type: "response.function_call_arguments.done",
              call_id: "call_1",
              name: "dispatch_worker_task",
              arguments: JSON.stringify({ task: "查日志" })
            })
          );
          ws.send(JSON.stringify({ type: "response.done", response: { id: "resp_1" } }));
        }
      });

      // Drop first connection after short delay if requested via custom test trigger
      if (connCount === 1) {
        setTimeout(() => {
          ws.close(1011, "simulated_drop");
        }, 120);
      }
    });

    const client = new LiveQwenRealtimeClient({
      url: `ws://127.0.0.1:${port}/api-ws/v1/realtime`,
      apiKey: "test-key-123",
      model: "qwen-audio-3.0-realtime-plus",
      voice: "longanqian",
      reconnectBaseDelayMs: 30
    });

    let gotAudio = 0;
    let gotCaption = "";
    let gotTool = "";
    let reconnected = false;

    client.on("audioDelta", (_id, pcm) => {
      gotAudio += pcm.length;
    });
    client.on("captionDelta", (_id, delta) => {
      gotCaption += delta;
    });
    client.on("toolCall", (c) => {
      gotTool = c.name;
      client.sendToolOutput(c.callId, { ok: true, task_id: "t#1" });
    });
    client.on("connected", () => {
      if (connCount >= 2) reconnected = true;
    });

    await client.connect();
    client.sendAudio16k(Buffer.alloc(640, 2));
    client.cancelResponse("resp_1");

    // Wait for reconnect after simulated drop
    await new Promise((r) => setTimeout(r, 260));

    assert.equal(authHeader, "Bearer test-key-123");
    assert.equal(queryModel, "qwen-audio-3.0-realtime-plus");
    assert.equal(gotAudio, 960);
    assert.equal(gotCaption, "你好呀");
    assert.equal(gotTool, "dispatch_worker_task");
    assert.ok(received.some((m) => m.type === "session.update"));
    assert.ok(received.some((m) => m.type === "response.cancel"));
    assert.ok(received.some((m) => m.type === "conversation.item.create"));
    assert.equal(reconnected, true);

    client.disconnect();
    await new Promise<void>((r) => wss.close(() => r()));
  });
});

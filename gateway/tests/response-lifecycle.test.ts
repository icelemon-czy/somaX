import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer, type WebSocket } from "ws";
import { LiveQwenRealtimeClient, LULU_QWEN_TOOLS } from "../src/qwen/client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withServer(
  onMessage: (ws: WebSocket, msg: Record<string, unknown>, received: Array<Record<string, unknown>>) => void,
  fn: (client: LiveQwenRealtimeClient, received: Array<Record<string, unknown>>, sock: () => WebSocket) => Promise<void>
) {
  const received: Array<Record<string, unknown>> = [];
  const wss = new WebSocketServer({ port: 0 });
  const addr = wss.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  let sock: WebSocket | null = null;
  wss.on("connection", (ws: WebSocket) => {
    sock = ws;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      received.push(msg);
      onMessage(ws, msg, received);
    });
  });
  const client = new LiveQwenRealtimeClient({
    url: "ws://127.0.0.1:" + port + "/realtime",
    apiKey: "k",
    model: "m",
    voice: "v"
  });
  await client.connect();
  try {
    await fn(client, received, () => sock!);
  } finally {
    client.disconnect();
    await new Promise<void>((r) => wss.close(() => r()));
  }
}

const creates = (r: Array<Record<string, unknown>>) => r.filter((m) => m.type === "response.create").length;

describe("Qwen response lifecycle: no concurrent response.create", () => {
  it("queues tool follow-up response.create until the tool-calling response is done", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      sock().send(JSON.stringify({ type: "response.created", response: { id: "r1" } }));
      await sleep(30);
      client.sendToolOutput("call_1", { ok: true });
      client.sendToolOutput("call_2", { ok: true });
      await sleep(40);
      assert.equal(creates(received), 0, "must not create while r1 is active");
      assert.equal(received.filter((m) => m.type === "conversation.item.create").length, 2);
      sock().send(JSON.stringify({ type: "response.done", response: { id: "r1" } }));
      await sleep(40);
      assert.equal(creates(received), 1, "exactly one follow-up after r1 done");
    });
  });

  it("does not clear active state on cancel; waits for cancelled response.done", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      sock().send(JSON.stringify({ type: "response.created", response: { id: "r1" } }));
      await sleep(30);
      client.cancelResponse("r1");
      client.injectBackgroundResult("t#1", "结果");
      await sleep(40);
      assert.ok(received.some((m) => m.type === "response.cancel"));
      assert.equal(creates(received), 0);
      sock().send(JSON.stringify({ type: "response.done", response: { id: "r1", status: "cancelled" } }));
      await sleep(40);
      assert.equal(creates(received), 1);
      const kinds: string[] = [];
      client.on("responseCreated", (_id, kind) => kinds.push(kind));
      sock().send(JSON.stringify({ type: "response.created", response: { id: "r2" } }));
      await sleep(30);
      assert.deepEqual(kinds, ["result"]);
    });
  });

  it("waits for the server-VAD response after speech_stopped before creating", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      sock().send(JSON.stringify({ type: "input_audio_buffer.speech_started" }));
      sock().send(JSON.stringify({ type: "input_audio_buffer.speech_stopped" }));
      await sleep(30);
      client.injectBackgroundResult("t#2", "结果");
      await sleep(40);
      assert.equal(creates(received), 0, "VAD response is expected");
      sock().send(JSON.stringify({ type: "response.created", response: { id: "v1" } }));
      await sleep(20);
      assert.equal(creates(received), 0);
      sock().send(JSON.stringify({ type: "response.done", response: { id: "v1" } }));
      await sleep(40);
      assert.equal(creates(received), 1, "announcement after VAD response finished");
    });
  });

  it("serializes two client creates: second waits for the first created+done", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      client.sendToolOutput("c1", { ok: true });
      client.injectBackgroundResult("t#3", "结果");
      await sleep(40);
      assert.equal(creates(received), 1);
      sock().send(JSON.stringify({ type: "response.created", response: { id: "a" } }));
      await sleep(20);
      sock().send(JSON.stringify({ type: "response.done", response: { id: "a" } }));
      await sleep(40);
      assert.equal(creates(received), 2);
    });
  });

  it("swallows 'Cannot create response while another...' and retries after that response ends", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      const errors: string[] = [];
      client.on("error", (_c, m) => errors.push(m));
      // Server has a response we did not observe yet.
      client.sendToolOutput("c1", { ok: true });
      await sleep(30);
      assert.equal(creates(received), 1);
      sock().send(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", code: "invalid_value", message: "Cannot create response while another response is in progress." }
        })
      );
      await sleep(30);
      assert.deepEqual(errors, [], "recoverable race must not surface");
      sock().send(JSON.stringify({ type: "response.done", response: { id: "srv" } }));
      await sleep(40);
      assert.equal(creates(received), 2, "retried after in-progress response finished");
    });
  });

  it("end_conversation style tool output can skip response.create", async () => {
    await withServer(() => {}, async (client, received, sock) => {
      sock().send(JSON.stringify({ type: "response.created", response: { id: "bye" } }));
      await sleep(20);
      client.sendToolOutput("c_end", { ok: true }, { createResponse: false });
      sock().send(JSON.stringify({ type: "response.done", response: { id: "bye" } }));
      await sleep(40);
      assert.equal(creates(received), 0);
    });
  });

  it("delegates online queries to the worker (no gateway weather/time tools)", () => {
    const names = LULU_QWEN_TOOLS.map((t) => t.name);
    assert.ok(names.includes("dispatch_worker_task"));
    assert.ok(!names.includes("get_weather"));
    assert.ok(!names.includes("get_current_time"));
  });
});

import readline from "node:readline";
import WebSocket from "ws";
import { loadConfig } from "../src/config.js";
import {
  AudioFrameKind,
  UPLINK_FRAME_BYTES,
  decodeAudioFrame,
  encodeAudioFrame
} from "../src/protocol/audio-frame.js";

function parseArgs(): { url: string; token: string; scripted: boolean } {
  const args = process.argv.slice(2);
  const cfg = loadConfig();
  let url = `ws://127.0.0.1:${cfg.port}/ws`;
  let token = cfg.pairingToken;
  let scripted = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--url" && args[i + 1]) url = args[++i];
    else if (args[i] === "--token" && args[i + 1]) token = args[++i];
    else if (args[i] === "--scripted") scripted = true;
  }
  return { url, token, scripted };
}

function makeToneFrame16k(freqHz: number): Buffer {
  const buf = Buffer.alloc(UPLINK_FRAME_BYTES);
  for (let i = 0; i < buf.length / 2; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * freqHz * i) / 16000) * 6000);
    buf.writeInt16LE(val, i * 2);
  }
  return buf;
}

async function main(): Promise<void> {
  const { url, token, scripted } = parseArgs();
  console.log(`[mock-device] Connecting to ${url}...`);

  const ws = new WebSocket(url);
  let uplinkSeq = 0;
  let downlinkFrames = 0;
  let cueFrames = 0;

  const sendJson = (obj: Record<string, unknown>) => {
    ws.send(JSON.stringify(obj));
  };

  const sendUplinkBurst = () => {
    for (let i = 0; i < 4; i++) {
      ws.send(
        encodeAudioFrame({
          kind: AudioFrameKind.Uplink,
          seq: ++uplinkSeq,
          payload: makeToneFrame16k(440)
        }),
        { binary: true }
      );
    }
    // Trailing silence frame to trigger mock VAD stop
    ws.send(
      encodeAudioFrame({
        kind: AudioFrameKind.Uplink,
        seq: ++uplinkSeq,
        payload: Buffer.alloc(UPLINK_FRAME_BYTES)
      }),
      { binary: true }
    );
  };

  ws.on("open", () => {
    console.log("[mock-device] Connected. Sending hello...");
    sendJson({
      type: "hello",
      protocol_version: 1,
      firmware_version: "mock-0.1.0",
      device_id: "mac-mock-korvo1",
      token,
      capabilities: {
        screen_width: 800,
        screen_height: 480,
        aec: true,
        local_vad: true,
        speaker: false
      }
    });

    if (scripted) {
      setTimeout(() => sendJson({ type: "call.start", source: "cli" }), 100);
      setTimeout(() => sendUplinkBurst(), 300);
      setTimeout(() => sendJson({ type: "barge_in", source: "local_vad" }), 420);
      setTimeout(
        () => sendJson({ type: "debug.say", text: "帮我查一下当前目录有哪些文件" }),
        550
      );
      setTimeout(() => {
        sendJson({ type: "call.hangup", reason: "scripted_done" });
      }, 1800);
      setTimeout(() => {
        console.log(
          `[mock-device] Scripted run complete. downlinkFrames=${downlinkFrames}, cueFrames=${cueFrames}`
        );
        ws.close();
      }, 2100);
    }
  });

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      const frame = decodeAudioFrame(
        Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
      );
      if (frame.kind === AudioFrameKind.Downlink) downlinkFrames++;
      if (frame.kind === AudioFrameKind.Cue) cueFrames++;
      return;
    }
    console.log(`[<- gateway] ${data.toString("utf8")}`);
  });

  ws.on("close", () => {
    console.log("[mock-device] Disconnected.");
    process.exit(0);
  });

  if (!scripted) {
    console.log(
      "Commands: /start | /audio | /say <text> | /barge | /mute | /unmute | /ping | /hangup | /quit"
    );
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on("line", (line) => {
      const s = line.trim();
      if (!s) return;
      if (s === "/start") sendJson({ type: "call.start", source: "cli" });
      else if (s === "/audio") sendUplinkBurst();
      else if (s.startsWith("/say ")) sendJson({ type: "debug.say", text: s.slice(5) });
      else if (s === "/barge") sendJson({ type: "barge_in", source: "local_vad" });
      else if (s === "/mute") sendJson({ type: "audio.mute", muted: true });
      else if (s === "/unmute") sendJson({ type: "audio.mute", muted: false });
      else if (s === "/ping") sendJson({ type: "ping", ts: Date.now() });
      else if (s === "/hangup") sendJson({ type: "call.hangup", reason: "user" });
      else if (s === "/quit") ws.close();
      else console.log("Unknown command:", s);
    });
  }
}

main().catch((err) => {
  console.error("[mock-device] Error:", err);
  process.exit(1);
});

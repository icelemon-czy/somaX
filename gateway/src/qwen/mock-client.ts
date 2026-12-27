import { EventEmitter } from "node:events";
import { DISPATCH_SPOKEN, humanizeMechanicsText } from "./persona.js";
import type { CaptionKind } from "../protocol/types.js";
import { DOWNLINK_FRAME_BYTES } from "../protocol/audio-frame.js";
import type { IQwenRealtimeClient, QwenClientEvents } from "./client.js";

export class MockQwenRealtimeClient
  extends EventEmitter<QwenClientEvents>
  implements IQwenRealtimeClient
{
  private connected = false;
  private respSeq = 0;
  private itemSeq = 0;
  private callSeq = 0;
  private uplinkBytes = 0;
  private speaking = false;
  private activeResponseId: string | null = null;
  private cancelledResponses = new Set<string>();
  private timers = new Set<NodeJS.Timeout>();
  private getExtraInstructions: (() => string) | null = null;
  private lastInstructions = "";

  isConnected(): boolean {
    return this.connected;
  }
  setExtraInstructionsGetter(fn: () => string): void {
    this.getExtraInstructions = fn;
  }

  refreshSessionInstructions(): void {
    const extra = (this.getExtraInstructions?.() ?? "").trim();
    this.lastInstructions = extra ? "MOCK_BASE\n\n" + extra : "MOCK_BASE";
  }

  getLastInstructions(): string {
    return this.lastInstructions;
  }


  async connect(): Promise<void> {
    this.connected = true;
    this.refreshSessionInstructions();
    this.emit("connected");
  }

  disconnect(): void {
    this.connected = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.activeResponseId = null;
    this.emit("disconnected", "mock_disconnect");
  }

  sendAudio16k(pcm16k: Buffer): void {
    if (!this.connected) return;
    // Detect non-silent energy in incoming PCM16
    let peak = 0;
    for (let i = 0; i + 1 < pcm16k.length; i += 2) {
      const v = Math.abs(pcm16k.readInt16LE(i));
      if (v > peak) peak = v;
    }
    if (peak > 400) {
      if (!this.speaking) {
        this.speaking = true;
        this.emit("speechStarted");
      }
      this.uplinkBytes += pcm16k.length;
    } else if (this.speaking && this.uplinkBytes >= 640 * 3) {
      this.speaking = false;
      this.uplinkBytes = 0;
      this.emit("speechStopped");
      this.handleUtterance("你好Soma，今天过得怎么样");
    }
  }

  sendSimulatedUserText(text: string): void {
    if (!this.connected) return;
    this.emit("speechStarted");
    this.schedule(10, () => {
      this.emit("speechStopped");
      this.handleUtterance(text);
    });
  }

  cancelResponse(responseId?: string): void {
    const target = responseId ?? this.activeResponseId;
    if (target) {
      this.cancelledResponses.add(target);
      if (this.activeResponseId === target) {
        this.activeResponseId = null;
      }
    }
  }

  sendToolOutput(callId: string, output: Record<string, unknown>, _opts?: { createResponse?: boolean }): void {
    if (!this.connected) return;
    const msg =
      typeof output.spoken === "string"
        ? output.spoken
        : output.ok === false
          ? `操作没有成功：${String(output.reason ?? "未知原因")}`
          : DISPATCH_SPOKEN;
    this.streamReply(msg, "chat");
  }

  injectBackgroundResult(taskId: string, summary: string): void {
    if (!this.connected) return;
    this.streamReply(taskId === "proactive" ? summary : `我想好了：${humanizeMechanicsText(summary)}`, "result");
  }

  private handleUtterance(text: string): void {
    const itemId = `item_${++this.itemSeq}`;
    this.emit("userTranscript", itemId, text, true);

    if (/取消|别做了/.test(text)) {
      this.emit("toolCall", {
        callId: `call_${++this.callSeq}`,
        name: "cancel_worker_task",
        argumentsJson: JSON.stringify({})
      });
      return;
    }

    if (/进度|做到哪|状态/.test(text)) {
      this.emit("toolCall", {
        callId: `call_${++this.callSeq}`,
        name: "get_task_status",
        argumentsJson: JSON.stringify({})
      });
      return;
    }

    if (/帮我|派活|查一下|看一下|整理|分析|测试/.test(text)) {
      this.emit("toolCall", {
        callId: `call_${++this.callSeq}`,
        name: "dispatch_worker_task",
        argumentsJson: JSON.stringify({ task: text })
      });
      return;
    }

    this.streamReply(`我听到了，你说的是：${text}`, "chat");
  }

  private streamReply(fullText: string, kind: CaptionKind): void {
    const responseId = `resp_${++this.respSeq}`;
    this.activeResponseId = responseId;
    this.emit("responseCreated", responseId, kind);

    const chunks = fullText.match(/.{1,6}/g) ?? [fullText];
    chunks.forEach((chunk, idx) => {
      this.schedule(15 * (idx + 1), () => {
        if (!this.connected || this.cancelledResponses.has(responseId)) return;
        this.emit("captionDelta", responseId, chunk, kind);
        // Generate two 20ms 24kHz PCM16 frames (2 * 960 B) per caption chunk
        const pcm = Buffer.alloc(DOWNLINK_FRAME_BYTES * 2);
        for (let s = 0; s < pcm.length / 2; s++) {
          const val = Math.round(Math.sin((2 * Math.PI * 440 * s) / 24000) * 2000);
          pcm.writeInt16LE(val, s * 2);
        }
        this.emit("audioDelta", responseId, pcm);

        if (idx === chunks.length - 1) {
          this.schedule(15, () => {
            if (!this.connected || this.cancelledResponses.has(responseId)) return;
            if (this.activeResponseId === responseId) {
              this.activeResponseId = null;
            }
            this.emit("responseDone", responseId, kind);
          });
        }
      });
    });
  }

  private schedule(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }
}

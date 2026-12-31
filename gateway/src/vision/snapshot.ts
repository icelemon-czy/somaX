import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

export const SNAPSHOT_DIR =
  process.env.SOMAX_SNAPSHOT_DIR ?? path.join(os.homedir(), ".config/somax/snapshots");

export const DEFAULT_VISION_URL =
  "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions";
export const DEFAULT_VISION_MODEL = "qwen3.7-plus";

export const DEFAULT_VISION_QUESTION = "请用自然简洁的中文描述画面里你看到了什么";

/** Convert big-endian RGB565 pixels to a binary PPM (P6). */
export function rgb565beToPpm(data: Buffer, w: number, h: number): Buffer {
  const px = w * h;
  if (data.length < px * 2) {
    throw new Error("rgb565 buffer too small: " + data.length + " < " + px * 2);
  }
  const out = Buffer.alloc(px * 3);
  for (let i = 0; i < px; i++) {
    const v = (data[2 * i] << 8) | data[2 * i + 1];
    const r = (v >> 11) & 0x1f;
    const g = (v >> 5) & 0x3f;
    const b = v & 0x1f;
    out[3 * i] = (r << 3) | (r >> 2);
    out[3 * i + 1] = (g << 2) | (g >> 4);
    out[3 * i + 2] = (b << 3) | (b >> 2);
  }
  return Buffer.concat([Buffer.from("P6\n" + w + " " + h + "\n255\n", "ascii"), out]);
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (err) => (err ? reject(err) : resolve()));
  });
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  );
}

export interface SavedSnapshot {
  path: string;
  width: number;
  height: number;
  bytes: number;
  /** fraction of pixels that are non-black (0..1) */
  nonBlackRatio: number;
}

/** Save an RGB565BE (or already-JPEG) frame as a .jpg in the snapshot dir. */
export async function saveSnapshotJpeg(
  data: Buffer,
  opts: { width: number; height: number; format: string; dir?: string }
): Promise<SavedSnapshot> {
  const dir = opts.dir ?? process.env.SOMAX_SNAPSHOT_DIR ?? SNAPSHOT_DIR;
  fs.mkdirSync(dir, { recursive: true });
  let base = path.join(dir, "snap-" + stamp());
  let n = 1;
  while (fs.existsSync(base + ".jpg")) base = path.join(dir, "snap-" + stamp() + "-" + n++);
  const jpg = base + ".jpg";
  const fmt = opts.format.toLowerCase();
  let nonBlackRatio = 1;
  if (fmt === "jpeg" || fmt === "jpg") {
    fs.writeFileSync(jpg, data);
  } else if (fmt === "rgb565be" || fmt === "rgb565") {
    const ppm = rgb565beToPpm(data, opts.width, opts.height);
    let nz = 0;
    const off = ppm.length - opts.width * opts.height * 3;
    for (let i = 0; i < opts.width * opts.height; i++) {
      if (ppm[off + 3 * i] || ppm[off + 3 * i + 1] || ppm[off + 3 * i + 2]) nz++;
    }
    nonBlackRatio = nz / (opts.width * opts.height);
    const ppmPath = base + ".ppm";
    fs.writeFileSync(ppmPath, ppm);
    try {
      if (process.platform === "darwin" && fs.existsSync("/usr/bin/sips")) {
        await run("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "90", ppmPath, "--out", jpg]);
      } else {
        throw new Error("no JPEG encoder available (sips missing)");
      }
    } finally {
      fs.rmSync(ppmPath, { force: true });
    }
  } else {
    throw new Error("unsupported snapshot format: " + opts.format);
  }
  const st = fs.statSync(jpg);
  return { path: jpg, width: opts.width, height: opts.height, bytes: st.size, nonBlackRatio };
}

export interface VisionResult {
  ok: boolean;
  description?: string;
  model: string;
  latencyMs: number;
  error?: string;
}

export async function describeImage(
  jpegPath: string,
  question: string | undefined,
  opts: { apiKey: string; url?: string; model?: string; timeoutMs?: number; fetchImpl?: typeof fetch; system?: string; maxTokens?: number }
): Promise<VisionResult> {
  const model = opts.model ?? process.env.SOMAX_VISION_MODEL ?? DEFAULT_VISION_MODEL;
  const url = opts.url ?? process.env.SOMAX_VISION_URL ?? DEFAULT_VISION_URL;
  const t0 = Date.now();
  if (!opts.apiKey) return { ok: false, model, latencyMs: 0, error: "缺少 API Key" };
  const b64 = fs.readFileSync(jpegPath).toString("base64");
  const q = (question ?? "").trim() || DEFAULT_VISION_QUESTION;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 25_000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              opts.system ??
              "你是桌面陪伴助手 Soma 的眼睛。根据图片如实、简洁地用口语中文回答用户的问题，一般不超过三句话；看不清或无法判断时直接说明。"
          },
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: "data:image/jpeg;base64," + b64 } },
              { type: "text", text: q }
            ]
          }
        ],
        max_tokens: opts.maxTokens ?? 300
      }),
      signal: ctrl.signal
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 200);
      try {
        const j = JSON.parse(text) as { error?: { message?: string }; message?: string };
        msg = j.error?.message ?? j.message ?? msg;
      } catch { /* ignore */ }
      return { ok: false, model, latencyMs: Date.now() - t0, error: "HTTP " + res.status + ": " + msg };
    }
    const j = JSON.parse(text) as { choices?: Array<{ message?: { content?: unknown } }> };
    const c = j.choices?.[0]?.message?.content;
    const desc = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x as { text?: string }).text ?? "").join("") : "";
    if (!desc.trim()) return { ok: false, model, latencyMs: Date.now() - t0, error: "视觉模型没有返回内容" };
    return { ok: true, description: desc.trim(), model, latencyMs: Date.now() - t0 };
  } catch (e) {
    return { ok: false, model, latencyMs: Date.now() - t0, error: (e as Error).name === "AbortError" ? "视觉模型请求超时" : (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

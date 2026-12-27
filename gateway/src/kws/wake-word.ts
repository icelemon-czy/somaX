import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface WakeWordEvents {
  ready: [];
  wake: [keyword: string];
  error: [message: string];
}

export interface WakeWordDetectorOptions {
  enabled?: boolean;
  pythonPath?: string;
  scriptPath?: string;
  modelDir?: string;
  keywordsFile?: string;
  debounceMs?: number;
  log?: (msg: string) => void;
}

export class WakeWordDetector extends EventEmitter<WakeWordEvents> {
  private readonly enabled: boolean;
  private readonly pythonPath: string;
  private readonly scriptPath: string;
  private readonly modelDir: string;
  private readonly keywordsFile: string;
  private readonly debounceMs: number;
  private readonly log: (msg: string) => void;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private stopped = false;
  private stdoutBuf = "";
  private lastWakeAt = 0;
  private announcementGateUntil = 0;
  private announcementGatePending = false;

  constructor(opts?: WakeWordDetectorOptions) {
    super();
    const here = path.dirname(fileURLToPath(import.meta.url));
    const defaultScript = path.resolve(here, "../../scripts/kws-worker.py");
    const home = os.homedir();
    const defaultPython = path.join(home, ".config/somax/kws-venv/bin/python");
    const defaultModelDir = path.join(
      home,
      ".config/somax/kws-model/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20"
    );
    const defaultKeywords = path.join(home, ".config/somax/kws-model/soma-keywords-bi.txt");

    const envEnabled = (process.env.LULU_KWS_ENABLED ?? process.env.SOMAX_KWS_ENABLED);
    this.enabled =
      opts?.enabled ??
      (envEnabled !== undefined ? envEnabled !== "0" && envEnabled !== "false" : true);
    this.pythonPath = opts?.pythonPath ?? process.env.LULU_KWS_PYTHON ?? process.env.SOMAX_KWS_PYTHON ?? defaultPython;
    this.scriptPath = opts?.scriptPath ?? defaultScript;
    this.modelDir = opts?.modelDir ?? process.env.LULU_KWS_MODEL_DIR ?? process.env.SOMAX_KWS_MODEL_DIR ?? defaultModelDir;
    this.keywordsFile = opts?.keywordsFile ?? process.env.LULU_KWS_KEYWORDS_FILE ?? process.env.SOMAX_KWS_KEYWORDS_FILE ?? defaultKeywords;
    this.debounceMs = opts?.debounceMs ?? 3000;
    this.log = opts?.log ?? ((m) => console.log("[kws] " + m));
  }

  isReady(): boolean {
    return this.ready && this.proc !== null && !this.proc.killed;
  }

  start(): void {
    this.stopped = false;
    if (!this.enabled) {
      this.log("KWS disabled via config/env");
      return;
    }
    if (!fs.existsSync(this.pythonPath)) {
      this.log("KWS disabled: python venv not found at " + this.pythonPath);
      return;
    }
    if (!fs.existsSync(this.scriptPath)) {
      this.log("KWS disabled: worker script not found at " + this.scriptPath);
      return;
    }
    if (!fs.existsSync(this.modelDir) || !fs.existsSync(this.keywordsFile)) {
      this.log("KWS disabled: model or keywords file missing (" + this.modelDir + ")");
      return;
    }

    const child = spawn(this.pythonPath, ["-u", this.scriptPath], {
      env: {
        ...process.env,
        LULU_KWS_MODEL_DIR: this.modelDir,
        LULU_KWS_KEYWORDS_FILE: this.keywordsFile,
        SOMAX_KWS_MODEL_DIR: this.modelDir,
        SOMAX_KWS_KEYWORDS_FILE: this.keywordsFile,
        LULU_KWS_BI_MODEL_DIR: this.modelDir,
        LULU_KWS_BI_KEYWORDS_FILE: this.keywordsFile
      },
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.proc = child;
    this.stdoutBuf = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      let nl = this.stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.stdoutBuf.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const msg = chunk.trim();
      if (msg) this.log("worker stderr: " + msg);
    });

    child.on("error", (err) => {
      this.ready = false;
      this.log("worker spawn error: " + err.message);
      this.emit("error", err.message);
    });

    child.on("exit", (code, sig) => {
      this.ready = false;
      this.proc = null;
      if (!this.stopped) {
        this.log("worker exited unexpectedly (code=" + code + ", sig=" + sig + ")");
      }
    });
  }

  private handleLine(line: string): void {
    try {
      const obj = JSON.parse(line) as {
        ready?: boolean;
        wake?: boolean;
        keyword?: string;
        error?: string;
      };
      if (obj.ready) {
        this.ready = true;
        this.log("Sherpa-ONNX offline KWS worker ready (Soma / 你好 Soma / Hey Soma / Hello Soma / Hi Soma)");
        this.emit("ready");
        return;
      }
      if (obj.error) {
        this.ready = false;
        this.log("worker error: " + obj.error);
        this.emit("error", obj.error);
        return;
      }
      if (obj.wake && obj.keyword) {
        const now = Date.now();
        if (this.isAnnouncementGated(now)) {
          this.log("ignored wake detected during announcement playback");
          return;
        }
        if (now - this.lastWakeAt < this.debounceMs) return;
        this.lastWakeAt = now;
        this.emit("wake", obj.keyword);
      }
    } catch {
      this.log("worker output: " + line);
    }
  }

  /** Suppress wake detection while an announcement plays and shortly afterwards. */
  gateForAnnouncement(durationMs: number, tailMs = 1500): void {
    const until = Date.now() + Math.max(0, durationMs) + tailMs;
    this.announcementGateUntil = Math.max(this.announcementGateUntil, until);
    this.announcementGatePending = true;
  }

  /** Playback was cancelled: keep only the short echo tail. */
  endAnnouncementGate(tailMs = 1500): void {
    if (!this.announcementGatePending && this.announcementGateUntil === 0) return;
    this.announcementGateUntil = Date.now() + tailMs;
    this.announcementGatePending = true;
  }

  isAnnouncementGated(now = Date.now()): boolean {
    return now < this.announcementGateUntil;
  }

  /** Feed idle microphone audio, dropping it during announcements and flushing state afterwards. */
  feedIdlePcm16k(pcm: Buffer): void {
    if (this.isAnnouncementGated()) return;
    if (this.announcementGatePending) {
      this.announcementGatePending = false;
      this.announcementGateUntil = 0;
      // 1 second of 16 kHz mono PCM16 closes any partial utterance in the detector.
      this.feedPcm16k(Buffer.alloc(16000 * 2));
    }
    this.feedPcm16k(pcm);
  }

  feedPcm16k(pcm: Buffer): void {
    if (!this.ready || !this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    if (pcm.length === 0) return;
    if (this.proc.stdin.writableLength > 64000) return;
    try {
      this.proc.stdin.write(pcm);
    } catch {
      // ignore EPIPE during shutdown
    }
  }

  stop(): void {
    this.stopped = true;
    this.ready = false;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.stdin.end();
      } catch {
        // ignore
      }
      try {
        p.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }
}

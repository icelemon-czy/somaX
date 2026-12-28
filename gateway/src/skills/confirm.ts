export interface PendingConfirmation {
  key: string;
  description: string;
  createdAt: number;
  expiresAt: number;
}

export type ConfirmCheckResult =
  | { status: "approved" }
  | { status: "prompt"; spoken: string; expiresAt: number }
  | { status: "expired"; spoken: string };

export class ConfirmationManager {
  private readonly pending = new Map<string, PendingConfirmation>();
  private timeoutMs: number;
  private readonly now: () => number;

  constructor(opts?: { timeoutMs?: number; now?: () => number }) {
    this.timeoutMs = opts?.timeoutMs ?? 15_000;
    this.now = opts?.now ?? (() => Date.now());
  }

  setTimeoutMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 1_000) {
      this.timeoutMs = ms;
    }
  }

  getTimeoutMs(): number {
    return this.timeoutMs;
  }

  check(key: string, description: string, confirmed: boolean): ConfirmCheckResult {
    const t = this.now();
    const existing = this.pending.get(key);

    if (confirmed) {
      if (!existing) {
        return this.createPrompt(key, description, t);
      }
      this.pending.delete(key);
      if (t > existing.expiresAt) {
        return {
          status: "expired",
          spoken: "刚才确认" + description + "已经超时取消了，如果还需要的话请再说一次。"
        };
      }
      return { status: "approved" };
    }

    return this.createPrompt(key, description, t);
  }

  private createPrompt(key: string, description: string, t: number): ConfirmCheckResult {
    this.prune(t);
    const expiresAt = t + this.timeoutMs;
    this.pending.set(key, { key, description, createdAt: t, expiresAt });
    const sec = Math.max(1, Math.round(this.timeoutMs / 1000));
    return {
      status: "prompt",
      expiresAt,
      spoken: "确定要" + description + "吗？确认的话请在" + String(sec) + "秒内告诉我。"
    };
  }

  prune(nowMs = this.now()): void {
    for (const [k, v] of this.pending.entries()) {
      if (nowMs > v.expiresAt) {
        this.pending.delete(k);
      }
    }
  }

  hasPending(key?: string): boolean {
    this.prune();
    if (key) return this.pending.has(key);
    return this.pending.size > 0;
  }

  cancelAll(): void {
    this.pending.clear();
  }
}

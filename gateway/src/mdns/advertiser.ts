import { spawn, type ChildProcess } from "node:child_process";

export interface MdnsAdvertiserOptions {
  enabled: boolean;
  serviceName?: string;
  serviceType?: string;
  domain?: string;
  port: number;
  txt?: Record<string, string>;
}

/**
 * Publishes _lulu._tcp on macOS using the native /usr/bin/dns-sd tool.
 * Safe no-op when disabled or on non-macOS environments.
 */
export class MdnsAdvertiser {
  private proc: ChildProcess | null = null;
  private readonly opts: Required<MdnsAdvertiserOptions>;

  constructor(opts: MdnsAdvertiserOptions) {
    this.opts = {
      enabled: opts.enabled,
      serviceName: opts.serviceName ?? "Soma Gateway",
      serviceType: opts.serviceType ?? "_lulu._tcp",
      domain: opts.domain ?? "local",
      port: opts.port,
      txt: opts.txt ?? {
        ver: "1",
        proto: "lulu-ws-v1",
        path: "/ws",
        pairing: "1"
      }
    };
  }

  start(): boolean {
    if (!this.opts.enabled || this.proc) return false;
    const txtArgs = Object.entries(this.opts.txt).map(([k, v]) => `${k}=${v}`);
    const args = [
      "-R",
      this.opts.serviceName,
      this.opts.serviceType,
      this.opts.domain,
      String(this.opts.port),
      ...txtArgs
    ];
    try {
      this.proc = spawn("/usr/bin/dns-sd", args, {
        stdio: "ignore"
      });
      this.proc.on("error", () => {
        this.proc = null;
      });
      this.proc.on("exit", () => {
        this.proc = null;
      });
      return true;
    } catch {
      this.proc = null;
      return false;
    }
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }

  restart(): boolean {
    this.stop();
    return this.start();
  }

  isRunning(): boolean {
    return this.proc !== null;
  }
}

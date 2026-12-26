/**
 * Read-only command runner shared by the heartbeat sensors.
 *
 * Only a fixed allow-list of observation commands may run. Anything that could
 * write, control apps, change settings or touch git state is rejected before
 * the process is spawned. Commands are executed with execFile (no shell).
 */

import { execFile } from "node:child_process";

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
  /** Set when the command was refused by the allow-list. */
  refused?: boolean;
}

export type CommandRunner = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number; env?: Record<string, string> }
) => Promise<CommandResult>;

/** git sub-commands the sensors may use. Read-only, and only with these exact shapes. */
const GIT_READ_ONLY: Record<string, (rest: string[]) => boolean> = {
  branch: (rest) => rest.length === 1 && rest[0] === "--show-current",
  status: (rest) => rest.length === 1 && rest[0] === "--short",
  log: (rest) => rest.length === 2 && rest[0] === "-1" && rest[1].startsWith("--format=")
};

/**
 * Returns true only for commands that merely observe:
 * - git --no-optional-locks -C <repo> branch --show-current | status --short | log -1 --format=...
 * - ioreg -c IOHIDSystem
 * - lsappinfo front | lsappinfo info -only name <ASN:...>
 * - swift -e <script>   (used only for CGPreflight / window owner+title queries)
 * - screencapture -x -t jpg <file under the sensor temp dir>
 * - sips -Z <n> <file under the sensor temp dir>
 */
export function isReadOnlyCommand(cmd: string, args: string[], tempDirPrefix: string): boolean {
  const inTemp = (p: string | undefined) => !!p && !!tempDirPrefix && p.startsWith(tempDirPrefix);
  switch (cmd) {
    case "git": {
      if (args.length < 5) return false;
      if (args[0] !== "--no-optional-locks" || args[1] !== "-C" || !args[2] || args[2].startsWith("-")) return false;
      const sub = args[3];
      const check = GIT_READ_ONLY[sub];
      return !!check && check(args.slice(4));
    }
    case "ioreg":
      return args.length === 2 && args[0] === "-c" && args[1] === "IOHIDSystem";
    case "lsappinfo":
      if (args.length === 1 && args[0] === "front") return true;
      return args.length === 4 && args[0] === "info" && args[1] === "-only" && args[2] === "name" && /^ASN:/.test(args[3]);
    case "swift":
      return args.length === 2 && args[0] === "-e" && SWIFT_ALLOWED_SCRIPTS.has(args[1]);
    case "screencapture":
      return args.length === 4 && args[0] === "-x" && args[1] === "-t" && args[2] === "jpg" && inTemp(args[3]);
    case "sips":
      return (
        args.length === 5 && args[0] === "-Z" && /^\d+$/.test(args[1]) &&
        inTemp(args[2]) && args[3] === "--out" && inTemp(args[4])
      );
    default:
      return false;
  }
}

/** Scripts registered by the screen sensor; only these exact strings may be run with swift -e. */
export const SWIFT_ALLOWED_SCRIPTS = new Set<string>();

export function registerSwiftScript(src: string): string {
  SWIFT_ALLOWED_SCRIPTS.add(src);
  return src;
}

export function createReadOnlyRunner(tempDirPrefix: string): CommandRunner {
  return (cmd, args, opts) =>
    new Promise((resolve) => {
      if (!isReadOnlyCommand(cmd, args, tempDirPrefix)) {
        resolve({ ok: false, stdout: "", stderr: "refused: command is not on the read-only allow-list", code: null, refused: true });
        return;
      }
      execFile(
        cmd,
        args,
        {
          timeout: opts?.timeoutMs ?? 8000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", ...(opts?.env ?? {}) }
        },
        (err, stdout, stderr) => {
          const code = err ? ((err as NodeJS.ErrnoException & { code?: number | string }).code ?? null) : 0;
          resolve({
            ok: !err,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            code: typeof code === "number" ? code : err ? 1 : 0
          });
        }
      );
    });
}

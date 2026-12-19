export type ParsedWorkerEvent =
  | { kind: "init"; sessionId: string }
  | { kind: "progress"; text: string }
  | { kind: "permission_denied"; detail: string }
  | { kind: "result"; ok: boolean; text: string; sessionId?: string; permissionDenied: boolean };

const TOOL_LABELS: Record<string, string> = {
  Read: "正在查看文件内容",
  Glob: "正在查找相关文件",
  Grep: "正在搜索内容",
  WebSearch: "正在网上查资料",
  WebFetch: "正在阅读网页资料",
  Write: "正在整理输出结果",
  Edit: "正在更新工作文件",
  Bash: "正在运行命令检查",
  Task: "正在拆解子任务",
  Skill: "正在调用技能处理"
};

const PERMISSION_PATTERNS = [
  /permission\s+denied/i,
  /not\s+allowed/i,
  /requires\s+approval/i,
  /denied\s+by\s+(?:user|permission|policy|settings)/i,
  /auto-?denied/i,
  /\[NEEDS_USER\]/i,
  /权限.*拒绝/,
  /超出.*白名单/,
  /需要.*电脑.*确认/
];

/**
 * Removes raw file paths, code fences, and shell commands from progress text
 * so only spoken-friendly Chinese/text reaches the Korvo-1 screen.
 */
export function sanitizeSpokenText(raw: string, maxLen = 48): string {
  let s = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]+`/g, " ")
    .replace(/https?:\/\/\S+/g, "网页")
    .replace(/(?:~|\/Users|\/tmp|\/var|\/opt|\/etc)\/[\w./-]+/g, "文件")
    .replace(/\[NEEDS_USER\]\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > maxLen) {
    s = s.slice(0, maxLen - 1) + "…";
  }
  return s;
}

export function looksLikePermissionDenial(text: string): boolean {
  return PERMISSION_PATTERNS.some((re) => re.test(text));
}

export function parseStreamJsonLine(line: string): ParsedWorkerEvent[] {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return [];

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: ParsedWorkerEvent[] = [];
  const type = obj.type;

  if (type === "system") {
    if (obj.subtype === "init" && typeof obj.session_id === "string" && obj.session_id) {
      events.push({ kind: "init", sessionId: obj.session_id });
    }
    return events;
  }

  if (type === "assistant") {
    const msg = obj.message as Record<string, unknown> | undefined;
    const content = Array.isArray(msg?.content) ? msg.content : [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "tool_use" && typeof b.name === "string") {
        const label = TOOL_LABELS[b.name] ?? "正在处理中";
        events.push({ kind: "progress", text: label });
      } else if (b.type === "text" && typeof b.text === "string") {
        const rawText = b.text.trim();
        if (rawText) {
          if (looksLikePermissionDenial(rawText)) {
            events.push({
              kind: "permission_denied",
              detail: sanitizeSpokenText(rawText, 120) || "这项操作需要你在电脑上确认"
            });
          } else {
            const spoken = sanitizeSpokenText(rawText, 48);
            if (spoken) events.push({ kind: "progress", text: spoken });
          }
        }
      }
    }
    return events;
  }

  if (type === "user") {
    const msg = obj.message as Record<string, unknown> | undefined;
    const content = Array.isArray(msg?.content) ? msg.content : [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "tool_result") {
        const text =
          typeof b.content === "string"
            ? b.content
            : Array.isArray(b.content)
              ? b.content
                  .map((c) => (typeof c === "object" && c && "text" in c ? String((c as Record<string, unknown>).text) : ""))
                  .join(" ")
              : "";
        if (b.is_error && looksLikePermissionDenial(text)) {
          events.push({
            kind: "permission_denied",
            detail: "操作被安全白名单拒绝，需要你在电脑上处理"
          });
        }
      }
    }
    return events;
  }

  if (type === "result") {
    const sessionId = typeof obj.session_id === "string" ? obj.session_id : undefined;
    const isError = Boolean(obj.is_error) || obj.subtype === "error";
    const resultText = typeof obj.result === "string" ? obj.result.trim() : "";
    const denials = Array.isArray(obj.permission_denials) ? obj.permission_denials : [];
    const permissionDenied = denials.length > 0 || looksLikePermissionDenial(resultText);
    events.push({
      kind: "result",
      ok: !isError,
      text: resultText,
      sessionId,
      permissionDenied
    });
    return events;
  }

  return events;
}

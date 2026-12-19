import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseStreamJsonLine, sanitizeSpokenText } from "../src/worker/stream-parser.js";

describe("Claude Code stream-json parser", () => {
  it("parses system/init session_id and ignores thinking_tokens & ui_toast", () => {
    const init = parseStreamJsonLine(
      JSON.stringify({ type: "system", subtype: "init", session_id: "sid-1234" })
    );
    assert.deepEqual(init, [{ kind: "init", sessionId: "sid-1234" }]);

    assert.deepEqual(
      parseStreamJsonLine(JSON.stringify({ type: "system", subtype: "thinking_tokens", estimated_tokens: 12 })),
      []
    );
    assert.deepEqual(
      parseStreamJsonLine(JSON.stringify({ type: "system", subtype: "ui_toast", text: "ignored" })),
      []
    );
  });

  it("maps tool_use to spoken-friendly Chinese without leaking paths or commands", () => {
    const evs = parseStreamJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "Bash", input: { command: "git status /Users/zhiyongchen/secret" } },
            { type: "text", text: "正在检查 /Users/zhiyongchen/Projects/somaX/foo.ts 的测试日志" }
          ]
        }
      })
    );
    assert.equal(evs.length, 2);
    assert.deepEqual(evs[0], { kind: "progress", text: "正在运行命令检查" });
    assert.equal(evs[1].kind, "progress");
    if (evs[1].kind === "progress") {
      assert.ok(!evs[1].text.includes("/Users/zhiyongchen"));
    }
  });

  it("detects permission_denials in result and [NEEDS_USER] in assistant text", () => {
    const deniedResult = parseStreamJsonLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "sid-1234",
        permission_denials: [{ tool_name: "Bash" }],
        result: "需要你在电脑上确认推送操作"
      })
    );
    assert.equal(deniedResult.length, 1);
    assert.equal(deniedResult[0].kind, "result");
    if (deniedResult[0].kind === "result") {
      assert.equal(deniedResult[0].permissionDenied, true);
    }

    const marker = parseStreamJsonLine(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "[NEEDS_USER] 请在电脑上确认 git push" }] }
      })
    );
    assert.equal(marker[0].kind, "permission_denied");
  });

  it("sanitizes code blocks, URLs, and paths", () => {
    const cleaned = sanitizeSpokenText("结果在 `/Users/a/b.ts` 和 https://example.com/a", 60);
    assert.ok(!cleaned.includes("/Users/a"));
    assert.ok(!cleaned.includes("https://"));
  });
});

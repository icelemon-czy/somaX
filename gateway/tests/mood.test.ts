import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { moodFromTone, isLateHour } from "../src/protocol/mood.js";
import { LULU_SYSTEM_INSTRUCTIONS } from "../src/qwen/client.js";

describe("ui.mood tone classification", () => {
  it("maps tone to happy / curious / sleepy and leaves neutral unset", () => {
    assert.equal(moodFromTone("太好了，我今天很开心"), "happy");
    assert.equal(moodFromTone("你今天过得怎么样？"), "curious");
    assert.equal(moodFromTone("我有点困了"), "sleepy");
    assert.equal(moodFromTone("别担心，我陪你"), "comfort");
    assert.equal(moodFromTone("太棒了，搞定了"), "pleased");
    assert.equal(moodFromTone("把音量调到五十"), null);
    assert.equal(moodFromTone(""), null);
  });
  it("treats 22:00-06:59 as late", () => {
    assert.equal(isLateHour(23), true);
    assert.equal(isLateHour(3), true);
    assert.equal(isLateHour(7), false);
    assert.equal(isLateHour(18), false);
  });
  it("personality keeps the name Soma and the tool-routing rules", () => {
    assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("性格"));
    assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("称呼对方用「你」"));
    assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("噜噜"));
    assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("电话"));
    for (const tool of ["control_camera", "see_camera", "control_device", "dispatch_worker_task", "get_task_status", "cancel_worker_task", "end_conversation"]) {
      assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes(tool), tool);
    }
  });
});

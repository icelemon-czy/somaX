import type { SkillDefinition } from "../types.js";

export const sessionSkill: SkillDefinition = {
  id: "session",
  tier: "hot",
  risk: "safe_act",
  description: "结束当前语音对话并挂断",
  tools: [
    {
      type: "function",
      name: "end_conversation",
      description:
        "当用户说再见、拜拜、结束聊天、先聊到这、休息吧、闭麦、退下等明确要结束通话时调用。先简短告别一句再调用，调用后通话将自动结束。",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  ],
  execute(_toolName, _args, ctx) {
    ctx.endConversation();
    return {
      ok: true,
      spoken: "好的，有事再叫我。",
      createResponse: false
    };
  }
};

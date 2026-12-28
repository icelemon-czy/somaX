import {
  DISPATCH_SPOKEN,
  PERSONA_SPEAK_HINT,
  humanizeMechanicsText,
  spokenTaskStatus
} from "../../qwen/persona.js";
import { isColdSkillEnabled } from "../policy.js";
import type { SkillDefinition } from "../types.js";

export const workerBridgeSkill: SkillDefinition = {
  id: "worker-bridge",
  tier: "hot",
  risk: "read",
  description: "思考与查找入口（通用思考任务、进度查询、取消以及冷技能执行）",
  tools: [
    {
      type: "function",
      name: "dispatch_worker_task",
      description:
        "当你需要先想一想、查一查才能回答时调用（天气、时间、新闻、网上资料、查资料、读文件、分析日志、整理内容等）。调用后立即返回，你可以继续和用户说话，结果稍后会告诉你。调用后对用户只说「让我想想」「我想一下」「稍等，我琢磨一下」「我帮你查一下」这类第一人称的话，不要提后台、异步、worker 或系统。",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "清晰的任务描述（包含用户原话要点）" }
        },
        required: ["task"]
      }
    },
    {
      type: "function",
      name: "get_task_status",
      description:
        "看看你刚才在想、在查的事情进行到哪了。回答用户时用「我还在想呢」「我还在查，稍等一下」「我想好了」这类说法，不要提后台、worker 或任务编号。",
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "可选任务编号，不填则返回最新任务" }
        }
      }
    },
    {
      type: "function",
      name: "cancel_worker_task",
      description:
        "用户说别做了、别想了或取消时，停下你正在想、正在查的那件事。回答时自然地说「好，那我先不想了」，不要提后台或 worker。",
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "可选任务编号，不填则取消当前正在进行的任务" }
        }
      }
    },
    {
      type: "function",
      name: "run_skill",
      description:
        "当用户请求命中说明里的思考技能索引（如查天气、查项目代码或日志等）时调用。调用后立即返回，先用第一人称说「让我想想」「我帮你查一下」，想好后再告诉用户。",
      parameters: {
        type: "object",
        properties: {
          skill_id: { type: "string", description: "技能索引里的 skill_id，例如 weather" },
          input: { type: "string", description: "用户的具体需求或问题" },
          confirmed: {
            type: "boolean",
            description: "仅在之前提示需要确认且用户明确同意后才传 true"
          }
        },
        required: ["skill_id", "input"]
      }
    }
  ],
  execute(toolName, args, ctx) {
    if (toolName === "dispatch_worker_task") {
      const taskText = String(args.task ?? "").trim();
      if (!taskText) {
        return {
          ok: false,
          reason: "任务内容为空",
          spoken: "嗯？你想让我想什么呀？",
          hint: PERSONA_SPEAK_HINT
        };
      }
      const rec = ctx.enqueueWorkerTask(taskText);
      return {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        spoken: DISPATCH_SPOKEN,
        hint: PERSONA_SPEAK_HINT
      };
    }

    if (toolName === "get_task_status") {
      const id = typeof args.task_id === "string" && args.task_id ? args.task_id : undefined;
      const rec = ctx.getWorkerTask(id);
      if (!rec) {
        return {
          ok: true,
          has_task: false,
          spoken: "我现在没有在想什么事情呀。"
        };
      }
      return {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        progress: humanizeMechanicsText(rec.progress ?? ""),
        summary: humanizeMechanicsText(rec.summary ?? ""),
        spoken: spokenTaskStatus(rec.status, rec.summary),
        hint: PERSONA_SPEAK_HINT
      };
    }

    if (toolName === "cancel_worker_task") {
      const id = typeof args.task_id === "string" && args.task_id ? args.task_id : undefined;
      const result = ctx.cancelWorkerTask(id);
      return {
        ...result,
        spoken: result.ok ? "好，那我先不想了。" : "我现在没有在想什么事情呀。",
        hint: PERSONA_SPEAK_HINT
      };
    }

    if (toolName === "run_skill") {
      const skillId = String(args.skill_id ?? "").trim();
      const input = String(args.input ?? "").trim();
      if (!skillId) {
        return { ok: false, reason: "缺少 skill_id", spoken: "嗯？你想让我帮你查什么呀？" };
      }
      if (!input) {
        return { ok: false, reason: "缺少 input", spoken: "嗯？能再具体说一下你想查什么吗？" };
      }
      const cold = ctx.getColdSkill(skillId);
      if (!cold) {
        return {
          ok: false,
          reason: "未知技能：" + skillId,
          spoken: "这个我暂时还不会呢，要不要换个方式问我？"
        };
      }
      if (!isColdSkillEnabled(ctx.policy, cold.id)) {
        return {
          ok: false,
          reason: "技能已关闭：" + cold.id,
          spoken: "这个能力现在关着呢。"
        };
      }
      if (cold.risk === "confirm") {
        const confirmed = args.confirmed === true || args.confirmed === "true";
        const gate = ctx.confirm.check("cold:" + cold.id, cold.name, confirmed);
        if (gate.status !== "approved") {
          return {
            ok: false,
            needsConfirmation: gate.status === "prompt",
            expired: gate.status === "expired",
            spoken: gate.spoken
          };
        }
      }
      const prompt = [
        "请严格按照以下技能指南完成用户请求，并用简短自然的中文口语给出最终结果（不要念文件路径、代码或内部术语）：",
        "【技能：" + cold.name + "】",
        cold.body,
        "",
        "【用户请求】",
        input
      ].join("\n");
      const rec = ctx.enqueueWorkerTask(prompt);
      return {
        ok: true,
        skill_id: cold.id,
        task_id: rec.taskId,
        status: rec.status,
        spoken: DISPATCH_SPOKEN,
        hint: PERSONA_SPEAK_HINT
      };
    }

    return { ok: false, reason: "不支持的操作" };
  }
};

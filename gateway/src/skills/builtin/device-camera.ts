import type { SkillDefinition } from "../types.js";

export const deviceCameraSkill: SkillDefinition = {
  id: "device-camera",
  tier: "hot",
  risk: "safe_act",
  description: "控制 Korvo-1 板载摄像头开关、预览和拍照识别画面",
  tools: [
    {
      type: "function",
      name: "control_camera",
      description: "直接控制 Korvo-1 开发板上的摄像头开关与实时画面预览，或查询当前摄像头开关状态。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["on", "off", "status"],
            description: "on=打开摄像头并显示预览，off=关闭摄像头，status=查询当前是否开启"
          }
        },
        required: ["action"]
      }
    },
    {
      type: "function",
      name: "see_camera",
      description:
        "用 Korvo-1 板载摄像头拍一张实时照片/截图，保存到 Mac 本地，并分析画面内容来回答用户的问题（例如「看看这是什么」「帮我拍张照」「你看到了什么」「截图看看」「我长什么样子」「看看我」）。相机预览关闭时也可以调用：板子会临时打开摄像头拍照。",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "用户想从画面中知道什么，例如「这是什么」「桌上有几个杯子」；不填则描述画面"
          },
          keep_camera_on: {
            type: "boolean",
            description: "拍照后是否保持摄像头预览开启；用户要求打开相机看画面时为 true"
          }
        }
      }
    }
  ],
  async execute(toolName, args, ctx) {
    if (toolName === "control_camera") {
      const action = String(args.action ?? "").trim().toLowerCase();
      if (action === "on") {
        ctx.sendDeviceControl("camera_on");
        return { ok: true, camera: "on", spoken: "好的，相机已经打开了。" };
      }
      if (action === "off") {
        ctx.sendDeviceControl("camera_off");
        return { ok: true, camera: "off", spoken: "好的，相机已经关掉了。" };
      }
      if (action === "status") {
        const on = ctx.getDeviceState().cameraEnabled;
        return {
          ok: true,
          camera: on ? "on" : "off",
          spoken: on ? "相机现在是开着的。" : "相机现在是关着的。",
          hint: "如果用户要你看画面、描述外貌或拍照，请立刻调用 see_camera，不要只根据 status 猜测；相机预览关闭时 see_camera 仍可临时拍照。"
        };
      }
      return { ok: false, reason: "不支持的相机动作" };
    }

    if (toolName === "see_camera") {
      const question = typeof args.question === "string" ? args.question : undefined;
      const keep =
        args.keep_camera_on === true ||
        args.keep_camera_on === "true" ||
        ctx.getDeviceState().cameraEnabled;
      try {
        const out = await ctx.captureAndDescribe(question, keep);
        return { ok: Boolean(out.ok), ...out };
      } catch (e) {
        return { ok: false, reason: (e as Error).message, spoken: "抱歉，看图的时候出了点问题。" };
      }
    }

    return { ok: false, reason: "未知相机操作" };
  }
};

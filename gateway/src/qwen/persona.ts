/**
 * Human-like phrasing for anything the voice model or the Korvo-1 screen shows
 * about background worker tasks. Soma should sound like one person thinking or
 * looking things up, never like a system handing work to a "background" worker.
 * Internal logs, identifiers and the worker execution flow are untouched.
 */

/** Phrases that expose the background-worker mechanics to the user. */
export const MECHANICS_LEAK_PATTERN =
  /后台|交给|转交|派发|异步|worker|somaxworker|background|dispatch/i;

export function mentionsMechanics(text: string): boolean {
  return MECHANICS_LEAK_PATTERN.test(text || "");
}

/**
 * Rewrites worker-mechanics wording in text that may be spoken or shown on the
 * device (worker progress notes and result summaries come from the worker LLM
 * and can mention "后台任务" etc.). Plain "后台" (e.g. a backend service the
 * user asked about) is left alone.
 */
export function humanizeMechanicsText(text: string): string {
  if (!text) return text;
  return text
    .replace(/\s*[（(]\s*(?:soma\s*worker|somaxworker|worker)\s*[)）]/gi, "")
    .replace(
      /(?:已经|已|正在|正|会|将|要)?\s*(?:交给|转交|交由|派发(?:给)?|提交(?:给)?|发送(?:给)?|分配给)\s*(?:了)?\s*(?:后台(?:助手|任务)?|soma\s*worker|somaxworker|worker)(?:\s*(?:去|来)?\s*(?:处理|执行|完成|做))?\s*(?:了|中)?/gi,
      "我来想想"
    )
    .replace(/(?:soma\s*worker|somaxworker)/gi, "我")
    .replace(/\bbackground\s+worker\b/gi, "我")
    .replace(/\bworker\b/gi, "我")
    .replace(/后台助手/g, "我")
    .replace(/后台任务/g, "这件事")
    .replace(/后台(?:处理|执行|运行|工作)(?:中)?/g, "想")
    .replace(/(?:在)?后台(?:慢慢)?想/g, "在想")
    .replace(/异步(?:地)?(?:处理|执行|派发|任务)(?:中)?/g, "慢慢想");
}

/** Guidance appended to tool outputs and result notices the realtime model reads. */
export const PERSONA_SPEAK_HINT =
  "请像一个人自己在想、自己在查那样，用第一人称自然口语回应，例如「让我想想」「我想一下」「稍等，我琢磨一下」「我帮你查一下，想到就告诉你」；绝对不要对用户说「后台」「交给后台」「后台处理」「后台任务」「异步」「worker」「系统」之类的词。";

export const PERSONA_RESULT_HINT =
  "这是你刚才在想、在查的事情有了结果。请用第一人称简短口语告诉用户，例如「我想好了」「刚查到了」「我琢磨出来了」，不要念代码和路径，也不要说「后台」「后台任务」「异步」「worker」「系统」。";

export const DISPATCH_SPOKEN = "让我想想，想好了就告诉你。";

/** First-person spoken status for get_task_status, so no task ids or English states are read out. */
export function spokenTaskStatus(status: string, summary?: string): string {
  switch (status) {
    case "queued":
      return "稍等，我正在想呢，想好了就告诉你。";
    case "running":
      return "我还在想呢，想好了马上告诉你。";
    case "done": {
      const clean = humanizeMechanicsText((summary ?? "").trim());
      return clean ? "我想好了：" + clean : "我想好了。";
    }
    case "failed":
      return "这个我刚才没想出来，要不再问我一次？";
    case "timeout":
      return "我想了挺久还没想出来，要不再问我一次？";
    case "cancelled":
      return "那个我已经先停下不想了。";
    case "needs_user":
      return "这件事需要你在电脑上确认一下。";
    default:
      return "我还在想呢，稍等一下。";
  }
}

/**
 * Tone -> expression hint for the board (ui.mood).
 * Rule-based, no extra model call. Returns null when the tone is neutral,
 * so the board keeps its normal expression.
 */
export type LuluMood = "happy" | "curious" | "sleepy" | "comfort" | "pleased";

const COMFORT = ["难过", "伤心", "累了", "辛苦", "别担心", "我陪你", "抱抱", "压力", "烦"];
const PLEASED = ["太棒了", "真厉害", "完成了", "搞定了", "夸你", "谢谢你", "做得好", "真好"];
const SLEEPY = [
  "困", "好困", "累", "疲惫", "疲倦", "想睡", "睡觉", "晚安", "没睡好", "哈欠",
  "没精神", "好晚", "熬夜", "早点睡", "休息一下", "歇会儿"
];
const HAPPY = [
  "哈哈", "嘿嘿", "开心", "高兴", "太好了", "真棒", "好棒", "喜欢", "快乐", "谢谢",
  "感谢", "不错", "好耶", "耶", "成功", "恭喜", "真好", "棒极", "圣诞快乐", "嘻嘻",
  "太赞", "欢迎回来", "干得漂亮"
];
/**
 * Genuine curiosity / surprise / warm interest cues.
 * Plain neutral questions ending in "吗"/"呢"/"？" (e.g. "需要我帮你做什么吗？")
 * stay neutral (null) instead of falsely triggering curious.
 */
const CURIOUS = [
  "好奇", "真有意思", "好有意思", "有趣", "竟然", "居然", "原来如此", "哇", "咦",
  "哎呀", "真的吗", "真的假的", "怎么回事", "什么情况", "为什么", "为啥",
  "怎么样", "咋样", "猜猜", "难怪", "没想到", "奇怪", "神奇"
];

function hasAny(text: string, words: string[]): boolean {
  return words.some((w) => text.includes(w));
}

export function moodFromTone(text: string | undefined | null): LuluMood | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  if (hasAny(t, SLEEPY)) return "sleepy";
  if (hasAny(t, COMFORT)) return "comfort";
  if (hasAny(t, PLEASED)) return "pleased";
  if (hasAny(t, HAPPY)) return "happy";
  if (hasAny(t, CURIOUS)) return "curious";
  return null;
}

/** Late evening / night: 22:00-06:59 local time. Used by the board for tap reactions. */
export function isLateHour(hour: number): boolean {
  return hour >= 22 || hour < 7;
}

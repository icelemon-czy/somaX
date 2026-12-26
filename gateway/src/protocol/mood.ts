/**
 * Tone -> expression hint for the board (ui.mood).
 * Rule-based, no extra model call. Returns null when the tone is neutral,
 * so the board keeps its normal expression.
 */
export type LuluMood = "happy" | "curious" | "sleepy";

const SLEEPY = [
  "困", "累", "疲惫", "疲倦", "想睡", "睡觉", "晚安", "没睡好", "哈欠", "没精神", "好晚"
];
const HAPPY = [
  "哈哈", "嘿嘿", "开心", "高兴", "太好了", "真棒", "好棒", "喜欢", "快乐", "谢谢",
  "感谢", "不错", "好耶", "耶", "成功", "恭喜", "真好", "棒极", "圣诞快乐", "嘻嘻"
];
const CURIOUS = [
  "？", "?", "吗", "呢", "什么", "为什么", "怎么", "哪", "谁", "几", "多少", "是不是", "好奇"
];

function hasAny(text: string, words: string[]): boolean {
  return words.some((w) => text.includes(w));
}

export function moodFromTone(text: string | undefined | null): LuluMood | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  if (hasAny(t, SLEEPY)) return "sleepy";
  if (hasAny(t, HAPPY)) return "happy";
  if (hasAny(t, CURIOUS)) return "curious";
  return null;
}

/** Late evening / night: 22:00-06:59 local time. Used by the board for tap reactions. */
export function isLateHour(hour: number): boolean {
  return hour >= 22 || hour < 7;
}

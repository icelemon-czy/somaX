/** Rule-based silent visual companionship lines for Soma (screen/bubble only). */

export interface VisualLine {
  text: string;
  /** Stable id for tests / logging */
  id: string;
}

/**
 * Pick a gentle on-screen line for the local time of day / season.
 * Returns null when nothing fits (caller should skip).
 * Never meant to be spoken.
 */
export function pickVisualLine(now: Date): VisualLine | null {
  const h = now.getHours();
  const month = now.getMonth() + 1;
  const day = now.getDate();

  // Seasonal / festival (checked first)
  if (month === 12 && day === 25) {
    return { id: "festival-christmas", text: "圣诞快乐～Soma 陪你过圣诞" };
  }
  if (month === 1 && day === 1) {
    return { id: "festival-newyear", text: "新年快乐～新的一年也有我在" };
  }
  // Rough CNY window: late Jan – mid Feb; keep a soft generic line on Lunar-adjacent dates
  if ((month === 1 && day >= 20) || (month === 2 && day <= 15)) {
    if (h >= 8 && h < 22) {
      return { id: "festival-spring", text: "过年好～记得好好休息呀" };
    }
  }

  // Lunchtime sleepy
  if (h >= 11 && h < 14) {
    return { id: "lunch-sleepy", text: "午饭时间到了，记得吃饭呀～" };
  }
  // Afternoon stretch vibe (still silent)
  if (h >= 15 && h < 17) {
    return { id: "afternoon-soft", text: "下午啦，喝口水缓一缓～" };
  }
  // Evening tuck-in (visual OK before spoken quiet hours)
  if (h >= 21 && h < 24) {
    return { id: "evening-tuck", text: "夜深了，早点休息哦～" };
  }
  // Morning hello
  if (h >= 8 && h < 11) {
    return { id: "morning-hi", text: "早上好～今天也慢慢来" };
  }
  return null;
}

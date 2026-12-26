/** Presence helpers for brief camera looks (never leave the camera always on). */

/** Parse a short vision answer into present / absent / unknown. */
export function parsePresenceAnswer(text: string): boolean | null {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return null;

  // Normalize common short answers first
  if (t === "有" || t === "是" || t === "yes" || t === "y") return true;
  if (t === "没有" || t === "无" || t === "否" || t === "no" || t === "n") return false;

  // Explicit negatives
  if (/没有人|无人|没人|看不到人|未见人|nobody|no one|absent|no person/.test(t)) {
    return false;
  }
  if (/(^|[\s，,。])没有([^人]|$)/.test(t) && !/有人/.test(t)) {
    return false;
  }

  // Explicit positives
  if (/有人|有一个人|有个人|someone|person|present|是的|在的/.test(t)) return true;
  if (/^有[。.!！\s]/.test(t)) return true;

  return null;
}

export const PRESENCE_VISION_QUESTION =
  "书桌前画面里现在是否有人？只回答「有」或「没有」，不要解释。";

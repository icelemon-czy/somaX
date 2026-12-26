/** Shared types for Soma local memory hub. */

export type MemoryEventKind = "voice_turn" | "worker_result" | "vision_event" | "explicit_command";

export interface MemoryRawEvent {
  id: string;
  ts: string;
  kind: MemoryEventKind;
  callId?: string;
  role?: "user" | "assistant" | "system";
  text: string;
  meta?: Record<string, string>;
  processedAt?: string;
}

export interface TopicBullet {
  date: string;
  text: string;
}

export interface TopicDoc {
  name: string;
  active: TopicBullet[];
  history: TopicBullet[];
}

export interface ExtractedChange {
  dailyPoints?: string[];
  topicUpdates?: Record<string, string[]>;
  topicForget?: Record<string, string[]>;
  profilePatch?: string | null;
  proactiveFollowUps?: string[];
  notes?: string;
}

export interface MemoryHealthStatus {
  enabled: boolean;
  dir: string;
  profileChars: number;
  topicCount: number;
  dailyCount: number;
  inboxPending: number;
  lastExtractionAt: string | null;
  lastConsolidationAt: string | null;
  lastExtractionOk: boolean | null;
  llmProvider: string;
  llmModel: string;
  proactiveEnabled: boolean;
}

export interface ProactiveState {
  lastNudgeAt: string | null;
  ignoredStreak: number;
  cooldownUntil: string | null;
  pendingFollowUps: string[];
  history: Array<{ at: string; text: string; outcome: "spoken" | "ignored" | "acked" | "skipped" }>;
}

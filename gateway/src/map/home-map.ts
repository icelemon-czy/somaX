/**
 * Extensible home map fed by Wi-Fi CSI presence/motion telemetry.
 * Default layout: 书房 (study) bound to Korvo-1; 客厅 / 主卧 / 次卧 are
 * unassigned slots ready for future ESP32-S3 sensing nodes.
 */

export type CsiState = "calibrating" | "empty" | "still" | "moving";

export interface CsiStatusMessage {
  type: "csi.status";
  roomId: string;
  rssi: number;
  pktRate: number;
  motionScore: number;
  state: CsiState;
  active?: boolean;
}

export interface MapRoom {
  id: string;
  name: string;
  node: string | null;
  online: boolean;
  active: boolean;
  state: CsiState | "unassigned" | "offline";
  rssi: number | null;
  pktRate: number | null;
  motionScore: number | null;
  updatedAt: string | null;
  reports: number;
}

interface RoomSlot {
  id: string;
  name: string;
  node: string | null;
  last: CsiStatusMessage | null;
  lastAt: number;
  reports: number;
}

export const MAP_STALE_MS = 15000;

export type PresenceVerdict = "present" | "likely_away" | "unknown";

export interface CsiPresence {
  verdict: PresenceVerdict;
  samples: number;
  presentSamples: number;
  emptySamples: number;
  recentStates: CsiState[];
  summary: string;
}

export const CSI_PRESENCE_WINDOW_MS = 30_000;
const CSI_PRESENCE_MAX_SAMPLES = 40;

export class HomeMap {
  private csiHistory: Array<{ at: number; state: CsiState }> = [];
  private rooms: RoomSlot[] = [
    { id: "study", name: "书房", node: "Korvo-1", last: null, lastAt: 0, reports: 0 },
    { id: "living", name: "客厅", node: null, last: null, lastAt: 0, reports: 0 },
    { id: "master_bedroom", name: "主卧", node: null, last: null, lastAt: 0, reports: 0 },
    { id: "second_bedroom", name: "次卧", node: null, last: null, lastAt: 0, reports: 0 }
  ];
  private totalReports = 0;

  /** Record telemetry from a node. Unknown room ids create a new slot (extensible). */
  update(msg: CsiStatusMessage, node = "Korvo-1", now = Date.now()): void {
    let room = this.rooms.find((r) => r.id === msg.roomId);
    if (!room) {
      room = { id: msg.roomId, name: msg.roomId, node, last: null, lastAt: 0, reports: 0 };
      this.rooms.push(room);
    }
    if (!room.node) room.node = node;
    room.last = msg;
    room.lastAt = now;
    room.reports++;
    if (msg.roomId === "study" || node === "Korvo-1") {
      this.csiHistory.push({ at: now, state: msg.active === false ? "calibrating" : msg.state });
      this.csiHistory = this.csiHistory
        .filter((s) => now - s.at <= CSI_PRESENCE_WINDOW_MS)
        .slice(-CSI_PRESENCE_MAX_SAMPLES);
    }
    this.totalReports++;
  }

  /** Bind a node to a room (future ESP32-S3 nodes). */
  assignNode(roomId: string, node: string): void {
    const room = this.rooms.find((r) => r.id === roomId);
    if (room) room.node = node;
  }

  /** Smoothed presence from recent Korvo-1 CSI samples; a single flickering sample cannot decide it. */
  presence(deviceConnected = true, now = Date.now()): CsiPresence {
    const recent = deviceConnected
      ? this.csiHistory.filter((s) => now >= s.at && now - s.at <= CSI_PRESENCE_WINDOW_MS)
      : [];
    const latest = recent[recent.length - 1];
    const valid = recent.filter((s) => s.state !== "calibrating");
    const presentSamples = valid.filter((s) => s.state === "still" || s.state === "moving").length;
    const emptySamples = valid.filter((s) => s.state === "empty").length;
    let verdict: PresenceVerdict = "unknown";
    if (latest && now - latest.at <= MAP_STALE_MS && valid.length >= 3) {
      if (presentSamples / valid.length >= 0.7) verdict = "present";
      else if (emptySamples / valid.length >= 0.7) verdict = "likely_away";
    }
    const recentStates = recent.slice(-10).map((s) => s.state);
    const summary = valid.length
      ? `CSI 最近 ${valid.length} 次：有人 ${presentSamples} 次，无人 ${emptySamples} 次，判断=${verdict}`
      : "CSI：暂无有效数据，判断=unknown";
    return { verdict, samples: valid.length, presentSamples, emptySamples, recentStates, summary };
  }

  snapshot(deviceConnected: boolean, now = Date.now()) {
    const rooms: MapRoom[] = this.rooms.map((r) => {
      const fresh = r.last !== null && now - r.lastAt <= MAP_STALE_MS;
      const online = !!r.node && fresh && (r.node !== "Korvo-1" || deviceConnected);
      let state: MapRoom["state"];
      if (!r.node) state = "unassigned";
      else if (!online || !r.last) state = "offline";
      else state = r.last.state;
      return {
        id: r.id,
        name: r.name,
        node: r.node,
        online,
        active: online && r.last ? r.last.active !== false : false,
        state,
        rssi: r.last ? r.last.rssi : null,
        pktRate: r.last ? r.last.pktRate : null,
        motionScore: r.last ? r.last.motionScore : null,
        updatedAt: r.lastAt ? new Date(r.lastAt).toISOString() : null,
        reports: r.reports
      };
    });
    return { rooms, totalReports: this.totalReports, updatedAt: new Date(now).toISOString() };
  }
}

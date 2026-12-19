// Wire format for multiplayer: what the server would send to every client.
// Snapshot = battalion-level state (no soldiers); events = spawns, deaths, volleys.
// Not connected to any transport yet; used to measure the real traffic.
import type { Sim, SimEvent } from './sim';

const POS = 50; // positions quantized to 2cm in an int16 (map is +-300)
const MODES = ['idle', 'move', 'attack'] as const;
const STANCES = ['aggressive', 'hold', 'skirmish'] as const;
export const BAT_BYTES = 20;

export interface BattalionState {
  id: number; team: number; type: number; count: number; num: number;
  ax: number; az: number; ox: number; oz: number; facing: number; width: number;
  mode: string; stance: string; forming: boolean; melee: number;
}

/** Full state snapshot (sent a few times per second). */
export function encodeSnapshot(sim: Sim): ArrayBuffer {
  const bats = sim.batList;
  const blds = sim.buildings.filter((b) => b.alive);
  const size = 4 + 2 * 12 + 2 + bats.length * BAT_BYTES + 2 + blds.length * 6 + sim.villages.length * 2;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  let o = 0;
  v.setFloat32(o, sim.time, true); o += 4;
  for (const t of sim.teams) {
    v.setFloat32(o, t.gold, true); o += 4;
    v.setFloat32(o, t.income, true); o += 4;
    v.setUint32(o, (t.kills & 0xffffff) | (t.arms << 24), true); o += 4; // kills:24 | arms:8
  }
  v.setUint16(o, bats.length, true); o += 2;
  for (const b of bats) {
    v.setUint16(o, b.id, true);
    v.setUint8(o + 2, b.team | (b.type << 1) | ((b.forming ? 1 : 0) << 4));
    v.setUint16(o + 3, b.count, true);
    v.setUint16(o + 5, b.num, true);
    v.setInt16(o + 7, Math.round(b.ax * POS), true);
    v.setInt16(o + 9, Math.round(b.az * POS), true);
    v.setInt16(o + 11, Math.round(b.ox * POS), true);
    v.setInt16(o + 13, Math.round(b.oz * POS), true);
    v.setUint8(o + 15, Math.round(((Math.atan2(b.dx, b.dz) + Math.PI) / (2 * Math.PI)) * 255));
    v.setUint8(o + 16, Math.min(255, b.width));
    v.setUint8(o + 17, MODES.indexOf(b.mode) | (STANCES.indexOf(b.stance) << 2));
    v.setInt16(o + 18, b.melee, true);
    o += BAT_BYTES;
  }
  v.setUint16(o, blds.length, true); o += 2;
  for (const b of blds) {
    v.setUint16(o, b.id, true);
    v.setUint16(o + 2, Math.round((b.hp / b.maxHp) * 65535), true);
    v.setUint8(o + 4, Math.round(b.progress * 255));
    v.setUint8(o + 5, b.prodType + 1);
    o += 6;
  }
  for (const vl of sim.villages) {
    v.setInt8(o, Math.round(vl.capture * 127));
    v.setInt8(o + 1, vl.owner);
    o += 2;
  }
  return buf;
}

export function decodeBattalions(buf: ArrayBuffer): BattalionState[] {
  const v = new DataView(buf);
  let o = 4 + 2 * 12;
  const n = v.getUint16(o, true); o += 2;
  const out: BattalionState[] = [];
  for (let k = 0; k < n; k++) {
    const f = v.getUint8(o + 2), ms = v.getUint8(o + 17);
    const a = (v.getUint8(o + 15) / 255) * 2 * Math.PI - Math.PI;
    out.push({
      id: v.getUint16(o, true), team: f & 1, type: (f >> 1) & 7, forming: !!(f & 16),
      count: v.getUint16(o + 3, true), num: v.getUint16(o + 5, true),
      ax: v.getInt16(o + 7, true) / POS, az: v.getInt16(o + 9, true) / POS,
      ox: v.getInt16(o + 11, true) / POS, oz: v.getInt16(o + 13, true) / POS,
      facing: a, width: v.getUint8(o + 16), mode: MODES[ms & 3], stance: STANCES[(ms >> 2) & 3],
      melee: v.getInt16(o + 18, true),
    });
    o += BAT_BYTES;
  }
  return out;
}

/** Size of the events of one tick on the wire. */
export function eventBytes(events: SimEvent[]) {
  let n = 0;
  for (const e of events) {
    if (e.k === 'spawn') n += 1 + 2 + 1 + 4;
    else if (e.k === 'death') n += 1 + 2 + 1;
    else if (e.k === 'volley') n += 1 + 2 + 2 + 1 + 1;
    else if (e.k === 'arms') n += 1 + 1 + 1;
    else if (e.k === 'merge') n += 1 + 2 + 2 + 1;
    else if (e.k === 'upgrade') n += 1 + 1 + 1 + 1;
    else if (e.k === 'rank') n += 1 + 2 + 1;
    else n += 1 + 2;
  }
  return n;
}

/** Rolling estimate of server->client bytes per second. */
export class NetMeter {
  snapshotHz = 4;
  lastSnapshot = 0;
  private acc = 0;
  private windowStart = 0;
  bytesPerSec = 0;
  private snapTimer = 0;

  record(sim: Sim, events: SimEvent[], dt: number) {
    this.acc += eventBytes(events) + 28; // + per-packet UDP/IP header overhead per tick
    this.snapTimer -= dt;
    if (this.snapTimer <= 0) {
      this.snapTimer = 1 / this.snapshotHz;
      this.lastSnapshot = encodeSnapshot(sim).byteLength;
      this.acc += this.lastSnapshot;
    }
    if (sim.time - this.windowStart >= 1) {
      this.bytesPerSec = this.acc / (sim.time - this.windowStart);
      this.acc = 0;
      this.windowStart = sim.time;
    }
  }
}

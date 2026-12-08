import type { Profile, Speed } from './types';
import { clamp01 } from './profile';

/** x(f) = no_ballast + f * (max_ballast - no_ballast); a missing max means "same as no ballast". */
export function effectiveSpeed(s: Speed, f: number): number | null {
  if (s.no_ballast_kt === null) return null;
  const mx = s.max_ballast_kt === null ? s.no_ballast_kt : s.max_ballast_kt;
  return s.no_ballast_kt + clamp01(f) * (mx - s.no_ballast_kt);
}

/** Display-only lower edge when no measured stall IAS exists. With two or
 * more visible triggers, extend one median adjacent gap toward zero. */
export function visualLowerBound(triggers:readonly number[]):number {
  if(triggers.length<2)return 0;
  const gaps=triggers.slice(1).map((v,i)=>v-triggers[i]).filter(v=>v>0&&isFinite(v)).sort((a,b)=>a-b);
  if(!gaps.length)return 0;
  const m=Math.floor(gaps.length/2),median=gaps.length%2?gaps[m]:(gaps[m-1]+gaps[m])/2;
  return Math.max(0,triggers[0]-median);
}

/**
 * A stall IAS or display-only lower edge, shown transition IAS, and a nominal fixed visual extent.
 * Returns null if a required speed is missing or the sequence is not strictly ascending.
 */
export function effectiveBoundaries(p: Profile, f: number): number[] | null {
  const n = p.flaps.length;
  if (p.transitions.length !== Math.max(n - 1, 0)) return null;
  const specs: Speed[] = [];
  for (let k = 0; k < n - 1; k++) if (!p.transitions[k].exclude_from_display) specs.push(p.transitions[k]);
  if (p.vne === null || !isFinite(p.vne) || p.vne <= 0) return null;
  specs.push({ no_ballast_kt: p.vne, max_ballast_kt: null });
  const out: number[] = [];
  for (const s of specs) {
    const v = effectiveSpeed(s, f);
    if (v === null || !isFinite(v)) return null;
    out.push(v);
  }
  const stall = effectiveSpeed(p.vs_min, f);
  if (stall === null && p.vs_min.max_ballast_kt !== null) return null;
  if (stall !== null && !isFinite(stall)) return null;
  out.unshift(stall ?? visualLowerBound(out.slice(0, -1)));
  // The nominal TAS number is only a convenient fixed visual extent. It
  // must accommodate the complete IAS flap geometry, including the last band.
  const last = out.length - 1;
  if (out[last] <= out[last - 1]) {
    const previousGap = last >= 2 ? out[last - 1] - out[last - 2] : 0;
    out[last] = out[last - 1] + Math.max(4, previousGap);
  }
  for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) return null;
  return out;
}

/** Crop the full IAS bucket geometry to a live density-converted VNE limit.
 * Never retain a zero-width final bucket at an exact transition. */
export function dynamicBoundaries(full: number[], limit: number): number[] | null {
  if (!isFinite(limit) || limit <= full[0]) return null;
  return full.slice(0, -1).filter(v => v < limit).concat(limit);
}

/** A temporary display view; missing or non-monotonic hidden speeds remain grouped.
 * Never modify the stored profile, including its original excluded flags. */
export function revealHiddenTransitions(p: Profile): Profile {
  const transitions = p.transitions.map(t => ({ ...t }));
  const view = { ...p, transitions };
  for (const t of transitions) {
    if (!t.exclude_from_display || t.no_ballast_kt === null || !isFinite(t.no_ballast_kt) || t.no_ballast_kt <= 0 || (t.max_ballast_kt !== null && (!isFinite(t.max_ballast_kt) || t.max_ballast_kt <= 0))) continue;
    t.exclude_from_display = false;
    if (!effectiveBoundaries(view, 0) || !effectiveBoundaries(view, 1)) t.exclude_from_display = true;
  }
  return view;
}

/** Consecutive physical flap rows share a display band when their separating
 * transition is excluded. The simulator mapping is never changed. */
export function flapGroups(p:Profile): { labels:string[]; members:number[][] } {
  const members:number[][]=[];
  p.flaps.forEach((_row,i)=>{
    if(i===0||!p.transitions[i-1]?.exclude_from_display)members.push([]);
    members[members.length-1].push(i);
  });
  return {members,labels:members.map(group=>group.map(i=>p.flaps[i].label).join('-'))};
}

/** Number of bar columns: one per flap, or a single unsegmented column for N = 0. */
export function columnCount(n: number): number {
  return Math.max(n, 1);
}

/** Column edges as fractions of the bar width `[0 .. 1]`, length columns + 1. The bar is linear in speed. */
export function columnEdges(boundaries: number[]): number[] {
  const cols = boundaries.length - 1;
  if (cols <= 0) return [0, 1];
  const lo = boundaries[0];
  const total = boundaries[cols] - lo;
  const edges: number[] = [0];
  for (let i = 1; i < cols; i++) edges.push((boundaries[i] - lo) / total);
  edges.push(1);
  return edges;
}

export type MarkerRegion = 'below' | 'in' | 'above';

export interface MarkerPos {
  /** 0..1 along the bar (pinned to the ends when off-scale). */
  pos: number;
  region: MarkerRegion;
  /** Column containing the IAS (bucket i = flap i), or -1 when off-scale. */
  column: number;
}

/** Index of the bucket `[b[i], b[i+1])` containing the speed, or -1 when below or above the bar. */
export function bucketIndex(ias: number, boundaries: number[]): number {
  const cols = boundaries.length - 1;
  if (ias < boundaries[0] || ias > boundaries[cols]) return -1;
  for (let i = 0; i < cols; i++) {
    if (ias < boundaries[i + 1]) return i;
  }
  return cols - 1;
}

/** Piecewise-linear marker mapping: inside column i, linear between its two edges. */
export function mapMarker(ias: number, boundaries: number[], edges: number[]): MarkerPos {
  const cols = boundaries.length - 1;
  if (ias < boundaries[0]) return { pos: 0, region: 'below', column: -1 };
  if (ias > boundaries[cols]) return { pos: 1, region: 'above', column: -1 };
  const i = bucketIndex(ias, boundaries);
  const lo = boundaries[i];
  const hi = boundaries[i + 1];
  const frac = hi > lo ? (ias - lo) / (hi - lo) : 0;
  return { pos: edges[i] + frac * (edges[i + 1] - edges[i]), region: 'in', column: i };
}

export function tickLabels(boundaries: number[]): string[] {
  return boundaries.map((b) => String(Math.round(b)));
}

/** Native panel width in px: max(560, N * 64 + margins); 64 px per column keeps cells at 56 px with 8 px gaps. */
export function nativeWidth(n: number): number {
  const GUTTERS = 96 + 128 + 32;
  return Math.max(560, n * 64 + GUTTERS);
}

/** Averaging window for the AGL readout and bar: the sim refreshes the ground height in steps a few times a second. */
export const AGL_AVERAGE_MS = 1000;

/** Time-weighted mean over the last windowMs, where each reading holds until the next one arrives. */
export class RollingAverage {
  private points: Array<{ t: number; v: number }> = [];

  constructor(private readonly windowMs: number) {}

  reset(): void {
    this.points = [];
  }

  add(t: number, v: number): void {
    const last = this.points[this.points.length - 1];
    if (last && t <= last.t) {
      if (t === last.t) last.v = v;
      return;
    }
    this.points.push({ t, v });
  }

  value(now: number): number | null {
    const start = now - this.windowMs;
    while (this.points.length > 1 && this.points[1].t <= start) this.points.shift();
    const n = this.points.length;
    if (n === 0) return null;
    let sum = 0;
    let span = 0;
    for (let i = 0; i < n; i++) {
      const from = Math.max(this.points[i].t, start);
      const to = i + 1 < n ? Math.min(this.points[i + 1].t, now) : now;
      if (to > from) {
        sum += this.points[i].v * (to - from);
        span += to - from;
      }
    }
    return span > 0 ? sum / span : this.points[n - 1].v;
  }
}

/** Exponential smoothing step; tauMs <= 0 disables smoothing. */
export function smoothStep(prev: number | null, next: number, dtMs: number, tauMs: number): number {
  if (prev === null || tauMs <= 0 || dtMs <= 0) return next;
  const alpha = 1 - Math.exp(-dtMs / tauMs);
  return prev + (next - prev) * alpha;
}

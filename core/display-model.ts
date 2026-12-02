import type { Profile, ValidationResult } from './types';
import type { SimSample } from './sim';
import type { CurrentFlap } from './flapmap';
import { bucketIndex, columnEdges, effectiveBoundaries, flapGroups, mapMarker, type MarkerRegion } from './scale';
import { interpolationFraction, liveWeight, type WeightState } from './weight';
import { aglMarkLabels, aglMarkPositions, defaultAglScale, formatAgl, formatIas, formatTick, formatWind, speedUnit, windUnit, type AglScale, type HeightUnit, type SpeedUnit } from './units';

export type LinkState = 'waiting' | 'nodata' | 'paused' | 'live';

export const STALE_MS = 1500;
export const GROUND_SPEED_KT = 25;

export function deriveLink(sample: SimSample | null, lastRxMs: number, nowMs: number): LinkState {
  if (!sample || !sample.connected) return 'waiting';
  // This is a labelled snapshot, not an exemption from live telemetry freshness.
  if (sample.pauseSnapshot === true) return 'paused';
  if (nowMs - lastRxMs > STALE_MS) return 'nodata';
  if (!sample.inFlight) return 'paused';
  return 'live';
}

export interface CellModel {
  label: string;
  state: 'current' | 'other';
}

export interface FlapBadge {
  kind: 'unknown' | 'other' | 'manual' | 'mapped';
  text: string;
}

export interface DisplayModel {
  mode: 'none' | 'noflaps' | 'incomplete' | 'ok';
  link: LinkState;
  statusText: string | null;
  /** A held, explicitly paused ribbon: visual data is not live guidance. */
  frozen: boolean;
  frozenAlert?: 'LOW' | 'FAST' | null;
  /** Bar drawn (all speeds valid at the current ballast). */
  barVisible: boolean;
  boundaries: number[] | null;
  edges: number[] | null;
  /** Left edge of each flap cell. One column per flap, so this matches `edges`. */
  cellEdges: number[] | null;
  ticks: string[] | null;
  cells: CellModel[];
  iasText: string;
  weight: WeightState;
  /** Height above ground. The bar runs from Bottom to Top. */
  aglText: string;
  aglPos: number | null;
  /** Green while the height is from Low to High, inclusive. */
  aglInBand: boolean;
  /** Tick labels at Low, the middle of that band, and High, in the current height unit. */
  aglMarks: string[];
  /** Same ticks as fractions of the bar. Null hides a tick that falls outside Bottom–Top. */
  aglMarkPos: Array<number | null>;
  /** Ambient wind speed, shown on the left of the height bar. */
  windText: string;
  marker: { pos: number | null; region: MarkerRegion | null; greyed: boolean };
  alert: 'LOW' | 'FAST' | null;
  badge: FlapBadge | null;
  incompleteMessage: string | null;
  /** Row of the highlighted cell, or null. */
  currentRow: number | null;
  /** Simple guidance uses the same ordered profile buckets as the IAS marker. */
  simple: { current: string | null; suggestion: { label: string; direction: 'slower' | 'faster' } | null };
  recommendedRow:number|null;
}

export interface ModelInput {
  profile: Profile | null;
  validation: ValidationResult | null;
  sample: SimSample | null;
  link: LinkState;
  /** Stored manual fraction, used only when the loaded-weight anchors are incomplete. */
  manualBallast?: number;
  /** IAS after display smoothing (falls back to the raw sample when null). */
  ias: number | null;
  /** Height for the bar, after the same smoothing (falls back to the readout height when null). */
  aglFt?: number | null;
  /** Height for the readout (falls back to the raw sample when null). */
  aglReadFt?: number | null;
  flap: CurrentFlap;
  /** Display unit. The profile's working speeds are knots. */
  units?: SpeedUnit;
  windUnit?: import('./units').WindUnit;
  /** Merge label text only; physical groups and trigger geometry always stay intact. */
  groupHiddenFlapLabels?: boolean;
  /** Height unit for the AGL bar. */
  height?: HeightUnit;
  /** AGL bar ends and the green band, in feet. */
  agl?: AglScale;
}

const STATUS: Record<LinkState, string | null> = {
  waiting: 'Waiting for MSFS...',
  nodata: 'No data',
  paused: 'Paused or not in flight',
  live: null,
};

export function buildDisplayModel(inp: ModelInput): DisplayModel {
  const { profile, validation, sample, link, flap } = inp;
  const frozen = link === 'paused' && sample?.pauseSnapshot === true;
  const visualLive = link === 'live' || frozen;
  const weight = liveWeight(profile, sample, visualLive);
  const units = speedUnit(inp.units);
  const wind = windUnit(inp.windUnit);
  const height: HeightUnit = inp.height === 'm' ? 'm' : 'ft';
  const aglScale = inp.agl ?? defaultAglScale();
  const base: DisplayModel = {
    mode: 'none',
    link,
    statusText: frozen ? 'Paused' : STATUS[link],
    frozen,
    barVisible: false,
    boundaries: null,
    edges: null,
    cellEdges: null,
    ticks: null,
    cells: [],
    iasText: formatIas(null, units),
    weight,
    aglText: formatAgl(null, height, aglScale).text,
    aglPos: null,
    aglInBand: false,
    aglMarks: aglMarkLabels(height, aglScale),
    aglMarkPos: aglMarkPositions(aglScale),
    windText: formatWind(null, wind, units),
    marker: { pos: null, region: null, greyed: false },
    alert: null,
    badge: null,
    incompleteMessage: null,
    currentRow: null,
    simple: { current: null, suggestion: null },
    recommendedRow:null,
  };
  if (!profile || !validation) {
    base.incompleteMessage = 'no profile: open settings';
    return base;
  }

  const live = visualLive;
  const rawIas = inp.ias ?? (sample ? sample.iasKt : null);
  const hasIas = live && rawIas !== null && isFinite(rawIas);
  const shown = live ? sample?.iasKt : null;
  if (shown != null && isFinite(shown)) base.iasText = formatIas(shown, units);
  if (live && sample && sample.aglFt !== null && isFinite(sample.aglFt)) {
    const read = inp.aglReadFt !== undefined && inp.aglReadFt !== null && isFinite(inp.aglReadFt) ? inp.aglReadFt : sample.aglFt;
    const smoothed = inp.aglFt !== undefined && inp.aglFt !== null && isFinite(inp.aglFt) ? inp.aglFt : read;
    const agl = formatAgl(read, height, aglScale);
    const bar = formatAgl(smoothed, height, aglScale);
    base.aglText = agl.text;
    base.aglPos = bar.pos;
    base.aglInBand = bar.inBand;
  }
  if (live && sample && sample.windKt !== null && isFinite(sample.windKt)) {
    base.windText = formatWind(Math.max(0, sample.windKt), wind, units);
  }

  const n = profile.flaps.length;
  const fraction = interpolationFraction(profile, weight, inp.manualBallast);
  const boundaries = validation.ok && fraction !== null ? effectiveBoundaries(profile, fraction) : null;
  base.mode = n === 0 ? 'noflaps' : validation.ok ? 'ok' : 'incomplete';
  if (base.mode === 'incomplete') base.incompleteMessage = 'profile incomplete: open settings';
  else if (weight.anchorsValid && weight.kg === null) base.incompleteMessage = 'Flying weight unavailable';

  // Exclusion merges neighboring cells but never changes the native handle.
  const groups=flapGroups(profile);
  if (n > 0 && validation.structureOk) {
    const current = live || link === 'paused' || link === 'nodata' ? flap.rowIndex : null;
    const group=current===null?-1:groups.members.findIndex(m=>m.includes(current));
    base.currentRow=group<0?null:group;
    base.cells=groups.labels.map((label,i)=>({label:inp.groupHiddenFlapLabels===true?label:profile.flaps[groups.members[i][groups.members[i].length-1]].label,state:base.currentRow===i?'current':'other'}));
    if(base.currentRow!==null&&groups.members[base.currentRow].length>1&&flap.label)
      base.badge={kind:'mapped',text:flap.label};
  } else if (n > 0) {
    base.cells=groups.labels.map((label,i)=>({label:inp.groupHiddenFlapLabels===true?label:profile.flaps[groups.members[i][groups.members[i].length-1]].label,state:'other'}));
  }

  if (link !== 'waiting') {
    if (flap.status === 'unknown' && n > 0) base.badge = { kind: 'unknown', text: 'FLAP ?' };
    else if (flap.status === 'unlisted') base.badge = { kind: 'other', text: flap.label ?? '?' };
    else if (flap.via === 'manual') base.badge = { kind: 'manual', text: 'manual' };
  }

  const mappedRow = live && validation.structureOk && flap.status === 'row' &&
    flap.rowIndex !== null && flap.rowIndex >= 0 && flap.rowIndex < n ? flap.rowIndex : null;
  if (mappedRow !== null) base.simple.current = profile.flaps[mappedRow].label;
  else if (live && flap.status === 'unlisted') base.simple.current = flap.label;

  if (boundaries) {
    base.barVisible = true;
    base.boundaries = boundaries;
    base.edges = columnEdges(boundaries);
    base.cellEdges = base.edges;
    base.ticks = boundaries.map((b) => formatTick(b, units));
    // Recommendations use the same received IAS in desktop and cockpit; smoothing is visual only.
    const recommendationIas = sample ? sample.iasKt : null;
    if (mappedRow !== null && sample && sample.onGround !== true &&
        recommendationIas !== null && isFinite(recommendationIas) && recommendationIas >= 0) {
      // A visual IAS lower bound is not a recommendation cutoff.
        const row = recommendationIas < boundaries[0] ? 0 : bucketIndex(recommendationIas, boundaries);
      if (base.currentRow !== null && row >= 0 && row < base.cells.length && row !== base.currentRow) {
        base.recommendedRow = row;
        base.simple.suggestion = { label: base.cells[row].label, direction: row < base.currentRow ? 'slower' : 'faster' };
      }
    }
    if (hasIas) {
      const ias = rawIas as number;
      const grey = (sample && sample.onGround === true) || ias < GROUND_SPEED_KT;
      if (grey) {
        base.marker = { pos: null, region: null, greyed: true };
      } else {
        const m = mapMarker(ias, boundaries, base.edges);
        base.marker = { pos: m.pos, region: m.region, greyed: false };
        base.alert = m.region === 'below' && profile.vs_min.no_ballast_kt!==null ? 'LOW' : m.region === 'above' ? 'FAST' : null;
      }
    }
  }
  if (frozen) {
    base.frozenAlert = base.alert;
    base.alert = null;
  }
  return base;
}

/** Retain the exact last rendered geometry, including marker smoothing. A panel
 * opened while paused can instead render the held telemetry snapshot directly. */
export class PauseDisplay {
  private last: { t: number; epoch?: number; title: string | null; profileId: string | null; model: DisplayModel } | null = null;

  reset(): void { this.last = null; }

  render(sample: SimSample | null, profile: Profile | null, model: DisplayModel): DisplayModel {
    if (model.frozen && sample) {
      const last = this.last;
      // A polling renderer may not have seen the final live frame. Retain its
      // own previously rendered, fresh image within the same live flight.
      const sameFrame = last && last.t === sample.t && last.epoch === sample.flightEpoch;
      const sameFlight = last && sample.flightEpoch !== undefined && last.epoch === sample.flightEpoch && sample.t >= last.t && sample.t - last.t <= STALE_MS;
      if (last && (sameFrame || sameFlight) && last.title === sample.aircraftTitle && last.profileId === (profile?.id ?? null)) {
        return { ...last.model, link: 'paused', statusText: 'Paused', frozen: true, frozenAlert: last.model.alert, alert: null };
      }
      return model;
    }
    if (model.link === 'live' && sample && sample.iasKt !== null && isFinite(sample.iasKt) && sample.iasKt >= 0) {
      this.last = { t: sample.t, epoch: sample.flightEpoch, title: sample.aircraftTitle, profileId: profile?.id ?? null, model };
    } else if (model.link === 'waiting' || model.link === 'nodata' || (sample && this.last && (sample.aircraftTitle !== this.last.title || sample.flightEpoch !== this.last.epoch))) this.reset();
    return model;
  }
}

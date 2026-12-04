import { flapGroups } from './scale';
import { knotsToUnit, unitLabel, type SpeedUnit } from './units';
import { usesManualBallast } from './weight';
import type { FlapPosition, Issue, IssueCategory, Profile, ValidationResult } from './types';

export interface ValidateOptions {
  /** Live `FLAPS NUM HANDLE POSITIONS` when the sim is connected. */
  liveHandleCount?: number | null;
  /** The editor explicitly selected live weight; both anchors are then required. */
  requireWeightAnchors?: boolean;
  /** Units affect message presentation only; validation always compares knots. */
  speedUnit?: SpeedUnit;
}

export const MIN_BUCKET_ERROR_KT = 2;
export const MIN_BUCKET_WARN_KT = 4;
export const MAX_LABEL_CHARS = 8;
export const RECOMMENDED_LABEL_CHARS = 4;
export const SOFT_MAX_ROWS = 10;

function isNum(x: unknown): x is number {
  return typeof x === 'number' && isFinite(x);
}

export interface Boundaries {
  names: string[];
  no: Array<number | null>;
  max: Array<number | null>;
  /** Paths for the No Ballast / Max Ballast fields of each boundary. */
  paths: Array<{ no: string; max: string }>;
}

/** Boundary vectors `[Vs, T1..T(N-1), Vne]` with the "blank max means same" rule applied. */
export function boundaryVectors(p: Profile): Boundaries {
  const n = p.flaps.length;
  const names = ['Min (stall)'];
  const no: Array<number | null> = [p.vs_min.no_ballast_kt];
  const max: Array<number | null> = [p.vs_min.max_ballast_kt ?? p.vs_min.no_ballast_kt];
  const paths = [{ no: 'vs_min.no_ballast_kt', max: 'vs_min.max_ballast_kt' }];
  for (let k = 0; k < n - 1; k++) {
    const t = p.transitions[k];
    if(t?.exclude_from_display)continue;
    names.push('T' + (k + 1));
    no.push(t ? t.no_ballast_kt : null);
    max.push(t ? t.max_ballast_kt : null);
    paths.push({ no: `transitions[${k}].no_ballast_kt`, max: `transitions[${k}].max_ballast_kt` });
  }
  names.push('Max (Vne)');
  no.push(p.vne);
  max.push(p.vne);
  paths.push({ no: 'vne', max: 'vne' });
  return { names, no, max, paths };
}

export function validateProfile(p: Profile, opts: ValidateOptions = {}): ValidationResult {
  const issues: Issue[] = [];
  const add = (
    level: 'error' | 'warning',
    category: IssueCategory,
    code: string,
    message: string,
    path?: string,
  ) => issues.push({ level, category, code, message, path });

  const n = p.flaps.length;

  // --- Structure ---
  if (p.transitions.length !== Math.max(n - 1, 0)) {
    add('error', 'structure', 'transitions-length', `Expected ${Math.max(n - 1, 0)} transitions for ${n} flap rows, found ${p.transitions.length}`);
  }
  const seenLabels: string[] = [];
  const allRows: Array<{ row: FlapPosition; path: string; isBar: boolean }> = [];
  p.flaps.forEach((row, i) => allRows.push({ row, path: `flaps[${i}]`, isBar: true }));

  for (const { row, path } of allRows) {
    const label = row.label.trim();
    if (!label) {
      add('error', 'structure', 'label-empty', 'Every flap needs a label', path + '.label');
    } else {
      if (seenLabels.indexOf(label) >= 0) {
        add('error', 'structure', 'label-duplicate', `Label "${label}" is used more than once`, path + '.label');
      }
      seenLabels.push(label);
      if (label.length > MAX_LABEL_CHARS) {
        add('error', 'structure', 'label-long', `Label "${label}" is longer than ${MAX_LABEL_CHARS} characters`, path + '.label');
      } else if (label.length > RECOMMENDED_LABEL_CHARS) {
        add('warning', 'structure', 'label-long-warn', `Label "${label}" is longer than ${RECOMMENDED_LABEL_CHARS} characters and will be shown smaller`, path + '.label');
      }
    }
  }
  const count = opts.liveHandleCount ?? p.handle_count;
  if (count !== null && count !== undefined && count > 0 && n > count) {
    const where = isNum(opts.liveHandleCount) ? 'the sim reports' : 'this profile expects';
    add('warning', 'structure', 'index-range', `${n} flap rows but ${where} only ${count} handle positions`);
  }

  // Missing either endpoint is a supported manual-ballast profile. Supplied
  // values must be valid; a complete pair must be ordered.
  const weights = p.weight_kg;
  if (opts.requireWeightAnchors) {
    if (weights?.light == null) add('error', 'other', 'weight-light-required', 'Enter Light flying weight for live weight mode', 'weight_kg.light');
    if (weights?.heavy == null) add('error', 'other', 'weight-heavy-required', 'Enter Heavy flying weight for live weight mode', 'weight_kg.heavy');
  }
  if (weights) {
    if (weights.light !== null && (!isNum(weights.light) || weights.light <= 0)) add('error', 'other', 'weight-light', 'Light flying weight must be positive', 'weight_kg.light');
    if (weights.heavy !== null && (!isNum(weights.heavy) || weights.heavy <= 0 || (isNum(weights.light) && weights.heavy <= weights.light))) add('error', 'other', 'weight-heavy', 'Heavy flying weight must exceed Light', 'weight_kg.heavy');
  }

  // --- Required numbers ---
  const unit=opts.speedUnit??'kt';
  const speed=(kt:number)=>String(Math.round(knotsToUnit(kt,unit)*10)/10)+' '+unitLabel(unit);
  const liveMode=opts.requireWeightAnchors??!usesManualBallast(p);
  const lightLabel=liveMode?'Light':'No Ballast', heavyLabel=liveMode?'Heavy':'Max Ballast';
  const b = boundaryVectors(p);
  const boundaryName=(i:number)=>{
    const index=Number(/^transitions\[(\d+)\]/.exec(b.paths[i].no)?.[1]);
    if(Number.isInteger(index))return 'Transition '+p.flaps[index].label+' → '+p.flaps[index+1].label;
    return b.names[i];
  };
  const groups=flapGroups(p);
  const narrowBand=(i:number,end:'no'|'max',gap:number):string=>{
    const label=groups.labels[i-1]??'?';
    const subject=(groups.members[i-1]?.length??0)>1?'Flap group '+label:'Flap '+label;
    const condition=liveMode?(end==='no'?'at light weight':'at heavy weight'):(end==='no'?'with no ballast':'with max ballast');
    const boundary=(k:number)=>boundaryName(k).replace(/^Transition /,'');
    return subject+' '+condition+': only '+speed(gap)+' between '+boundary(i-1)+' and '+boundary(i)+'.';
  };
  const barNeeded = n >= 1;
  const checkBar = barNeeded || (isNum(p.vs_min.no_ballast_kt) && isNum(p.vne));
  if (barNeeded) {
    b.names.forEach((name, i) => {
      const isVne = i === b.names.length - 1;
      if (isVne) {
        if (!isNum(b.no[i]) || (b.no[i] as number) <= 0) {
          add('error', 'speeds', 'speed-missing', `${name} speed is required`, 'vne');
        }
        return;
      }
      const isEnd = i === 0;
      if(isEnd&&p.vs_min.no_ballast_kt===null&&p.vs_min.max_ballast_kt===null)return;
      const label = boundaryName(i);
      const noOk = isNum(b.no[i]) && (b.no[i] as number) > 0;
      const maxOk = isNum(b.max[i]) && (b.max[i] as number) > 0;
      if (!noOk) add('error', 'speeds', 'speed-missing', `${label}: ${lightLabel} speed is required`, b.paths[i].no);
      if (!maxOk && (noOk || !isEnd)) {
        add('error', 'speeds', 'speed-missing', `${label}: ${heavyLabel} speed is required`, b.paths[i].max);
      }
    });
  }

  // --- Ascending, strictly, separately for both ends ---
  if (checkBar) {
    const ends: Array<{ key: 'no' | 'max'; label: string }> = [
      { key: 'no', label: lightLabel },
      { key: 'max', label: heavyLabel },
    ];
    for (const end of ends) {
      const v = b[end.key];
      for (let i = 1; i < v.length; i++) {
        // TAS and IAS are not comparable boundary speeds.
        if (i === v.length - 1) continue;
        const cur = v[i];
        const prev = v[i - 1];
        if (!isNum(cur) || !isNum(prev)) continue;
        const curName = i === v.length - 1 ? boundaryName(i) : `${boundaryName(i)} (${end.label})`;
        const prevName = `${boundaryName(i - 1)} (${end.label})`;
        if (cur <= prev) {
          add(
            'error',
            'speeds',
            'not-ascending',
            `${curName} ${speed(cur)} must be above ${prevName} ${speed(prev)}`,
            b.paths[i][end.key],
          );
        } else if (n >= 1 && cur - prev < MIN_BUCKET_ERROR_KT) {
          add(
            'error',
            'speeds',
            'bucket-too-narrow',
            `${curName} ${speed(cur)} is less than ${speed(MIN_BUCKET_ERROR_KT)} above ${prevName} ${speed(prev)}`,
            b.paths[i][end.key],
          );
        } else if (n >= 1 && cur - prev < MIN_BUCKET_WARN_KT) {
          add(
            'warning',
            'speeds',
            'bucket-narrow',
            narrowBand(i,end.key,cur-prev),
            b.paths[i][end.key],
          );
        }
      }
    }
  }

  // --- Direction hints ---
  if (barNeeded) {
    const dirCheck = (i: number) => {
      const no = b.no[i];
      const mx = b.max[i];
      if (isNum(no) && isNum(mx) && mx < no) {
        add('warning', 'speeds', 'ballast-direction', `${boundaryName(i)}: ${heavyLabel} ${speed(mx)} is below ${lightLabel} ${speed(no)} (heavier normally means higher speeds)`, b.paths[i].max);
      }
    };
    for (let i = 0; i < b.names.length - 1; i++) dirCheck(i);
  }
  if (n > SOFT_MAX_ROWS) add('warning', 'other', 'many-rows', `More than ${SOFT_MAX_ROWS} flap rows: cells get narrow for VR`);

  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  return {
    errors,
    warnings,
    issues,
    ok: errors.length === 0,
    structureOk: !errors.some((e) => e.category === 'structure'),
  };
}

export function issuesForPath(v: ValidationResult, path: string): Issue[] {
  return v.issues.filter((i) => i.path === path);
}

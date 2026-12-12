import { defaultBallast, defaultCurrentFlap, handleIndexOf, nativeSpeed, normalizeProfile, profileMatchesTitle, sanitizeId, transitionName } from './profile';
import { PROFILE_SCHEMA, type Profile, type Speed } from './types';
import { knotsToMs } from './units';
import { MAX_LABEL_CHARS, validateProfile } from './validate';

/**
 * Simulator aircraft titles for the WSG glider variants, written into each profile's
 * `match.title_contains`. SimConnect reports a livery title (the `title=` line of the livery's
 * aircraft.cfg), which is not WSG's variant key, and the WSG catalogue does not publish titles.
 *
 * Matching is a case-insensitive substring test, so entries must not overlap between variants:
 * the JS3 B21-CalVR and Madolo variants and the AS33 15m and 18m variants must never be confused.
 * Keep each list alphabetical, as the profile editor does. Only titles confirmed against a real livery belong here. The three JS3 variants without entries
 * have no confirmed title yet; a pilot can add one in the profile's Matches aircraft list.
 */
const titlesByVariant: Record<string, readonly string[]> = {
  'js3-18-bc': [
    'Jonker JS3 (18m) DIAMONDS', 'Jonker JS3 (18m) MARTINI', 'Jonker JS3 (18m) SHARK',
    'Jonker JS3 (18m) SSC', 'Jonker JS3 (18m) WHITE', 'Jonker JS3 (18m) WSG',
  ],
  'as33-15-gf': ['AS 33 Me (15m)'],
  'as33-18-gf': ['AS 33 Me (18m)'],
  'as33-18-md': ['AS-33me'],
  'dg808s-18-tc': ['DG808S'],
  'szd562-15-61t': ['Diana 2: Default', 'Diana2'],
  'l13-tc': ['LET L-13 Blanik'],
  's12g-gf': ['S12-G:'],
  'js3-15-bc': [], 'js3-15-md': [], 'js3-18-md': [],
};

/** The titles for a WSG variant id (the lower-case variant key), or none if the variant has no confirmed title. */
function wsgTitlesFor(id: string): string[] {
  return (titlesByVariant[id.toLowerCase()] ?? []).slice();
}

/**
 * Converts one WSG catalogue entry (wsg.flaphappy.profile/1, from catalog v2) and
 * its matching glider reference (GetGliderReference.php) into a Flap Happy profile.
 * Pure: no network or file access. The caller fetches and writes.
 */
export interface ConvertedWsgProfile {
  /** Profile id, the lower-case WSG variant key (for example "as33-18-gf"). */
  id: string;
  profile: Profile;
  /** Native profile JSON, ready to write to the profile folder. */
  fileJson: string;
}

type Obj = Record<string, unknown>;

function object(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected an object');
  return value as Obj;
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw Error('Expected a positive value');
  return value;
}

function variantKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) || sanitizeId(value).length !== value.length)
    throw Error('Invalid canonical WSG key');
  return value;
}

/** km/h to m/s at the two-decimal precision WSG stores. */
function kmhToMs(kmh: number): number {
  return Math.round(kmh / 3.6 * 100) / 100;
}

export function convertWsgProfile(entry: unknown, reference: unknown, revision: number): ConvertedWsgProfile {
  const row = object(entry), ref = object(reference);
  const key = variantKey(row.variantKey);
  const id = key.toLowerCase();
  const count = row.handleCount;
  if (row.schema !== 'wsg.flaphappy.profile/1' || typeof count !== 'number' ||
      !Number.isInteger(count) || count < 2 || count > 32 || !Array.isArray(row.bands) || row.bands.length !== count)
    throw Error('Invalid WSG profile or flap mapping');

  // The reference must describe exactly this variant; never substitute another aircraft.
  const glider = object(ref.glider);
  if (ref.ok !== true || ref.schemaVersion !== 1 || ref.status !== 'matched' ||
      glider.gliderKey !== key || glider.hasFlaps !== true || glider.flapCount !== count)
    throw Error('Reference is not the same WSG variant');
  const labels = object(glider.flapLabels);
  const vne = positive(glider.vneTasKph);
  const light = positive(row.lightWeightKg), heavy = positive(row.heavyWeightKg);
  if (heavy <= light) throw Error('Invalid weight anchors');

  // Stall speeds are optional, but only as a pair. Never infer one from another speed.
  const noStall = row.lightStallIasKph == null && row.heavyStallIasKph == null;
  const stall = noStall
    ? { no_ballast_ms: null, max_ballast_ms: null }
    : { no_ballast_ms: kmhToMs(positive(row.lightStallIasKph)), max_ballast_ms: kmhToMs(positive(row.heavyStallIasKph)) };

  // WSG lists bands from the most-extended flap (highest handle index) down to 0.
  const bands = row.bands.map((value, i) => {
    const b = object(value);
    const index = count - 1 - i;
    if (b.handleIndex !== index || typeof b.label !== 'string' || !b.label.trim() ||
        b.label.length > MAX_LABEL_CHARS || labels[String(index + 1)] !== b.label ||
        (b.excludeFromDisplay !== undefined && typeof b.excludeFromDisplay !== 'boolean'))
      throw Error('Incompatible WSG flap mapping');
    // The first band starts at 0 kt by catalogue convention; that zero is not a measured speed.
    if (i === 0 && (b.lightStartKt !== 0 || b.heavyStartKt !== 0 || b.excludeFromDisplay === true))
      throw Error('Invalid starting band');
    return b;
  });

  const titles = wsgTitlesFor(id);
  const native = {
    schema: PROFILE_SCHEMA,
    id,
    match: { title_contains: titles },
    units: 'ms',
    flaps: bands.map((b, i) => ({ label: b.label, handle_index: count - 1 - i })),
    handle_count: count,
    vs_min: stall,
    transitions: bands.slice(1).map(b => ({
      no_ballast_ms: knotsToMs(positive(b.lightStartKt)),
      max_ballast_ms: knotsToMs(positive(b.heavyStartKt)),
      ...(b.excludeFromDisplay === true ? { exclude_from_display: true } : {}),
    })),
    // WSG publishes VNE as TAS, so it is stored as TAS, not as an IAS limit.
    vne_ms: kmhToMs(vne),
    vne_kind: 'tas',
    weight_kg: { light, heavy },
    ballast: defaultBallast(),
    current_flap: defaultCurrentFlap(),
    marker_smoothing_ms: 300,
    bank_scaling: 'off',
    source: 'user',
    notes: 'Fetched anonymously from WSG.org catalog revision ' + revision + ' and converted by Flap Happy. ' +
      (typeof glider.displayName === 'string' ? glider.displayName : key) + ' (' + key + '). VNE is WSG TAS (' +
      vne + ' km/h); stall and transition speeds are IAS. MSFS only.' + (titles.length ? '' : ' Aircraft title matching is not set.'),
  };

  const result = normalizeProfile(native);
  if (!result.profile || !validateProfile(result.profile).ok) throw Error('Invalid native flight profile');
  return { id, profile: result.profile, fileJson: JSON.stringify(native, null, 2) + '\n' };
}

const sameMs = (a: number | null, b: number | null, aNative?: number, bNative?: number): boolean =>
  nativeSpeed(a, aNative) === nativeSpeed(b, bNative);
const sameSpeeds = (a: Speed, b: Speed): boolean =>
  sameMs(a.no_ballast_kt, b.no_ballast_kt, a.native_ms?.no_ballast_kt, b.native_ms?.no_ballast_kt) &&
  sameMs(a.max_ballast_kt, b.max_ballast_kt, a.native_ms?.max_ballast_kt, b.native_ms?.max_ballast_kt);
const sameKg = (a: number | null, b: number | null): boolean =>
  (a === null ? null : Math.round(a * 100)) === (b === null ? null : Math.round(b * 100));

/**
 * The WSG aircraft titles the profile would not match today. A title counts as matched when one of the
 * profile's own entries is contained in it, so a pilot's shorter or extra entries are never a difference.
 */
const missingTitles = (existing: Profile, wsg: Profile): string[] =>
  wsg.match.title_contains.filter(t => !profileMatchesTitle(existing.match.title_contains, t));

/** The profile's titles plus the WSG titles it does not match yet. The pilot's own entries are always kept. */
const withTitles = (existing: Profile, wsg: Profile): string[] => [...existing.match.title_contains, ...missingTitles(existing, wsg)];

/**
 * What differs between a profile in the folder and the WeSimGlide version, as short phrases.
 * Only data that WSG supplies is compared, at the precision files are saved with, so a pilot's
 * own settings (ballast, notes, extra aircraft titles) and harmless rounding never count as a difference.
 */
export function wsgDifferences(existing: Profile, wsg: Profile): string[] {
  const out: string[] = [];
  const sameFlaps = existing.flaps.length === wsg.flaps.length && existing.handle_count === wsg.handle_count &&
    existing.flaps.every((f, i) => f.label === wsg.flaps[i].label && handleIndexOf(existing, i) === handleIndexOf(wsg, i));
  if (!sameFlaps) out.push('flap names');
  const sameShape = existing.transitions.length === wsg.transitions.length;
  if (!sameShape || existing.transitions.some((t, i) =>
    !sameSpeeds(t, wsg.transitions[i]))) out.push('transition speeds');
  if (!sameShape || existing.transitions.some((t, i) => !!t.exclude_from_display !== !!wsg.transitions[i].exclude_from_display)) out.push('hidden transitions');
  if (!sameSpeeds(existing.vs_min, wsg.vs_min)) out.push('stall speeds');
  if (!sameMs(existing.vne, wsg.vne, existing.vne_native_ms, wsg.vne_native_ms)) out.push('Vne');
  if (!sameKg(existing.weight_kg.light, wsg.weight_kg.light) || !sameKg(existing.weight_kg.heavy, wsg.weight_kg.heavy)) out.push('weights');
  if (missingTitles(existing, wsg).length) out.push('aircraft titles');
  return out;
}

/** A value shown in a difference: knots, kilograms, or text. The screen formats numbers in the pilot's units. */
export interface WsgValue { t: 'kt' | 'kg' | 'text'; v: number | string | null }
export interface WsgDifferenceRow { name: string; yours: WsgValue; wsg: WsgValue }

/**
 * One difference between a profile and its WSG version that the pilot can accept or decline alone.
 * `key` names what is replaced: 'layout' (the flaps and everything tied to them), 'flap:N' (one flap's
 * name), 'speed:N:no' and 'speed:N:max' (one transition's speed in one column), 'hidden:N' (whether a transition is
 * hidden), 'stall:no', 'stall:max', 'vne', 'weights:light' and 'weights:heavy'. Each entry is one value on one line.
 */
export interface WsgDifference {
  key: string;
  /** The short phrase this belongs to, as in wsgDifferences(). */
  group: string;
  title: string;
  rows: WsgDifferenceRow[];
}

const kt = (v: number | null): WsgValue => ({ t: 'kt', v });
const kg = (v: number | null): WsgValue => ({ t: 'kg', v });
const text = (v: string): WsgValue => ({ t: 'text', v });

/**
 * Every difference from the WSG version, one entry each, in the order a pilot reads the profile.
 * Empty exactly when wsgDifferences() is empty. If the number of flaps differs, the rows and the
 * transitions between them cannot be taken one at a time, so they are a single 'layout' entry.
 */
export function wsgChanges(existing: Profile, wsg: Profile): WsgDifference[] {
  const out: WsgDifference[] = [];
  const names = (p: Profile) => p.flaps.map(f => f.label).join(', ');
  if (existing.flaps.length !== wsg.flaps.length || existing.handle_count !== wsg.handle_count) {
    out.push({
      key: 'layout', group: 'flap names', title: 'Flap layout, with the transitions between the flaps',
      rows: [
        { name: 'Flaps', yours: text(names(existing)), wsg: text(names(wsg)) },
        { name: 'Number of flaps', yours: text(String(existing.flaps.length)), wsg: text(String(wsg.flaps.length)) },
      ],
    });
  } else {
    existing.flaps.forEach((f, i) => {
      if (f.label !== wsg.flaps[i].label) {
        out.push({ key: 'flap:' + i, group: 'flap names', title: 'Flap ' + (i + 1) + ' name', rows: [{ name: 'Name', yours: text(f.label), wsg: text(wsg.flaps[i].label) }] });
      }
    });
    existing.transitions.forEach((t, i) => {
      const w = wsg.transitions[i];
      const name = transitionName(existing, i);
      const title = 'Transition ' + name;
      if (!sameMs(t.no_ballast_kt, w.no_ballast_kt, t.native_ms?.no_ballast_kt, w.native_ms?.no_ballast_kt)) out.push({ key: 'speed:' + i + ':no', group: 'transition speeds', title, rows: [{ name: 'No ballast', yours: kt(t.no_ballast_kt), wsg: kt(w.no_ballast_kt) }] });
      if (!sameMs(t.max_ballast_kt, w.max_ballast_kt, t.native_ms?.max_ballast_kt, w.native_ms?.max_ballast_kt)) out.push({ key: 'speed:' + i + ':max', group: 'transition speeds', title, rows: [{ name: 'Max ballast', yours: kt(t.max_ballast_kt), wsg: kt(w.max_ballast_kt) }] });
      if (!!t.exclude_from_display !== !!w.exclude_from_display) {
        out.push({
          key: 'hidden:' + i, group: 'hidden transitions', title,
          rows: [{ name: 'Display', yours: text(t.exclude_from_display ? 'hidden' : 'shown'), wsg: text(w.exclude_from_display ? 'hidden' : 'shown') }],
        });
      }
    });
  }
  if (!sameMs(existing.vs_min.no_ballast_kt, wsg.vs_min.no_ballast_kt, existing.vs_min.native_ms?.no_ballast_kt, wsg.vs_min.native_ms?.no_ballast_kt)) out.push({ key: 'stall:no', group: 'stall speeds', title: 'Stall speed', rows: [{ name: 'No ballast', yours: kt(existing.vs_min.no_ballast_kt), wsg: kt(wsg.vs_min.no_ballast_kt) }] });
  if (!sameMs(existing.vs_min.max_ballast_kt, wsg.vs_min.max_ballast_kt, existing.vs_min.native_ms?.max_ballast_kt, wsg.vs_min.native_ms?.max_ballast_kt)) out.push({ key: 'stall:max', group: 'stall speeds', title: 'Stall speed', rows: [{ name: 'Max ballast', yours: kt(existing.vs_min.max_ballast_kt), wsg: kt(wsg.vs_min.max_ballast_kt) }] });
  if (!sameMs(existing.vne, wsg.vne, existing.vne_native_ms, wsg.vne_native_ms)) out.push({ key: 'vne', group: 'Vne', title: 'VNE', rows: [{ name: 'VNE (TAS)', yours: kt(existing.vne), wsg: kt(wsg.vne) }] });
  if (!sameKg(existing.weight_kg.light, wsg.weight_kg.light)) out.push({ key: 'weights:light', group: 'weights', title: 'Flying weight', rows: [{ name: 'Light', yours: kg(existing.weight_kg.light), wsg: kg(wsg.weight_kg.light) }] });
  if (!sameKg(existing.weight_kg.heavy, wsg.weight_kg.heavy)) out.push({ key: 'weights:heavy', group: 'weights', title: 'Flying weight', rows: [{ name: 'Heavy', yours: kg(existing.weight_kg.heavy), wsg: kg(wsg.weight_kg.heavy) }] });
  const titles = missingTitles(existing, wsg);
  if (titles.length) out.push({
    key: 'titles', group: 'aircraft titles', title: 'Aircraft titles',
    rows: [{ name: 'Also match', yours: text(existing.match.title_contains.join(', ') || 'none'), wsg: text(titles.join(', ')) }],
  });
  return out;
}

/**
 * The profile with the WSG-supplied data (flaps, speeds, VNE, weights) taken from the WSG
 * version, and the WSG aircraft titles added to its own. Everything else is kept: id, ballast, current-flap source, notes.
 * With `accepted` (keys from wsgChanges), only those differences are taken and the rest stay as they are.
 */
const copySpeeds = <T extends Speed>(v: T): T => ({ ...v, ...(v.native_ms ? { native_ms: { ...v.native_ms } } : {}) });

export function applyWsgData(existing: Profile, wsg: Profile, accepted?: string[]): Profile {
  if (accepted) return applyAccepted(existing, wsg, accepted);
  const next: Profile = {
    ...existing,
    flaps: wsg.flaps.map(f => ({ ...f })),
    handle_count: wsg.handle_count,
    vs_min: copySpeeds(wsg.vs_min),
    transitions: wsg.transitions.map(copySpeeds),
    vne: wsg.vne,
    weight_kg: { ...wsg.weight_kg },
    match: { title_contains: withTitles(existing, wsg) },
  };
  if (wsg.vne_native_ms !== undefined) next.vne_native_ms = wsg.vne_native_ms; else delete next.vne_native_ms;
  if (wsg.vne_kind) next.vne_kind = wsg.vne_kind; else delete next.vne_kind;
  return next;
}

/**
 * What an update would break: the errors `next` has that `existing` did not. Taking some differences and
 * not others can leave values that no longer fit together (a transition below the one before it), even
 * when both profiles are fine alone. Errors the profile already had are not counted, so a profile that was
 * already invalid can still be updated.
 */
export function wsgUpdateProblems(existing: Profile, next: Profile): string[] {
  const key = (e: { code: string; path?: string }) => e.code + '|' + (e.path ?? '');
  const before = validateProfile(existing).errors.map(key);
  return validateProfile(next).errors.filter(e => before.indexOf(key(e)) < 0).map(e => e.message);
}

function applyAccepted(existing: Profile, wsg: Profile, accepted: string[]): Profile {
  const take = (key: string) => accepted.indexOf(key) >= 0;
  const copyEndpoint = (dest: Speed, source: Speed, end: 'no_ballast_kt' | 'max_ballast_kt'): void => {
    dest[end] = source[end];
    const native = source.native_ms?.[end];
    if (native !== undefined) (dest.native_ms ??= {})[end] = native;
    else if (dest.native_ms) { delete dest.native_ms[end]; if (!Object.keys(dest.native_ms).length) delete dest.native_ms; }
  };
  const next: Profile = { ...existing, flaps: existing.flaps.map(f => ({ ...f })), transitions: existing.transitions.map(copySpeeds) };
  if (take('layout')) {
    next.flaps = wsg.flaps.map(f => ({ ...f }));
    next.handle_count = wsg.handle_count;
    next.transitions = wsg.transitions.map(copySpeeds);
  } else if (existing.flaps.length === wsg.flaps.length && existing.handle_count === wsg.handle_count) {
    next.flaps.forEach((f, i) => { if (take('flap:' + i)) f.label = wsg.flaps[i].label; });
    next.transitions.forEach((t, i) => {
      const w = wsg.transitions[i];
      if (take('speed:' + i + ':no')) copyEndpoint(t, w, 'no_ballast_kt');
      if (take('speed:' + i + ':max')) copyEndpoint(t, w, 'max_ballast_kt');
      if (take('hidden:' + i)) { if (w.exclude_from_display) t.exclude_from_display = true; else delete t.exclude_from_display; }
    });
  }
  next.vs_min = copySpeeds(existing.vs_min);
  if (take('stall:no')) copyEndpoint(next.vs_min, wsg.vs_min, 'no_ballast_kt');
  if (take('stall:max')) copyEndpoint(next.vs_min, wsg.vs_min, 'max_ballast_kt');
  if (take('vne')) {
    next.vne = wsg.vne;
    if (wsg.vne_native_ms !== undefined) next.vne_native_ms = wsg.vne_native_ms; else delete next.vne_native_ms;
    if (wsg.vne_kind) next.vne_kind = wsg.vne_kind; else delete next.vne_kind;
  }
  next.weight_kg = { ...existing.weight_kg };
  if (take('weights:light')) next.weight_kg.light = wsg.weight_kg.light;
  if (take('weights:heavy')) next.weight_kg.heavy = wsg.weight_kg.heavy;
  if (take('titles')) next.match = { title_contains: withTitles(existing, wsg) };
  return next;
}

import { defaultBallast, defaultCurrentFlap, normalizeProfile, sanitizeId } from './profile';
import { PROFILE_SCHEMA, type Profile } from './types';
import { knotsToMs } from './units';
import { MAX_LABEL_CHARS, validateProfile } from './validate';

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

  const native = {
    schema: PROFILE_SCHEMA,
    id,
    match: { title_contains: [] },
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
      vne + ' km/h); stall and transition speeds are IAS. MSFS only. Aircraft title matching is not set.',
  };

  const result = normalizeProfile(native);
  if (!result.profile || !validateProfile(result.profile).ok) throw Error('Invalid native flight profile');
  return { id, profile: result.profile, fileJson: JSON.stringify(native, null, 2) + '\n' };
}

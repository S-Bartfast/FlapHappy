import { defaultBallast, defaultCurrentFlap, normalizeProfile, sanitizeId } from '../../core/profile';
import { PROFILE_SCHEMA } from '../../core/types';
import { knotsToMs } from '../../core/units';
import { MAX_LABEL_CHARS, validateProfile } from '../../core/validate';
import { presetById, type Preset } from '../../profiles';

export const CATALOG_URL = 'https://wesimglide.org/api/flap-happy/catalog-v2.json';
const REFERENCE_URL = 'https://wesimglide.org/api/GetGliderReference.php?';
// The public reference resolver routes these canonical keys ambiguously.
// Use the exact verified aliases from the bundled snapshot reference document.
const referenceAliases: Record<string, string> = {
  'AS33-18-MD': 'as33', 'JS3-15-BC': 'bc_js3-15', 'JS3-18-BC': 'bc_js3_18m',
};

type Obj = Record<string, unknown>;
function object(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected an object');
  return value as Obj;
}
function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw Error('Expected a positive value');
  return value;
}
function keyOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) || sanitizeId(value).length !== value.length)
    throw Error('Invalid canonical WSG key');
  return value;
}
function roundedMs(kph: number): number { return Math.round(kph / 3.6 * 100) / 100; }

/** Native file values, not a round trip through the editor's rounded working knots. */
export function convertWsgProfile(input: unknown, reference: unknown, revision: number): Preset {
  const row = object(input), ref = object(reference);
  const key = keyOf(row.variantKey);
  const id = key.toLowerCase();
  const count = row.handleCount;
  if (row.schema !== 'wsg.flaphappy.profile/1' || typeof count !== 'number' ||
      !Number.isInteger(count) || count < 2 || count > 32 || !Array.isArray(row.bands) || row.bands.length !== count)
    throw Error('Invalid WSG profile or flap mapping');
  const glider = object(ref.glider);
  if (ref.ok !== true || ref.schemaVersion !== 1 || ref.status !== 'matched' ||
      glider.gliderKey !== key || glider.hasFlaps !== true || glider.flapCount !== count)
    throw Error('Reference is not the same WSG variant');
  const mapping = object(glider.flapLabels);
  const vne = positive(glider.vneTasKph);
  const light = positive(row.lightWeightKg), heavy = positive(row.heavyWeightKg);
  if (heavy <= light) throw Error('Invalid weight anchors');
  const stallMissing = row.lightStallIasKph == null && row.heavyStallIasKph == null;
  const stall = stallMissing ? { no_ballast_ms: null, max_ballast_ms: null } : {
    no_ballast_ms: roundedMs(positive(row.lightStallIasKph)), max_ballast_ms: roundedMs(positive(row.heavyStallIasKph)),
  };
  const bands = row.bands.map((value, i) => {
    const b = object(value);
    const index = count - 1 - i;
    if (b.handleIndex !== index || typeof b.label !== 'string' || !b.label.trim() ||
        b.label.length > MAX_LABEL_CHARS || mapping[String(index + 1)] !== b.label ||
        (b.excludeFromDisplay !== undefined && typeof b.excludeFromDisplay !== 'boolean'))
      throw Error('Incompatible WSG flap mapping');
    if (i === 0 && (b.lightStartKt !== 0 || b.heavyStartKt !== 0 || b.excludeFromDisplay === true))
      throw Error('Invalid starting band');
    return b;
  });
  const native = {
    schema: PROFILE_SCHEMA, id, match: { title_contains: [] }, units: 'ms',
    flaps: bands.map((b, i) => ({ label: b.label, handle_index: count - 1 - i })), handle_count: count,
    vs_min: stall,
    transitions: bands.slice(1).map(b => ({
      no_ballast_ms: knotsToMs(positive(b.lightStartKt)), max_ballast_ms: knotsToMs(positive(b.heavyStartKt)),
      ...(b.excludeFromDisplay === true ? { exclude_from_display: true } : {}),
    })),
    vne_ms: roundedMs(vne), vne_kind: 'tas', weight_kg: { light, heavy },
    ballast: defaultBallast(), current_flap: defaultCurrentFlap(), marker_smoothing_ms: 300,
    bank_scaling: 'off', source: 'user',
    notes: 'Fetched anonymously from WSG.org catalog revision ' + revision + ' and converted by Flap Happy. ' +
      (typeof glider.displayName === 'string' ? glider.displayName : key) + ' (' + key + '). VNE is WSG TAS (' +
      vne + ' km/h); stall and transition speeds are IAS. MSFS only. Aircraft title matching is not set.',
  };
  const result = normalizeProfile(native);
  if (!result.profile || !validateProfile(result.profile).ok) throw Error('Invalid native flight profile');
  // Ignore retrieval timestamp/revision when comparing actual native data.
  // Preserve the exact checked-in snapshot (including its provenance) if unchanged.
  const bundled = presetById(id);
  if (bundled && nativeDataEqual(bundled.fileJson, JSON.stringify(native))) return bundled;
  result.profile.source = 'preset';
  return { id, label: key, profile: result.profile, fileJson: JSON.stringify(native, null, 2) + '\n' };
}

export function nativeDataEqual(a: string, b: string): boolean {
  const fields = (text: string) => {
    const { notes: _notes, ...data } = JSON.parse(text);
    return JSON.stringify(data);
  };
  return fields(a) === fields(b);
}

async function publicJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body)
    throw Error('WSG public data unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 262144) { await reader.cancel(); throw Error('WSG response too large'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

/** One background refresh per startup. Independent bad references cannot replace a good bundled default. */
export async function fetchWsgDefaults(fetcher: typeof fetch = fetch): Promise<Preset[]> {
  const catalog = object(await publicJson(CATALOG_URL, fetcher));
  const revision = catalog.revision;
  if (catalog.schema !== 'wsg.flaphappy.catalog/2' || typeof revision !== 'number' || !Number.isSafeInteger(revision) ||
      revision < 1 || !Array.isArray(catalog.profiles) || catalog.profiles.length > 100)
    throw Error('Invalid WSG catalog');
  const rows = catalog.profiles.map(object);
  const keys = rows.map(r => keyOf(r.variantKey));
  if (new Set(keys).size !== keys.length) throw Error('Duplicate WSG variant');
  const defaults: Preset[] = [];
  // Normally the canonical key or one of the three verified aliases suffices.
  // For a newly published key that the resolver cannot take directly, use only
  // exact literal aliases advertised by WSG itself, and still validate the
  // returned variant and full flap mapping. Never query the simulator's title.
  let rules: Promise<unknown> | undefined;
  const aliases = async (key: string): Promise<string[]> => {
    rules ??= publicJson('https://wesimglide.org/api/GetGliderRules.php', fetcher);
    const raw = object(await rules);
    if (raw.ok !== true || !Array.isArray(raw.rules)) return [];
    const exact = raw.rules.map(object).filter(r => r.GliderKey === key);
    return [...new Set(exact.flatMap(r => {
      if (typeof r.Pattern !== 'string' || r.Pattern.length > 150) return [];
      if (r.RuleType === 'EXACT' && /^[a-zA-Z0-9_-]+$/.test(r.Pattern)) return [r.Pattern];
      if (r.RuleType === 'REGEX' && /^\^[a-zA-Z0-9_-]+\$$/.test(r.Pattern)) return [r.Pattern.slice(1,-1)];
      return [];
    }))].sort().slice(0, 3);
  };
  // Bound simultaneous reference reads. No aircraft title, account data or local files are sent.
  for (let i = 0; i < rows.length; i += 4) {
    const batch = await Promise.all(rows.slice(i, i + 4).map(async (row) => {
      const key = keyOf(row.variantKey);
      try {
        const type = Object.prototype.hasOwnProperty.call(referenceAliases, key) ? referenceAliases[key] : key;
        const load = async (alias: string) =>
          convertWsgProfile(row, await publicJson(REFERENCE_URL + new URLSearchParams({type: alias}), fetcher), revision);
        try { return await load(type); }
        catch (firstError) {
          // If even the verified reference is currently unavailable, leave this
          // variant on its matching bundled/custom fallback rather than guessing.
          for (const candidate of await aliases(key).catch(() => [])) {
            if (candidate.toLowerCase() === type.toLowerCase()) continue;
            try { return await load(candidate); } catch { /* try another exact alias */ }
          }
          throw firstError;
        }
      } catch (error) {
        console.warn('WSG default skipped:', key, error instanceof Error ? error.message : error);
        return null;
      }
    }));
    defaults.push(...batch.filter((p): p is Preset => p !== null));
  }
  return defaults.sort((a,b) => a.id.localeCompare(b.id));
}

import { convertWsgProfile, type ConvertedWsgProfile } from '../../core/wsg';

export const WSG_CATALOG_URL = 'https://wesimglide.org/api/flap-happy/catalog-v2.json';
const REFERENCE_URL = 'https://wesimglide.org/api/GetGliderReference.php?';
// The reference resolver routes these canonical keys ambiguously; ask for them by alias.
const REFERENCE_ALIASES: Record<string, string> = {
  'AS33-18-MD': 'as33', 'JS3-15-BC': 'bc_js3-15', 'JS3-18-BC': 'bc_js3_18m',
};
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 8000;
const BATCH = 4;

export interface WsgCatalogResult {
  revision: number;
  profiles: ConvertedWsgProfile[];
  /** Catalogue keys that could not be fetched or converted, with the reason. */
  skipped: { key: string; reason: string }[];
}

async function publicJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, {
    credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body)
    throw Error('WSG data unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw Error('WSG response too large'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

/**
 * Fetches the public WSG catalogue and converts every entry it can. Nothing is
 * written anywhere. No simulator, aircraft or user data is sent. One bad entry
 * is skipped and does not stop the rest; a bad or unreachable catalogue throws.
 */
export async function fetchWsgCatalog(fetcher: typeof fetch = fetch): Promise<WsgCatalogResult> {
  const catalog = await publicJson(WSG_CATALOG_URL, fetcher) as Record<string, unknown> | null;
  const revision = catalog?.revision;
  if (!catalog || catalog.schema !== 'wsg.flaphappy.catalog/2' || typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) || revision < 1 || !Array.isArray(catalog.profiles) || catalog.profiles.length > 100)
    throw Error('Invalid WSG catalog');
  const rows = catalog.profiles as Record<string, unknown>[];
  const keys = rows.map(r => String(r?.variantKey));
  if (new Set(keys).size !== keys.length) throw Error('Duplicate WSG variant');

  const profiles: ConvertedWsgProfile[] = [];
  const skipped: WsgCatalogResult['skipped'] = [];
  for (let i = 0; i < rows.length; i += BATCH) {
    await Promise.all(rows.slice(i, i + BATCH).map(async (row, j) => {
      const key = keys[i + j];
      try {
        const type = REFERENCE_ALIASES[key] ?? key;
        const reference = await publicJson(REFERENCE_URL + new URLSearchParams({ type }), fetcher);
        profiles.push(convertWsgProfile(row, reference, revision));
      } catch (e) {
        skipped.push({ key, reason: e instanceof Error ? e.message : String(e) });
      }
    }));
  }
  profiles.sort((a, b) => a.id.localeCompare(b.id));
  return { revision, profiles, skipped };
}

/**
 * Fetches the WSG catalogue and works out which gliders have no profile in the folder.
 * Nothing is written: the pilot is asked first, and only then are the files added.
 */
export async function findMissingWsgProfiles(
  existingIds: () => Promise<string[]>,
  fetcher: typeof fetch = fetch,
): Promise<WsgCatalogResult & { missing: ConvertedWsgProfile[] }> {
  const result = await fetchWsgCatalog(fetcher);
  const have = new Set(await existingIds());
  return { ...result, missing: result.profiles.filter(p => !have.has(p.id)) };
}

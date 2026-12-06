import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import fixture from '../fixtures/wsg-catalog-rev27.json';
import { fetchWsgCatalog, WSG_CATALOG_URL } from '../../adapters/electron/wsg-catalog';

const refs = fixture.references as Record<string, unknown>;

function mockFetch(catalog: unknown = fixture.catalog, references: Record<string, unknown> = refs, seen: string[] = []): typeof fetch {
  return (async (input: URL | RequestInfo, options?: RequestInit) => {
    const url = new URL(String(input));
    seen.push(url.href);
    expect(options?.credentials).toBe('omit');
    expect(url.origin).toBe('https://wesimglide.org');
    const value = url.href === WSG_CATALOG_URL ? catalog : references[url.searchParams.get('type') ?? ''];
    return new Response(value ? JSON.stringify(value) : '', {
      status: value ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

describe('WSG catalogue fetch', () => {
  it('fetches and converts all eleven entries, sending nothing but public URLs', async () => {
    const seen: string[] = [];
    const result = await fetchWsgCatalog(mockFetch(undefined, undefined, seen));
    expect(result.revision).toBe(27);
    expect(result.skipped).toEqual([]);
    expect(result.profiles.map(p => p.id)).toEqual(
      ['as33-15-gf', 'as33-18-gf', 'as33-18-md', 'dg808s-18-tc', 'js3-15-bc', 'js3-15-md',
        'js3-18-bc', 'js3-18-md', 'l13-tc', 's12g-gf', 'szd562-15-61t']);
    expect(seen).toHaveLength(12);
    // The converted profile data matches the bundled files (notes aside).
    const strip = (json: string) => { const { notes: _n, ...d } = JSON.parse(json); return d; };
    for (const p of result.profiles) {
      const bundled = readFileSync(new URL('../../profiles/' + p.id + '.json', import.meta.url), 'utf8');
      expect(strip(p.fileJson)).toEqual(strip(bundled));
    }
  });

  it('skips an entry whose reference is missing or wrong and keeps the rest', async () => {
    const { 'L13-TC': _gone, ...rest } = refs;
    const result = await fetchWsgCatalog(mockFetch(undefined, { ...rest, 'AS33-15-GF': refs['AS33-18-GF'] }));
    expect(result.profiles).toHaveLength(9);
    expect(result.skipped.map(s => s.key).sort()).toEqual(['AS33-15-GF', 'L13-TC']);
  });

  it('rejects a bad, duplicate or unreachable catalogue', async () => {
    await expect(fetchWsgCatalog(mockFetch({ schema: 'nope' }))).rejects.toThrow('Invalid WSG');
    const p = fixture.catalog.profiles[0];
    await expect(fetchWsgCatalog(mockFetch({ ...fixture.catalog, profiles: [p, p] }))).rejects.toThrow('Duplicate');
    await expect(fetchWsgCatalog((async () => { throw Error('offline'); }) as typeof fetch)).rejects.toThrow('offline');
  });

  it('rejects a response that is not JSON or is too large', async () => {
    const notJson = (async () => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    await expect(fetchWsgCatalog(notJson)).rejects.toThrow('unavailable');
    const big = (async () => new Response('x'.repeat(300000), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await expect(fetchWsgCatalog(big)).rejects.toThrow('too large');
  });
});

describe('adding WSG profiles to the profile folder', () => {
  it('adds only gliders with no file and never touches existing files', async () => {
    const { mkdtempSync, writeFileSync, readFileSync: read, readdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { FileProfileStore } = await import('../../adapters/electron/file-store');
    const store = new FileProfileStore(mkdtempSync(join(tmpdir(), 'fh-wsg-add-')));
    writeFileSync(join(store.profilesDir, 'as33-18-gf.json'), '{"pilot":"edited"}');
    writeFileSync(join(store.profilesDir, 'l13-tc.json'), 'not json');
    const { profiles } = await fetchWsgCatalog(mockFetch());
    const added = store.addMissing(profiles);
    expect(added).toHaveLength(9);
    expect(added).not.toContain('as33-18-gf');
    expect(added).not.toContain('l13-tc');
    expect(read(join(store.profilesDir, 'as33-18-gf.json'), 'utf8')).toBe('{"pilot":"edited"}');
    expect(read(join(store.profilesDir, 'l13-tc.json'), 'utf8')).toBe('not json');
    expect(readdirSync(store.profilesDir)).toHaveLength(11);
    // The added files load as ordinary valid pilot profiles.
    const loaded = await store.load('js3-18-md');
    expect(loaded.source).toBe('user');
    expect(store.addMissing(profiles)).toEqual([]);
  });
});

describe('startup pick-up of a glider missing from the profile folder', () => {
  it('offers the one profile a bundled set lacks, adds it only on acceptance, and leaves the other ten alone', async () => {
    const fs = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { FileProfileStore } = await import('../../adapters/electron/file-store');
    const { findWsgChanges } = await import('../../adapters/electron/wsg-catalog');
    const store = new FileProfileStore(fs.mkdtempSync(join(tmpdir(), 'fh-wsg-pickup-')));
    // A folder holding every bundled profile file except DG808S, as if it were not bundled.
    const bundledDir = new URL('../../profiles/', import.meta.url);
    const kept = fs.readdirSync(bundledDir).filter(n => n.endsWith('.json') && n !== 'dg808s-18-tc.json')
      .map(n => ({ id: n.slice(0, -5), fileJson: fs.readFileSync(new URL(n, bundledDir), 'utf8') }));
    expect(kept).toHaveLength(10);
    for (const p of kept) fs.writeFileSync(join(store.profilesDir, p.id + '.json'), p.fileJson);
    const before = new Map(kept.map(p => [p.id, fs.readFileSync(join(store.profilesDir, p.id + '.json'), 'utf8')]));

    const folder = { ids: async () => (await store.list()).map(m => m.id), load: (id: string) => store.load(id) };
    const result = await findWsgChanges(folder, mockFetch());
    expect(result.missing.map(p => p.id)).toEqual(['dg808s-18-tc']);
    expect(result.profiles).toHaveLength(11);
    // Finding it writes nothing: the pilot is asked first.
    expect(fs.readdirSync(store.profilesDir)).toHaveLength(10);
    expect(store.addMissing(result.missing)).toEqual(['dg808s-18-tc']);
    expect(fs.readdirSync(store.profilesDir)).toHaveLength(11);
    const added = await store.load('dg808s-18-tc');
    expect(added.source).toBe('user');
    expect(added.flaps.length).toBe(7);
    for (const [id, text] of before) expect(fs.readFileSync(join(store.profilesDir, id + '.json'), 'utf8')).toBe(text);
    // A second startup has nothing left to offer.
    const again = await findWsgChanges(folder, mockFetch());
    expect(again.missing).toEqual([]);
    expect(again.changed).toEqual([]); // bundled profiles match WSG, so nothing differs
  });

  it("offers an update only for real differences, applies it keeping the pilot's settings, and keeps a backup", async () => {
    const fs = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { FileProfileStore } = await import('../../adapters/electron/file-store');
    const { findWsgChanges } = await import('../../adapters/electron/wsg-catalog');
    const { applyWsgData } = await import('../../core/wsg');
    const store = new FileProfileStore(fs.mkdtempSync(join(tmpdir(), 'fh-wsg-diff-')));
    const bundledDir = new URL('../../profiles/', import.meta.url);
    for (const n of fs.readdirSync(bundledDir).filter(n => n.endsWith('.json')))
      fs.writeFileSync(join(store.profilesDir, n), fs.readFileSync(new URL(n, bundledDir), 'utf8'));
    const edit = (id: string, change: (j: any) => void) => {
      const file = join(store.profilesDir, id + '.json');
      const j = JSON.parse(fs.readFileSync(file, 'utf8')); change(j); fs.writeFileSync(file, JSON.stringify(j, null, 2));
    };
    // A real difference, plus pilot-only changes that must not count, plus an unreadable file.
    edit('as33-18-gf', j => { j.transitions[3].no_ballast_ms += 1; j.match.title_contains = ['AS 33']; j.notes = 'mine'; });
    edit('js3-18-md', j => { j.match.title_contains = ['JS3']; j.notes = 'only my own notes'; j.ballast.dump_minutes = 9; });
    fs.writeFileSync(join(store.profilesDir, 'l13-tc.json'), 'not json');
    const folder = { ids: async () => (await store.list()).map(m => m.id), load: (id: string) => store.load(id) };

    const found = await findWsgChanges(folder, mockFetch());
    expect(found.missing).toEqual([]);
    expect(found.changed.map(c => c.converted.id)).toEqual(['as33-18-gf']);
    expect(found.changed[0].differences).toEqual(['transition speeds']);
    // The same difference, listed on its own so the pilot can take or leave it.
    expect(found.changed[0].items.map(i => i.key)).toEqual(['speed:3:no']);
    expect(found.changed[0].items[0].rows[0].name).toBe('No ballast');
    // Finding it changed nothing on disk.
    expect(fs.existsSync(join(store.profilesDir, 'as33-18-gf.json.bak'))).toBe(false);

    const [change] = found.changed;
    const before = fs.readFileSync(join(store.profilesDir, 'as33-18-gf.json'), 'utf8');
    const next = applyWsgData(await store.load('as33-18-gf'), change.converted.profile);
    const copy = store.backupWithDate('as33-18-gf', new Date(2026, 11, 5, 9, 8, 7));
    expect(copy).toBe('as33-18-gf.bak.20261205-090807');
    // A second copy in the same second gets its own name, and neither is overwritten.
    expect(store.backupWithDate('as33-18-gf', new Date(2026, 11, 5, 9, 8, 7))).toBe('as33-18-gf.bak.20261205-090807-2');
    await store.save(next);
    // The backup is an ordinary profile file: listed, loadable, holding the previous data...
    expect(fs.existsSync(join(store.profilesDir, copy + '.json'))).toBe(true);
    expect((await store.list()).map(m => m.id)).toContain(copy);
    const backup = await store.load(copy!);
    const original = JSON.parse(before);
    expect(backup.id).toBe(copy);
    expect(backup.notes).toContain('Backup of "as33-18-gf"');
    expect(backup.notes).toContain('mine');
    expect(JSON.parse(fs.readFileSync(join(store.profilesDir, copy + '.json'), 'utf8')).transitions).toEqual(original.transitions);
    // ...with its own id and no aircraft titles, so it never competes with the original.
    expect(backup.match.title_contains).toEqual([]);
    expect((await store.load('as33-18-gf')).match.title_contains).toEqual(['AS 33']);
    expect(store.backupWithDate('no-such-profile')).toBeNull();
    const after = await store.load('as33-18-gf');
    expect(after.match.title_contains).toEqual(['AS 33']);
    expect(after.notes).toBe('mine');
    expect(fs.existsSync(join(store.profilesDir, 'as33-18-gf.json.bak'))).toBe(true);
    expect(fs.readFileSync(join(store.profilesDir, 'l13-tc.json'), 'utf8')).toBe('not json');
    expect((await findWsgChanges(folder, mockFetch())).changed).toEqual([]);
  });
});

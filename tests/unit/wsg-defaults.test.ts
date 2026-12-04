import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import fixture from '../fixtures/wsg-catalog-rev27.json';
import { CATALOG_URL, convertWsgProfile, fetchWsgDefaults } from '../../adapters/electron/wsg-defaults';
import { FileProfileStore } from '../../adapters/electron/file-store';
import { PanelRuntime } from '../../app-electron/panel-runtime';
import { PRESETS, presetById } from '../../profiles';

function fixtureFetch(catalog: unknown = fixture.catalog, refs: Record<string, unknown> = fixture.references, rules?: unknown): typeof fetch {
  return (async (input: URL | RequestInfo, options?: RequestInit) => {
    const url = new URL(String(input));
    expect(options?.credentials).toBe('omit');
    expect(url.origin).toBe('https://wesimglide.org');
    const value = url.href === CATALOG_URL ? catalog : url.pathname.endsWith('GetGliderRules.php') ? rules : refs[url.searchParams.get('type') ?? ''];
    return new Response(value ? JSON.stringify(value) : '', { status: value ? 200 : 404,
      headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

function changedCatalog() {
  const copy = structuredClone(fixture.catalog);
  const row = copy.profiles.find(p => p.variantKey === 'AS33-18-GF')!;
  row.bands[3].lightStartKt = 53;
  const newRow = { ...structuredClone(row), variantKey: 'TEST-GLIDER' };
  copy.profiles.push(newRow);
  // WSG catalog revision does not by itself identify every reference change.
  return copy;
}

function changedRefs() {
  const refs = structuredClone(fixture.references);
  const newRef = structuredClone(refs['AS33-18-GF']);
  newRef.glider.gliderKey = 'TEST-GLIDER';
  newRef.glider.displayName = 'Mock new variant';
  refs['AS33-18-GF'].glider.vneTasKph += 1;
  refs['JS3-18-MD'].glider.vneTasKph += 2;
  return {...refs, 'TEST-GLIDER': newRef};
}

describe('anonymous WSG catalog refresh', () => {
  it('converts the captured real feed and all exact references to the eleven original native snapshots', async () => {
    const result = await fetchWsgDefaults(fixtureFetch());
    expect(result.map(p => p.id).sort()).toEqual(PRESETS.map(p => p.id).sort());
    for (const p of result) expect(p.fileJson).toBe(presetById(p.id)!.fileJson);
    expect(result.find(p => p.id === 'l13-tc')?.profile.flaps.map(f => f.label)).toEqual(['Full','Partial','Up']);
  });

  it('rejects a wrong exact variant and inconsistent handle mapping without substituting another aircraft', async () => {
    const row = fixture.catalog.profiles[0];
    expect(() => convertWsgProfile(row, fixture.references['AS33-18-GF'], 27)).toThrow('same WSG variant');
    const bad = structuredClone(row);
    bad.bands[0].handleIndex = 0;
    expect(() => convertWsgProfile(bad, fixture.references['AS33-15-GF'], 27)).toThrow('mapping');
    const refs = { ...fixture.references, 'AS33-15-GF': fixture.references['AS33-18-GF'] };
    const result = await fetchWsgDefaults(fixtureFetch(fixture.catalog, refs));
    expect(result).toHaveLength(10);
    expect(result.some(p => p.id === 'as33-15-gf')).toBe(false);
  });

  it('resolves new published variants through an exact reference alias when their key is ambiguous', async () => {
    const catalog = changedCatalog();
    const { 'TEST-GLIDER': verified, ...refs } = changedRefs();
    const rules = { ok: true, rules: [
      { RuleType:'REGEX', Pattern:'^unknown', GliderKey:'TEST-GLIDER' },
      { RuleType:'EXACT', Pattern:'exact_new_variant', GliderKey:'TEST-GLIDER' },
    ] };
    const result = await fetchWsgDefaults(fixtureFetch(catalog, { ...refs, exact_new_variant: verified }, rules));
    expect(result.find(p => p.id === 'test-glider')).toBeDefined();
  });

  it('fails closed on malformed or offline catalog, rejects duplicates', async () => {
    await expect(fetchWsgDefaults(fixtureFetch({ schema: 'not-catalog' }))).rejects.toThrow('Invalid WSG');
    await expect(fetchWsgDefaults(fixtureFetch({ ...fixture.catalog, profiles: [fixture.catalog.profiles[0], fixture.catalog.profiles[0]] }))).rejects.toThrow('Duplicate');
    await expect(fetchWsgDefaults(async () => { throw Error('offline'); })).rejects.toThrow('offline');
  });

  it('compares full native values, adds new entries, preserves existing edits, and retains the newest persisted official files after restart', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-wsg-defaults-'));
    let store = new FileProfileStore(root);
    const runtime = new PanelRuntime(store, vi.fn(), vi.fn());
    try {
      await runtime.initialize();
      store.registerBundledSeedReceipts();
      const file = (id: string) => path.join(store.profilesDir, id + '.json');
      const original = fs.readFileSync(file('as33-18-gf'), 'utf8');
      const tuned = JSON.parse(fs.readFileSync(file('as33-15-gf'), 'utf8'));
      tuned.notes = 'Pilot tuning';
      const pilotBytes = JSON.stringify(tuned);
      fs.writeFileSync(file('as33-15-gf'), pilotBytes);
      const broken = file('js3-15-bc'); fs.writeFileSync(broken, '{broken');
      expect(store.applyWsgDefaults(await fetchWsgDefaults(fixtureFetch()))).toBe(true);
      expect(store.applyWsgDefaults(await fetchWsgDefaults(fixtureFetch()))).toBe(false);
      const next = await fetchWsgDefaults(fixtureFetch(changedCatalog(), changedRefs()));
      expect(store.applyWsgDefaults(next)).toBe(true);
      expect(store.applyWsgDefaults(next)).toBe(false);
      expect((await store.load('js3-18-md')).vne).not.toBe(presetById('js3-18-md')!.profile.vne);
      await runtime.refresh();
      expect(runtime.getState().profile?.transitions[2].no_ballast_kt).toBe(53);
      expect((await store.load('as33-18-gf')).source).toBe('preset');
      expect(fs.readFileSync(file('as33-18-gf'), 'utf8')).toBe(next.find(p=>p.id==='as33-18-gf')!.fileJson);
      expect(fs.readFileSync(file('as33-18-gf')+'.bak','utf8')).toBe(original);
      expect((await store.load('as33-15-gf')).notes).toBe('Pilot tuning');
      expect(fs.readFileSync(file('as33-15-gf'), 'utf8')).toBe(pilotBytes);
      expect((await store.list()).find(m => m.id === 'js3-15-bc')?.error).toBeTruthy();
      expect(fs.readFileSync(broken, 'utf8')).toBe('{broken');
      expect((await store.load('test-glider')).id).toBe('test-glider');
      expect(fs.readFileSync(file('test-glider'),'utf8')).toBe(next.find(p=>p.id==='test-glider')!.fileJson);
      const metas = await store.list();
      expect(metas.filter(m=>m.id==='test-glider')).toHaveLength(1);
      expect(metas.find(m=>m.id==='test-glider')).toMatchObject({source:'preset',filename:'test-glider.json'});
      const official = fs.readFileSync(file('test-glider'),'utf8');
      const receipt = fs.readFileSync(file('test-glider')+'.wsg-origin','utf8');
      await store.save(await store.load('test-glider'));
      expect(fs.readFileSync(file('test-glider'),'utf8')).toBe(official);
      expect(fs.readFileSync(file('test-glider')+'.wsg-origin','utf8')).toBe(receipt);
      expect((await store.load('test-glider')).source).toBe('preset');
      expect(fs.existsSync(file('test-glider')+'.bak')).toBe(false);
      const edited = await store.load('as33-18-gf');
      edited.notes = 'My exact variant tuning'; await store.save(edited);
      const saved = fs.readFileSync(file(edited.id), 'utf8');
      expect((await store.load(edited.id)).source).toBe('user');
      expect(store.applyWsgDefaults(await fetchWsgDefaults(fixtureFetch()))).toBe(true);
      expect(fs.readFileSync(file(edited.id), 'utf8')).toBe(saved);
      expect((await store.load(edited.id)).notes).toBe(edited.notes);
      // The canonical new file remains available offline, not a separate cache.
      await runtime.selectProfile('as33-18-gf', true); await runtime.flush();
      store = new FileProfileStore(root);
      expect((await store.load(edited.id)).notes).toBe(edited.notes);
      expect((await store.load('l13-tc')).source).toBe('preset');
      expect((await store.load('js3-18-md')).vne).toBe(presetById('js3-18-md')!.profile.vne);
      expect((await store.load('test-glider')).source).toBe('preset');
      expect(fs.readFileSync(file('test-glider'),'utf8')).toBe(official);
    } finally { await runtime.flush(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('retains and refreshes the official reference behind a pre-existing non-bundled customization, then restores offline', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-wsg-custom-ref-'));
    try {
      let store = new FileProfileStore(root);
      const id = 'test-glider';
      const filename = path.join(store.profilesDir, id + '.json');
      const ref = path.join(root, 'wsg-official', id + '.json');
      const catalog = changedCatalog(), refs = changedRefs();
      const defaults = await fetchWsgDefaults(fixtureFetch(catalog, refs));
      const official = defaults.find(p => p.id === id)!;
      const custom = JSON.parse(official.fileJson);
      custom.notes = 'Existing pilot customization before WSG published this glider';
      custom.transitions[2].no_ballast_ms = 28.01;
      const bytes = JSON.stringify(custom);
      fs.writeFileSync(filename, bytes, {flag: 'wx'});
      expect(store.applyWsgDefaults(defaults)).toBe(true);
      expect(fs.readFileSync(ref, 'utf8')).toBe(official.fileJson);
      expect(fs.readFileSync(filename, 'utf8')).toBe(bytes);
      expect((await store.list()).filter(m=>m.id===id)).toEqual([
        expect.objectContaining({id, source:'user', hasOfficialDefault:true})]);
      expect((await store.load(id)).notes).toBe(custom.notes);

      catalog.profiles.find(p=>p.variantKey==='TEST-GLIDER')!.bands[3].lightStartKt = 55;
      const updated = await fetchWsgDefaults(fixtureFetch(catalog, refs));
      const newOfficial = updated.find(p=>p.id===id)!;
      expect(store.applyWsgDefaults(updated)).toBe(true);
      expect(store.applyWsgDefaults(updated)).toBe(false);
      expect(fs.readFileSync(ref, 'utf8')).toBe(newOfficial.fileJson);
      expect(fs.readFileSync(filename, 'utf8')).toBe(bytes);
      await store.save({...newOfficial.profile, notes:'another import'}, {importIfUnowned:true});
      expect(fs.readFileSync(filename, 'utf8')).toBe(bytes);
      store = new FileProfileStore(root); // no fetch
      expect((await store.load(id)).source).toBe('user');
      expect(await store.resetToOfficial(id)).toBe(true);
      expect(fs.readFileSync(filename, 'utf8')).toBe(newOfficial.fileJson);
      expect(fs.readFileSync(filename+'.custom.bak', 'utf8')).toBe(bytes);
      expect((await store.load(id)).source).toBe('preset');
      expect((await store.load(id)).transitions[2].no_ballast_kt).toBe(55);
      expect((await store.list()).filter(m=>m.id===id)).toHaveLength(1);
      // A new meaningful save detaches this exact ID again.
      await store.save({...await store.load(id), notes:'Second customization'});
      expect((await store.load(id)).source).toBe('user');
      expect(store.applyWsgDefaults(updated)).toBe(false);
      expect((await store.load(id)).notes).toBe('Second customization');
      expect(fs.readdirSync(store.profilesDir).filter(n=>n.endsWith('.tmp'))).toEqual([]);
    } finally { fs.rmSync(root, {recursive:true, force:true}); }
  });

  it('updates an untouched discovered profile in place and protects an ambiguous or malformed canonical file', async () => {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'fh-wsg-owned-refresh-'));
    try {
      const store=new FileProfileStore(root);
      const catalog=changedCatalog(), refs=changedRefs();
      const first=(await fetchWsgDefaults(fixtureFetch(catalog,refs))).find(p=>p.id==='test-glider')!;
      const file=path.join(store.profilesDir,'test-glider.json');
      expect(store.applyWsgDefaults([first])).toBe(true);
      const previous=fs.readFileSync(file,'utf8');
      catalog.profiles.find(p=>p.variantKey==='TEST-GLIDER')!.bands[3].lightStartKt=55;
      const next=(await fetchWsgDefaults(fixtureFetch(catalog,refs))).find(p=>p.id==='test-glider')!;
      expect(store.applyWsgDefaults([next])).toBe(true);
      expect(fs.readFileSync(file,'utf8')).toBe(next.fileJson);
      expect(fs.readFileSync(file+'.bak','utf8')).toBe(previous);
      const mtime=fs.statSync(file).mtimeMs;
      expect(store.applyWsgDefaults([next])).toBe(false);
      expect(fs.statSync(file).mtimeMs).toBe(mtime);
      fs.writeFileSync(file, '{invalid user file');
      expect(store.applyWsgDefaults([first])).toBe(true); // managed reference, not canonical file
      expect(fs.readFileSync(file,'utf8')).toBe('{invalid user file');
      expect((await store.list()).find(m=>m.id===first.id)?.error).toBeTruthy();
      expect(fs.readdirSync(store.profilesDir).filter(n=>n.endsWith('.json'))).toEqual(['test-glider.json']);
      expect(fs.readdirSync(store.profilesDir).filter(n=>n.endsWith('.tmp'))).toEqual([]);
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
  });

  it('preserves the last native file across a future bundled snapshot change until a successful refresh', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-wsg-origin-'));
    const store = new FileProfileStore(root);
    const preset = presetById('as33-18-gf')!;
    const previous = { fileJson: preset.fileJson, profile: preset.profile };
    try {
      await store.save(preset.profile, { seedPreset: true });
      store.registerBundledSeedReceipts();
      const file = path.join(store.profilesDir, preset.id + '.json');
      const original = fs.readFileSync(file, 'utf8');
      const updated = (await fetchWsgDefaults(fixtureFetch(changedCatalog(), changedRefs()))).find(p => p.id === preset.id)!;
      preset.fileJson = updated.fileJson; preset.profile = updated.profile;
      expect((await new FileProfileStore(root).load(preset.id)).transitions[2].no_ballast_kt).toBe(51.3);
      expect((await new FileProfileStore(root).load(preset.id)).source).toBe('preset');
      expect(fs.readFileSync(file, 'utf8')).toBe(original);
      const local = JSON.parse(original); local.notes = 'Changed outside Flap Happy';
      fs.writeFileSync(file, JSON.stringify(local));
      expect((await new FileProfileStore(root).load(preset.id)).notes).toBe(local.notes);
    } finally {
      Object.assign(preset, previous);
      fs.rmSync(root, {recursive: true, force: true});
    }
  });

  it('leaves a missing previously selected new profile unavailable until fetched again', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-wsg-defaults-'));
    const store = new FileProfileStore(root);
    const settings = await store.getSettings(); settings.last_profile_id = 'test-glider'; await store.setSettings(settings);
    const runtime = new PanelRuntime(store, vi.fn(), vi.fn());
    try {
      await runtime.initialize();
      expect(runtime.getState().profile).toBeNull();
      expect((await runtime.settings()).last_profile_id).toBe('test-glider');
      store.applyWsgDefaults(await fetchWsgDefaults(fixtureFetch(changedCatalog(), changedRefs())));
      await runtime.refresh();
      expect(runtime.getState().profile?.id).toBe('test-glider');
    } finally { await runtime.flush(); fs.rmSync(root, {recursive: true, force: true}); }
  });
});

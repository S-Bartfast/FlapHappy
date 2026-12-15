import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/wsg-catalog-rev27.json';
import { MemoryProfileStore } from '../../adapters/simulated/memory-store';
import { cloneProfile } from '../../core/profile';
import { selectProfileId } from '../../core/select';
import { defaultSettings } from '../../core/settings';
import { applyWsgData, convertWsgProfile, wsgChanges, wsgDifferences } from '../../core/wsg';
import { PRESETS } from '../../profiles';

const referenceAlias: Record<string, string> = { 'AS33-18-MD': 'as33', 'JS3-15-BC': 'bc_js3-15', 'JS3-18-BC': 'bc_js3_18m' };
const refs = fixture.references as Record<string, unknown>;
const wsg = (key: string) => convertWsgProfile(fixture.catalog.profiles.find(r => r.variantKey === key)!, refs[referenceAlias[key] ?? key], fixture.catalog.revision).profile;

describe('aircraft titles live in the profiles', () => {
  it('selects each bundled glider from its simulator livery title', async () => {
    const metas = await new MemoryProfileStore(PRESETS.map(p => ({ ...p.profile, source: 'user' as const }))).list();
    const st = defaultSettings();
    st.last_profile_id = 'as33-18-gf';
    const pick = (title: string | null) => selectProfileId(metas, st, title);
    for (const livery of ['WHITE', 'SSC', 'MARTINI', 'SHARK', 'WSG', 'DIAMONDS']) expect(pick('Jonker JS3 (18m) ' + livery)).toBe('js3-18-bc');
    expect(pick('AS 33 Me (15m)')).toBe('as33-15-gf');
    expect(pick('AS 33 Me (18m)')).toBe('as33-18-gf');
    expect(pick('AS-33me B21')).toBe('as33-18-md');
    expect(pick('DG808S Red Bull')).toBe('dg808s-18-tc');
    expect(pick('Diana2')).toBe('szd562-15-61t');
    expect(pick('LET L-13 Blanik Stock')).toBe('l13-tc');
    expect(pick('S12-G: Passengers')).toBe('s12g-gf');
    expect(pick('S12-G: 1')).toBe('s12g-gf');
  });

  it('has no profile for an aircraft nothing claims, never the last-used one', async () => {
    const metas = await new MemoryProfileStore(PRESETS.map(p => ({ ...p.profile, source: 'user' as const }))).list();
    const st = defaultSettings();
    st.last_profile_id = 'as33-18-gf';
    // The JS3 15m and Madolo liveries have no confirmed title yet.
    expect(selectProfileId(metas, st, 'Jonker JS3 (15m) Something')).toBeNull();
    expect(selectProfileId(metas.filter(m => m.id !== 's12g-gf'), st, 'S12-G: Passengers')).toBeNull();
    expect(selectProfileId(metas, st, null)).toBe('as33-18-gf'); // no title known yet
    st.active_by_title['Jonker JS3 (15m) Something'] = 'js3-15-bc';
    expect(selectProfileId(metas, st, 'Jonker JS3 (15m) Something')).toBe('js3-15-bc'); // the pilot's choice
  });

  it('offers the titles to a profile that lacks them, as a difference the pilot can decline', () => {
    const official = wsg('AS33-18-GF');
    const mine = cloneProfile(official);
    mine.match.title_contains = [];
    expect(wsgDifferences(mine, official)).toEqual(['aircraft titles']);
    const [item] = wsgChanges(mine, official);
    expect(item.key).toBe('titles');
    expect(item.rows[0].wsg).toEqual({ t: 'text', v: 'AS 33 Me (18m)' });
    expect(applyWsgData(mine, official, ['titles']).match.title_contains).toEqual(['AS 33 Me (18m)']);
    expect(applyWsgData(mine, official, []).match.title_contains).toEqual([]);
    expect(wsgDifferences(applyWsgData(mine, official), official)).toEqual([]);
  });

  it('never counts the pilot\'s own entries as a difference, and keeps them on update', () => {
    const official = wsg('AS33-18-GF');
    const broader = cloneProfile(official);
    broader.match.title_contains = ['AS 33'];                        // already matches the WSG title
    expect(wsgDifferences(broader, official)).toEqual([]);
    const other = cloneProfile(official);
    other.match.title_contains = ['My own livery'];                  // does not
    expect(wsgDifferences(other, official)).toEqual(['aircraft titles']);
    expect(applyWsgData(other, official).match.title_contains).toEqual(['My own livery', 'AS 33 Me (18m)']);
    expect(wsgDifferences(cloneProfile(wsg('JS3-18-MD')), wsg('JS3-18-MD'))).toEqual([]); // no confirmed title, nothing to offer
  });
});

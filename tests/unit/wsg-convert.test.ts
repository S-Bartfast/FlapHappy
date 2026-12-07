import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import fixture from '../fixtures/wsg-catalog-rev27.json';
import { applyWsgData, convertWsgProfile, wsgChanges, wsgDifferences, wsgUpdateProblems } from '../../core/wsg';
import { validateProfile } from '../../core/validate';
import { cloneProfile, exportProfileJson, parseProfileJson } from '../../core/profile';

// Catalogue keys whose reference is requested under a different name.
const referenceAlias: Record<string, string> = {
  'AS33-18-MD': 'as33', 'JS3-15-BC': 'bc_js3-15', 'JS3-18-BC': 'bc_js3_18m',
};
const refs = fixture.references as Record<string, unknown>;
const rows = fixture.catalog.profiles;
const refFor = (key: string) => refs[referenceAlias[key] ?? key];

/** Native data without the free-text provenance note. */
function data(json: string): unknown {
  const { notes: _notes, ...rest } = JSON.parse(json);
  return rest;
}

describe('WSG catalogue to Flap Happy profile conversion', () => {
  for (const row of rows) {
    it('converts ' + row.variantKey + ' to the bundled profile', () => {
      const out = convertWsgProfile(row, refFor(row.variantKey), fixture.catalog.revision);
      expect(out.id).toBe(row.variantKey.toLowerCase());
      const bundled = readFileSync(new URL('../../profiles/' + out.id + '.json', import.meta.url), 'utf8');
      expect(data(out.fileJson)).toEqual(data(bundled));
      expect(JSON.parse(out.fileJson).notes).toContain('catalog revision ' + fixture.catalog.revision);
    });
  }

  it('keeps TAS VNE, hidden transitions and flap labels', () => {
    const row = rows.find(r => r.variantKey === 'L13-TC')!;
    const { profile } = convertWsgProfile(row, refFor('L13-TC'), 27);
    expect(profile.vne_kind).toBe('tas');
    expect(profile.flaps.map(f => f.label)).toEqual(['Full', 'Partial', 'Up']);
    const as33 = convertWsgProfile(rows.find(r => r.variantKey === 'AS33-18-GF')!, refFor('AS33-18-GF'), 27);
    expect(as33.profile.transitions.map(t => !!t.exclude_from_display))
      .toEqual([true, true, false, false, false, false, false]);
  });

  it('allows a missing stall pair but not half of one', () => {
    const row = structuredClone(rows[1]) as Record<string, unknown>;
    const ref = refFor(rows[1].variantKey);
    delete row.lightStallIasKph; delete row.heavyStallIasKph;
    expect(JSON.parse(convertWsgProfile(row, ref, 27).fileJson).vs_min)
      .toEqual({ no_ballast_ms: null, max_ballast_ms: null });
    row.lightStallIasKph = 70;
    expect(() => convertWsgProfile(row, ref, 27)).toThrow();
  });

  it('refuses a reference for a different variant or a mismatched flap mapping', () => {
    expect(() => convertWsgProfile(rows[0], refFor('AS33-18-GF'), 27)).toThrow('same WSG variant');
    const bad = structuredClone(rows[0]);
    bad.bands[0].handleIndex = 0;
    expect(() => convertWsgProfile(bad, refFor(rows[0].variantKey), 27)).toThrow('mapping');
    const relabelled = structuredClone(rows[0]);
    relabelled.bands[1].label = 'X';
    expect(() => convertWsgProfile(relabelled, refFor(rows[0].variantKey), 27)).toThrow('mapping');
  });

  it('refuses malformed entries', () => {
    const ref = refFor(rows[0].variantKey);
    expect(() => convertWsgProfile(null, ref, 27)).toThrow();
    expect(() => convertWsgProfile({ ...rows[0], variantKey: '../evil' }, ref, 27)).toThrow('key');
    expect(() => convertWsgProfile({ ...rows[0], schema: 'other' }, ref, 27)).toThrow('Invalid WSG');
    expect(() => convertWsgProfile({ ...rows[0], heavyWeightKg: 1 }, ref, 27)).toThrow('weight');
    expect(() => convertWsgProfile({ ...rows[0], bands: rows[0].bands.slice(1) }, ref, 27)).toThrow('Invalid WSG');
  });
});

describe('comparing a profile with its WSG version', () => {
  const row = rows.find(r => r.variantKey === 'AS33-18-GF')!;
  const wsg = () => convertWsgProfile(row, refFor('AS33-18-GF'), 27).profile;

  it('finds no difference in an identical profile, or one changed only by the pilot or by saving', () => {
    const mine = cloneProfile(wsg());
    expect(wsgDifferences(mine, wsg())).toEqual([]);
    mine.match.title_contains = ['AS 33'];
    mine.notes = 'my own notes';
    mine.ballast.dump_minutes = 9;
    mine.current_flap = { source: 'lvar', lvar_name: 'L:FLAP', manual_fallback: true };
    // Saving and reloading through the editor's own format must not look like an edit either.
    const reloaded = parseProfileJson(exportProfileJson(mine)).profile!;
    expect(wsgDifferences(reloaded, wsg())).toEqual([]);
  });

  it('compares and applies exact native speeds even when working knots coincide', () => {
    const official = wsg();
    const raw = JSON.parse(exportProfileJson(official));
    const originalVne = raw.vne_ms;
    const offset = (value: number) => {
      const knots = Math.round(value * 3600 / 1852 * 10);
      const plus = Math.round((value + 0.01) * 100) / 100;
      return Math.round(plus * 3600 / 1852 * 10) === knots ? plus : Math.round((value - 0.01) * 100) / 100;
    };
    raw.vne_ms = offset(raw.vne_ms);
    raw.transitions[3].no_ballast_ms = offset(raw.transitions[3].no_ballast_ms);
    const mine = parseProfileJson(JSON.stringify(raw)).profile!;
    expect(mine.vne).toBe(official.vne);
    expect(mine.transitions[3].no_ballast_kt).toBe(official.transitions[3].no_ballast_kt);
    expect(wsgDifferences(mine, official)).toEqual(['transition speeds', 'Vne']);
    const updated = applyWsgData(mine, official);
    const stored = JSON.parse(exportProfileJson(updated));
    expect(stored.vne_ms).toBe(originalVne);
    expect(stored.transitions[3]).toEqual(JSON.parse(exportProfileJson(official)).transitions[3]);
    expect(wsgDifferences(updated, official)).toEqual([]);
  });

  it('names what differs', () => {
    const mine = cloneProfile(wsg());
    mine.transitions[3].no_ballast_kt = mine.transitions[3].no_ballast_kt! + 1;
    mine.transitions[0].exclude_from_display = false;
    mine.flaps[1].label = 'X';
    mine.vne = mine.vne! + 5;
    mine.weight_kg.heavy = 650;
    mine.vs_min.no_ballast_kt = null;
    expect(wsgDifferences(mine, wsg()).sort()).toEqual(
      ['Vne', 'flap names', 'hidden transitions', 'stall speeds', 'transition speeds', 'weights']);
    const fewer = cloneProfile(wsg());
    fewer.flaps.pop(); fewer.transitions.pop(); fewer.handle_count = fewer.flaps.length;
    expect(wsgDifferences(fewer, wsg())).toContain('flap names');
    expect(wsgDifferences(fewer, wsg())).toContain('transition speeds');
  });

  it("updating takes only the WSG data and keeps the pilot's own settings", () => {
    const mine = cloneProfile(wsg());
    mine.transitions[3].no_ballast_kt = 1;
    mine.vne = 1;
    mine.match.title_contains = ['AS 33'];
    mine.notes = 'my own notes';
    mine.ballast.dump_minutes = 9;
    mine.id = 'my-as33';
    const updated = applyWsgData(mine, wsg());
    expect(wsgDifferences(updated, wsg())).toEqual([]);
    expect(updated.id).toBe('my-as33');
    expect(updated.match.title_contains).toEqual(['AS 33']);
    expect(updated.notes).toBe('my own notes');
    expect(updated.ballast.dump_minutes).toBe(9);
    expect(mine.vne).toBe(1); // the original is untouched
  });
});

describe('each difference on its own', () => {
  const row = rows.find(r => r.variantKey === 'AS33-18-GF')!;
  const wsg = () => convertWsgProfile(row, refFor('AS33-18-GF'), 27).profile;
  const edited = () => {
    const mine = cloneProfile(wsg());
    mine.flaps[1].label = 'X';
    mine.transitions[3].no_ballast_kt = mine.transitions[3].no_ballast_kt! + 2;
    mine.transitions[2].max_ballast_kt = mine.transitions[2].max_ballast_kt! + 2;
    mine.transitions[0].exclude_from_display = !mine.transitions[0].exclude_from_display;
    mine.vne = mine.vne! + 5;
    mine.weight_kg.heavy = 650;
    mine.vs_min.no_ballast_kt = null;
    return mine;
  };

  it('lists nothing for an identical profile, and agrees with the short list for a changed one', () => {
    expect(wsgChanges(cloneProfile(wsg()), wsg())).toEqual([]);
    const mine = edited();
    const items = wsgChanges(mine, wsg());
    expect(items.map(i => i.key)).toEqual(['flap:1', 'hidden:0', 'speed:2:max', 'speed:3:no', 'stall:no', 'vne', 'weights:heavy']);
    const groups: string[] = [];
    for (const i of items) if (groups.indexOf(i.group) < 0) groups.push(i.group);
    expect(groups.sort()).toEqual(wsgDifferences(mine, wsg()).sort());
    const fewer = cloneProfile(wsg());
    fewer.flaps.pop(); fewer.transitions.pop(); fewer.handle_count = fewer.flaps.length;
    expect(wsgChanges(fewer, wsg()).map(i => i.key)).toEqual(['layout']);
    expect(wsgDifferences(fewer, wsg()).length).toBeGreaterThan(0);
  });

  it('shows your value and the WSG value for each', () => {
    const items = wsgChanges(edited(), wsg());
    const speed = items.find(i => i.key === 'speed:3:no')!;
    expect(speed.rows).toHaveLength(1);
    expect(speed.rows[0].name).toBe('No ballast');
    expect(speed.rows[0].yours).toEqual({ t: 'kt', v: edited().transitions[3].no_ballast_kt });
    expect(speed.rows[0].wsg).toEqual({ t: 'kt', v: wsg().transitions[3].no_ballast_kt });
    expect(items.find(i => i.key === 'flap:1')!.rows[0]).toEqual({ name: 'Name', yours: { t: 'text', v: 'X' }, wsg: { t: 'text', v: wsg().flaps[1].label } });
    // One value per entry, so each can be taken on its own.
    for (const i of items) expect(i.rows).toHaveLength(1);
    expect(items.find(i => i.key === 'weights:heavy')!.rows[0].name).toBe('Heavy');
  });

  it('keeps exact native speeds when accepting individual WSG differences', () => {
    const raw = JSON.parse(exportProfileJson(wsg()));
    const mineRaw = JSON.parse(JSON.stringify(raw));
    raw.vs_min.no_ballast_ms = 28.31;
    raw.transitions[0].no_ballast_ms = 29.31;
    raw.transitions[0].max_ballast_ms = 30.31;
    raw.vne_ms = 75.31;
    mineRaw.vs_min.no_ballast_ms = 28.29;
    mineRaw.transitions[0].no_ballast_ms = 29.29;
    mineRaw.transitions[0].max_ballast_ms = 30.29;
    mineRaw.vne_ms = 75.29;
    const mine = parseProfileJson(JSON.stringify(mineRaw)).profile!;
    const theirs = parseProfileJson(JSON.stringify(raw)).profile!;
    expect(wsgChanges(mine, theirs).map(i => i.key)).toEqual(['speed:0:no', 'speed:0:max', 'stall:no', 'vne']);
    const out = JSON.parse(exportProfileJson(applyWsgData(mine, theirs, ['speed:0:no', 'stall:no', 'vne'])));
    expect(out.transitions[0].no_ballast_ms).toBe(29.31);
    expect(out.transitions[0].max_ballast_ms).toBe(30.29);
    expect(out.vs_min.no_ballast_ms).toBe(28.31);
    expect(out.vne_ms).toBe(75.31);
    expect(JSON.parse(exportProfileJson(mine)).transitions[0].no_ballast_ms).toBe(29.29);
  });
  it('takes only the ticked differences and leaves the rest as they are', () => {
    const mine = edited();
    const out = applyWsgData(mine, wsg(), ['speed:3:no', 'vne']);
    expect(out.transitions[3].no_ballast_kt).toBe(wsg().transitions[3].no_ballast_kt);
    expect(out.vne).toBe(wsg().vne);
    expect(out.flaps[1].label).toBe('X');
    expect(out.transitions[2].max_ballast_kt).toBe(mine.transitions[2].max_ballast_kt);
    expect(out.transitions[0].exclude_from_display).toBe(mine.transitions[0].exclude_from_display);
    expect(out.weight_kg.heavy).toBe(650);
    expect(out.vs_min.no_ballast_kt).toBeNull();
    expect(wsgChanges(out, wsg()).map(i => i.key).sort()).toEqual(['flap:1', 'hidden:0', 'speed:2:max', 'stall:no', 'weights:heavy']);
    expect(mine.vne).not.toBe(wsg().vne); // the original is untouched
  });

  it('taking every listed difference is the same as a full update', () => {
    const mine = edited();
    const all = applyWsgData(mine, wsg(), wsgChanges(mine, wsg()).map(i => i.key));
    expect(wsgChanges(all, wsg())).toEqual([]);
    expect(all.id).toBe(mine.id);
    expect(applyWsgData(mine, wsg(), [])).toEqual(mine);
  });

  it('flags a selection that breaks the profile, even though both profiles are valid alone', () => {
    // Mine has transitions of 59.4 and 69.6 kt; WeSimGlide's are 75 and 80 kt.
    const theirs = wsg();
    theirs.transitions[3].no_ballast_kt = 75; theirs.transitions[4].no_ballast_kt = 80; theirs.transitions[5].no_ballast_kt = 90;
    const mine = wsg();
    expect(validateProfile(mine).ok).toBe(true);
    expect(validateProfile(theirs).ok).toBe(true);
    // Only the first: 75 then 69.6 is not ascending.
    const onlyFirst = applyWsgData(mine, theirs, ['speed:3:no']);
    const problems = wsgUpdateProblems(mine, onlyFirst);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).toContain('must be above');
    // The other selections are fine.
    expect(wsgUpdateProblems(mine, applyWsgData(mine, theirs, ['speed:3:no', 'speed:4:no', 'speed:5:no']))).toEqual([]);
    expect(wsgUpdateProblems(mine, applyWsgData(mine, theirs, ['speed:5:no']))).toEqual([]);
    expect(wsgUpdateProblems(mine, applyWsgData(mine, theirs, wsgChanges(mine, theirs).map(i => i.key)))).toEqual([]);
  });

  it('does not count errors the profile already had', () => {
    const theirs = wsg();
    const mine = wsg();
    mine.transitions[3].no_ballast_kt = 75; // already out of order against the next transition
    expect(validateProfile(mine).ok).toBe(false);
    theirs.vne = theirs.vne! + 5;
    expect(wsgUpdateProblems(mine, applyWsgData(mine, theirs, ['vne']))).toEqual([]);
    // Taking WSG's own value for that transition repairs it.
    expect(wsgUpdateProblems(mine, applyWsgData(mine, wsg(), ['speed:3:no']))).toEqual([]);
  });

  it('takes a changed layout together with its transitions, or not at all', () => {
    const fewer = cloneProfile(wsg());
    fewer.notes = 'mine';
    fewer.flaps.pop(); fewer.transitions.pop(); fewer.handle_count = fewer.flaps.length;
    const out = applyWsgData(fewer, wsg(), ['layout']);
    expect(out.flaps).toHaveLength(wsg().flaps.length);
    expect(out.transitions).toHaveLength(wsg().transitions.length);
    expect(out.notes).toBe('mine');
    expect(wsgChanges(out, wsg())).toEqual([]);
    expect(applyWsgData(fewer, wsg(), []).flaps).toHaveLength(fewer.flaps.length);
  });
});

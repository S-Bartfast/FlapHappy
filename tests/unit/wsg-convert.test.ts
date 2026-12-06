import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import fixture from '../fixtures/wsg-catalog-rev27.json';
import { applyWsgData, convertWsgProfile, wsgDifferences } from '../../core/wsg';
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

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseProfileJson, handleIndexOf } from '../../core/profile';
import { validateProfile } from '../../core/validate';

const variants = [
  ['as33-15-gf', 8], ['as33-18-gf', 8], ['as33-18-md', 8],
  ['dg808s-18-tc', 7], ['js3-15-bc', 6], ['js3-15-md', 6],
  ['js3-18-bc', 6], ['js3-18-md', 6], ['l13-tc', 3],
  ['s12g-gf', 6], ['szd562-15-61t', 7],
] as const;

describe('published WSG profile snapshots', () => {
  for (const [id, count] of variants) {
    it('loads and validates ' + id, () => {
      const text = readFileSync(new URL('../../profiles/' + id + '.json', import.meta.url), 'utf8');
      const raw = JSON.parse(text);
      expect(raw.schema).toBe('flaphappy.profile/3');
      expect(raw.id).toBe(id);
      expect(raw.units).toBe('ms');
      expect(raw.handle_count).toBe(count);
      expect(raw.flaps.map((row: {handle_index:number}) => row.handle_index)).toEqual(
        Array.from({length:count}, (_, i) => count - 1 - i));
      expect(raw.transitions).toHaveLength(count - 1);
      expect(raw.vne_ms).toBeGreaterThan(0);
      expect(raw.vne_kind).toBe('tas');
      const result = parseProfileJson(text);
      expect(result.errors).toEqual([]);
      const p = result.profile!;
      expect(p.vne_kind).toBe('tas');
      expect(p.flaps.map((row, i) => handleIndexOf(p, i))).toEqual(
        raw.flaps.map((row: {handle_index:number}) => row.handle_index));
      expect(p.transitions.map(row => !!row.exclude_from_display)).toEqual(
        raw.transitions.map((row: {exclude_from_display?:boolean}) => !!row.exclude_from_display));
      expect(p.weight_kg).toEqual(raw.weight_kg);
      expect(validateProfile(p).errors).toEqual([]);
      if (id === 'l13-tc') expect(p.flaps.map(row => row.label)).toEqual(['Full','Partial','Up']);
    });
  }
});

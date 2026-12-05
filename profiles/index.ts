import as3318 from './as33-18-gf.json';
import as3315 from './as33-15-gf.json';
import js318 from './js3-18-bc.json';
import as3318md from './as33-18-md.json';
import dg808s from './dg808s-18-tc.json';
import js315bc from './js3-15-bc.json';
import js315md from './js3-15-md.json';
import js318md from './js3-18-md.json';
import l13 from './l13-tc.json';
import s12g from './s12g-gf.json';
import diana2 from './szd562-15-61t.json';
import { normalizeProfile } from '../core/profile';
import type { Profile } from '../core/types';

export interface Preset {
  id: string;
  label: string;
  profile: Profile;
  /** Exact bundled JSON for creating a pilot-owned copy without a unit round-trip. */
  fileJson: string;
}

function load(raw: unknown, label: string): Preset {
  const r = normalizeProfile(raw);
  if (!r.profile) throw new Error(`Bad built-in preset "${label}": ${r.errors.join('; ')}`);
  r.profile.source = 'preset';
  return { id: r.profile.id, label, profile: r.profile, fileJson: JSON.stringify({ ...(raw as object), source: 'user' }, null, 2) + '\n' };
}

export const PRESETS: Preset[] = [
  load(as3315, 'AS33-15-GF'),
  load(as3318, 'AS33-18-GF'),
  load(as3318md, 'AS33-18-MD'),
  load(dg808s, 'DG808S-18-TC'),
  load(diana2, 'SZD562-15-61T'),
  // load(js315bc, 'JS3-15-BC'),
  // load(js315md, 'JS3-15-MD'),
  // load(js318, 'JS3-18-BC'),
  load(js318md, 'JS3-18-MD'),
  load(l13, 'L13-TC'),
  load(s12g, 'S12G-GF'),
];

export function presetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

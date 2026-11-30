import as3318 from './as33-18-gf.json';
import as3315 from './as33-15-gf.json';
import js318 from './js3-18-bc.json';
import { normalizeProfile } from '../core/profile';
import type { Profile } from '../core/types';

export interface Preset {
  id: string;
  label: string;
  profile: Profile;
}

function load(raw: unknown, label: string): Preset {
  const r = normalizeProfile(raw);
  if (!r.profile) throw new Error(`Bad built-in preset "${label}": ${r.errors.join('; ')}`);
  r.profile.source = 'preset';
  return { id: r.profile.id, label, profile: r.profile };
}

export const PRESETS: Preset[] = [
  load(as3318, 'AS33-18-GF'),
  load(as3315, 'AS33-15-GF'),
  load(js318, 'JS3-18-BC'),
];

export function presetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

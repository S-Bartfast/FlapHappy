import as3318 from './as33-18-gf.json';
import as3315 from './as33-15-gf.json';
import js318 from './js3-18-bc.json';
import { cloneProfile, normalizeProfile } from '../core/profile';
import { resolveWsgAlias } from '../core/wsg-reference';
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

/** Verified literal aliases from WSG GetGliderRules.php,
 * 2026-12-01. Only the three profiles actually shipped in this release.
 * No bare type or title substring can select a bundled reference. */
const bundledRules={ok:true,gliders:PRESETS.map(p=>({GliderKey:p.label})),rules:[
  {RuleType:'EXACT',Pattern:'gotfriends_schleicher_as_33_me_18m',GliderKey:'AS33-18-GF'},
  {RuleType:'EXACT',Pattern:'gotfriends_schleicher_as_33_me_15m',GliderKey:'AS33-15-GF'},
  {RuleType:'EXACT',Pattern:'bc_js3_18m',GliderKey:'JS3-18-BC'},
  {RuleType:'EXACT',Pattern:'bc_js3-18',GliderKey:'JS3-18-BC'},
  {RuleType:'EXACT',Pattern:'bc_js3_18',GliderKey:'JS3-18-BC'},
]};
const spans:Record<string,number>={'AS33-18-GF':18,'AS33-15-GF':15,'JS3-18-BC':18};

export function bundledById(id:string):Profile|null {
  const preset=presetById(id.toLowerCase());
  if(!preset)return null;
  const profile=cloneProfile(preset.profile);
  profile.id='Bundled:'+preset.id;
  profile.bundledDefault=true;
  // The shipped files explicitly document VNE as TAS. This branch retains
  // the number as display geometry, never an actual IAS overspeed limit.
  profile.wsgReference={variantKey:preset.label,visualMaxKt:profile.vne};
  profile.vne=null;
  return profile;
}

export function bundledForAircraft(container:string|null,span:number|null,count:number|null):Profile|null {
  if(!container||span===null||count===null)return null;
  const exact=resolveWsgAlias(container,span,bundledRules);
  if(!exact||Math.abs(spans[exact.key]-span)>0.1)return null;
  const profile=bundledById(exact.key);
  return profile&&count===profile.flaps.length?profile:null;
}

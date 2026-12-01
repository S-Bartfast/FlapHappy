import { createBlankProfile, exportProfileJson, parseProfileJson, sanitizeId } from './profile';
import { validateProfile } from './validate';
import { nativeMappingCompatible } from './wsg-catalog';
import type { WsgAircraftMatch } from './wsg-reference';
import { resolveWsgOverrides, mappingIdentity, transitionIdentity, wsgStallContext, type WsgOverrideMap, type WsgOverrides } from './wsg-overrides';
import type { Profile } from './types';
/** Published profiles are virtual and preserve every physical detent. */
export function wsgFlightProfile(match: WsgAircraftMatch, overrides: WsgOverrideMap): Profile | null {
  if (!match.profile || match.profile.variantKey!==match.variantKey || !nativeMappingCompatible(match.profile)) return null;
  const resolved=resolveWsgOverrides(match.profile,overrides);
  if(resolved.state!=='ok')return null;
  const p=resolved.profile, profile=createBlankProfile('WSG:'+p.variantKey);
  profile.source='preset';
  profile.flaps=p.bands.map(b=>({label:b.label}));
  profile.handle_count=p.bands.length;
  profile.transitions=p.bands.slice(1).map(b=>({no_ballast_kt:b.lightStartKt,max_ballast_kt:b.heavyStartKt,exclude_from_display:b.excludeFromDisplay}));
  profile.weight_kg={light:p.lightWeightKg,heavy:p.heavyWeightKg};
  profile.vs_min={no_ballast_kt:p.lightStallIasKph===null?null:p.lightStallIasKph/1.852,max_ballast_kt:p.heavyStallIasKph===null?null:p.heavyStallIasKph/1.852};
  const max=overrides[p.variantKey]?.upperIasKph;
  profile.vne=max===undefined?null:max/1.852;
  profile.wsg={variantKey:p.variantKey,visualMaxKt:match.visualVneTasKph?match.visualVneTasKph/1.852:null,ballastMode:resolved.ballastMode,baseline:JSON.stringify(match.profile),originalWeights:[p.lightWeightKg,p.heavyWeightKg]};
  return profile;
}
/** Build a temporary field-level adjustment to validate the copy. A replaced
 * catalog or mapping must be reopened before saving. */
export function draftWsgOverrides(match:WsgAircraftMatch,draft:Profile,current:WsgOverrideMap,confirmedWeights:boolean):WsgOverrideMap {
  const base=match.profile;
  if(!base||!draft.wsg||draft.wsg.variantKey!==base.variantKey||draft.wsg.baseline!==JSON.stringify(base))throw Error('Published profile changed. Reopen it before saving.');
  if(!nativeMappingCompatible(base)||draft.flaps.length!==base.bands.length||draft.flaps.some((f,i)=>f.label!==base.bands[i].label)||draft.transitions.length!==base.bands.length-1)throw Error('Published flap definitions cannot be changed.');
  const {light,heavy}=draft.weight_kg;
  if(light===null||heavy===null||!isFinite(light)||!isFinite(heavy)||light<=0||heavy<=light)throw Error('Enter valid Light and Heavy flying weights.');
  const stored=resolveWsgOverrides(base,current);
  if(stored.state!=='ok')throw Error('The previous local adjustments are incompatible with the published profile. Reset to WSG defaults before replacing them.');
  const effective=stored.profile;
  const changedWeights=light!==effective.lightWeightKg||heavy!==effective.heavyWeightKg;
  if(changedWeights&&!confirmedWeights)throw Error('Confirm all speeds for the new flying-weight anchors before saving.');
  const adjustedWeights=light!==base.lightWeightKg||heavy!==base.heavyWeightKg;
  const row:WsgOverrides={mapping:mappingIdentity(base)};
  if(light!==base.lightWeightKg)row.lightWeightKg=light;
  if(heavy!==base.heavyWeightKg)row.heavyWeightKg=heavy;
  if(draft.wsg.ballastMode==='manual')row.ballastMode='manual';
  if(draft.vne!==null){if(!isFinite(draft.vne)||draft.vne<=0)throw Error('Invalid IAS upper limit');row.upperIasKph=draft.vne*1.852;}
  const transitions:NonNullable<WsgOverrides['transitions']>={};
  for(let i=0;i<draft.transitions.length;i++){
    const t=draft.transitions[i],b=base.bands[i+1];
    if(t.no_ballast_kt===null||t.max_ballast_kt===null||!isFinite(t.no_ballast_kt)||!isFinite(t.max_ballast_kt)||t.no_ballast_kt<=0||t.max_ballast_kt<=0)throw Error('Each physical transition needs both IAS values.');
    const change:NonNullable<WsgOverrides['transitions']>[string]={};
    if(adjustedWeights||t.no_ballast_kt!==b.lightStartKt)change.lightStartKt=t.no_ballast_kt;
    if(adjustedWeights||t.max_ballast_kt!==b.heavyStartKt)change.heavyStartKt=t.max_ballast_kt;
    if(!!t.exclude_from_display!==b.excludeFromDisplay)change.excludeFromDisplay=!!t.exclude_from_display;
    if(Object.keys(change).length)transitions[transitionIdentity(base.bands[i],b)]=change;
  }
  if(Object.keys(transitions).length)row.transitions=transitions;
  const sl=draft.vs_min.no_ballast_kt,sh=draft.vs_min.max_ballast_kt;
  if((sl===null)!==(sh===null)||[sl,sh].some(v=>v!==null&&(!isFinite(v)||v<=0)))throw Error('Enter both landing stall IAS values, or leave both blank.');
  // Compare in native knots to avoid freezing an untouched converted value.
  const bl=base.lightStallIasKph===null?null:base.lightStallIasKph/1.852;
  const bh=base.heavyStallIasKph===null?null:base.heavyStallIasKph/1.852;
  if(adjustedWeights||sl!==bl||sh!==bh){
    row.lightStallIasKph=sl===null?null:sl*1.852;
    row.heavyStallIasKph=sh===null?null:sh*1.852;
    const context=wsgStallContext(base,row);if(context)row.stallContext=context;
  }
  const next={...current,[base.variantKey]:row};
  if(resolveWsgOverrides(base,next).state!=='ok')throw Error('The adjusted profile is not valid. Check weight, stall and ordered IAS thresholds.');
  return next;
}
/** Freeze a validated editor draft into a normal, pilot-owned profile.
 * The optional reference stores only provenance and visual geometry, never
 * the catalog identity or a false IAS limit. Revalidate the serialized form. */
export function customFromWsgDraft(match:WsgAircraftMatch,draft:Profile,id:string,confirmedWeights:boolean,previous:WsgOverrideMap):Profile {
  const safe=sanitizeId(id);
  if(!safe||safe!==id)throw Error('Enter a unique custom profile name.');
  const next=draftWsgOverrides(match,draft,draft.wsg?.legacyPreview?previous:{},confirmedWeights);
  const source=wsgFlightProfile(match,next);
  if(!source||!source.wsg||!validateProfile(source).ok)throw Error('Adjusted WSG profile is not valid.');
  const {wsg,...copy}=source;
  const custom:Profile={...copy,id,source:'user',wsgReference:{variantKey:wsg.variantKey,visualMaxKt:wsg.visualMaxKt,referenceWeights:wsg.originalWeights},
    weight_kg:wsg.ballastMode==='manual'?{light:null,heavy:null}:source.weight_kg};
  const saved=parseProfileJson(exportProfileJson(custom)).profile;
  if(!saved||!validateProfile(saved).ok)throw Error('The custom profile is not valid after saving. Check the speed and weight values.');
  return saved;
}

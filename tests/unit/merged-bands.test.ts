import diana from '../../profiles/szd562-15-61t.json';
import {wsgDifferences} from '../../core/wsg';
import as33 from '../../profiles/as33-18-gf.json';
import {defaultSettings,normalizeSettings} from '../../core/settings';
import {describe,it,expect} from 'vitest';
import {makeProfile,sample} from './helpers';
import {exportProfileJson,parseProfileJson} from '../../core/profile';
import {effectiveBoundaries,flapGroups,revealHiddenTransitions} from '../../core/scale';
import {validateProfile} from '../../core/validate';
import {buildDisplayModel} from '../../core/display-model';
import {CurrentFlapResolver} from '../../core/flapmap';
describe('adjacent excluded transitions',()=>{
 it('merges consecutive rows, preserves exact handle, omits blank hidden boundaries and round trips',()=>{
  const p=makeProfile(8);p.flaps.forEach((r,i)=>r.label=['L','6','5','N','4','3','2','1'][i]);
  for(const i of [0,1,4])p.transitions[i]={no_ballast_kt:null,max_ballast_kt:null,exclude_from_display:true};
  expect(flapGroups(p).labels).toEqual(['L-6-5','N','4-3','2','1']);
  expect(validateProfile(p).ok).toBe(true);
  expect(effectiveBoundaries(p,0)).toEqual([40,76,88,112,124,p.vne]);
  const s=sample({totalWeightKg:400,flapIndex:6,flapCount:8});
  const m=buildDisplayModel({groupHiddenFlapLabels:true,profile:p,validation:validateProfile(p),sample:s,link:'live',manualBallast:0,ias:80,flap:new CurrentFlapResolver().resolve(p,s,1000)});
  expect(m.cells.map(c=>c.label)).toEqual(['L-6-5','N','4-3','2','1']);expect(m.currentRow).toBe(0);expect(m.badge).toEqual({kind:'mapped',text:'6'});
  const legacy=buildDisplayModel({profile:p,validation:validateProfile(p),sample:s,link:'live',manualBallast:0,ias:80,flap:new CurrentFlapResolver().resolve(p,s,1000)});
  expect(legacy.cells.map(c=>c.label)).toEqual(['5','N','3','2','1']);expect(legacy.currentRow).toBe(m.currentRow);expect(legacy.boundaries).toEqual(m.boundaries);expect(legacy.badge).toEqual(m.badge);
  const round=parseProfileJson(exportProfileJson(p)).profile!;expect(round.transitions[1].exclude_from_display).toBe(true);expect(round.transitions[1].no_ballast_kt).toBeNull();
  round.transitions[1].exclude_from_display=false;expect(validateProfile(round).ok).toBe(false);
 });
 it('every divider excluded still yields one band with the existing two bounds',()=>{
 const p=makeProfile(3);p.transitions.forEach(t=>t.exclude_from_display=true);
 expect(flapGroups(p).labels).toEqual(['1-2-3']);expect(effectiveBoundaries(p,0)).toEqual([40,p.vne]);
 });
});

it('default off for old settings and explicit choice survives normalization',()=>{
 const settings=defaultSettings();expect(settings.ui.group_hidden_flap_labels).toBe(false);
 const old=JSON.parse(JSON.stringify(settings));delete old.ui.group_hidden_flap_labels;
 expect(normalizeSettings(old).ui.group_hidden_flap_labels).toBe(false);
 settings.ui.group_hidden_flap_labels=true;expect(normalizeSettings(JSON.parse(JSON.stringify(settings))).ui.group_hidden_flap_labels).toBe(true);
 settings.ui.group_hidden_flap_labels=false;expect(normalizeSettings(JSON.parse(JSON.stringify(settings))).ui.group_hidden_flap_labels).toBe(false);
});

it('reveals AS33 hidden speeds without changing profile or native handle mapping',()=>{
 const p=parseProfileJson(JSON.stringify(as33)).profile!;
 const original=exportProfileJson(p);const s=sample({totalWeightKg:485,flapIndex:6,flapCount:8});
 const input={profile:p,validation:validateProfile(p),sample:s,link:'live' as const,manualBallast:0,ias:65,flap:new CurrentFlapResolver().resolve(p,s,1000)};
 expect(buildDisplayModel(input).fullCellCount).toBe(6);
 const expanded=buildDisplayModel({...input,showAllFlapTransitions:true});
 expect(expanded.fullCellCount).toBe(8);expect(expanded.boundaries).toEqual(effectiveBoundaries(revealHiddenTransitions(p),0));
 expect(exportProfileJson(p)).toBe(original);expect(buildDisplayModel(input).fullCellCount).toBe(6);
 p.transitions[0].no_ballast_kt=null;p.transitions[1].max_ballast_kt=1000;
 expect(flapGroups(revealHiddenTransitions(p)).members.length).toBe(6);
});
it('normalizes override default and persists explicit choice',()=>{
 const old=defaultSettings();expect(old.ui.show_all_flap_transitions).toBe(false);
 const raw=JSON.parse(JSON.stringify(old));delete raw.ui.show_all_flap_transitions;
 expect(normalizeSettings(raw).ui.show_all_flap_transitions).toBe(false);
 old.ui.show_all_flap_transitions=true;expect(normalizeSettings(old).ui.show_all_flap_transitions).toBe(true);
});
it('Diana 2 narrow hidden boundaries stay display-only at all ballast weights',()=>{
 const p=parseProfileJson(JSON.stringify(diana)).profile!;const original=exportProfileJson(p);const reference=parseProfileJson(original).profile!;
 expect(validateProfile(p).ok).toBe(true);
 for(const f of [0,.5,1]){
   const s=sample({totalWeightKg:p.weight_kg.light!+(p.weight_kg.heavy!-p.weight_kg.light!)*f,flapCount:p.flaps.length});
   const input={profile:p,validation:validateProfile(p),sample:s,link:'live' as const,manualBallast:f,ias:42,flap:new CurrentFlapResolver().resolve(p,s,1000)};
   const normal=buildDisplayModel(input),expanded=buildDisplayModel({...input,showAllFlapTransitions:true});
   expect(normal.mode).toBe('ok');expect(expanded.mode).toBe('ok');expect(expanded.fullCellCount).toBe(p.flaps.length);expect(expanded.boundaries).not.toBeNull();expect(expanded.barVisible).toBe(true);
   expect(exportProfileJson(p)).toBe(original);expect(wsgDifferences(p,reference)).toEqual([]);
 }
});

it('keeps partially defined hidden transitions grouped at every ballast weight',()=>{
 const p=makeProfile(3);
 p.transitions[0]={no_ballast_kt:52,max_ballast_kt:null,exclude_from_display:true};
 expect(validateProfile(p).ok).toBe(true);
 const original=exportProfileJson(p);
 for(const f of [0,.5,1]){
   const view=revealHiddenTransitions(p);
   expect(view.transitions[0].exclude_from_display).toBe(true);
   expect(flapGroups(view)).toEqual(flapGroups(p));
   expect(effectiveBoundaries(view,f)).toEqual(effectiveBoundaries(p,f));
 }
 expect(exportProfileJson(p)).toBe(original);
});

it('TAS extension setting defaults off, old files read as off and an explicit on survives',()=>{
 const s=defaultSettings();expect(s.ui.show_tas_extension).toBe(false);
 const raw=JSON.parse(JSON.stringify(s));delete raw.ui.show_tas_extension;
 expect(normalizeSettings(raw).ui.show_tas_extension).toBe(false);
 s.ui.show_tas_extension=true;expect(normalizeSettings(JSON.parse(JSON.stringify(s))).ui.show_tas_extension).toBe(true);
});

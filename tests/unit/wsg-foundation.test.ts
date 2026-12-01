import { FileProfileStore } from '../../adapters/electron/file-store';
import { readFile } from 'node:fs/promises';
import { PRESETS, bundledForAircraft } from '../../profiles';
import { PanelRuntime } from '../../app-electron/panel-runtime';
import { MemoryProfileStore } from '../../adapters/simulated/memory-store';
import { makeProfile,sample } from './helpers';
import { validateProfile } from '../../core/validate';
import { effectiveBoundaries } from '../../core/scale';
import { buildDisplayModel } from '../../core/display-model';
import { CurrentFlapResolver } from '../../core/flapmap';
import { wsgFlightProfile,draftWsgOverrides } from '../../core/wsg-flight';
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionWsgSource, WSG_PUBLIC_CATALOG } from '../../adapters/electron/wsg-catalog-source';
import { nativeMappingCompatible, parseWsgCatalog } from '../../core/wsg-catalog';
import { aircraftContainer, resolveWsgAlias, verifyWsgReference } from '../../core/wsg-reference';
import { mappingIdentity, resolveWsgOverrides, transitionIdentity } from '../../core/wsg-overrides';

const fixture = (revision=27) => ({schema:'wsg.flaphappy.catalog/2',revision,profiles:[{
  schema:'wsg.flaphappy.profile/1',variantKey:'AS33-18-TEST',handleCount:4,lightWeightKg:400,heavyWeightKg:600,
  lightStallIasKph:70,heavyStallIasKph:80,
  bands:[{label:'L',handleIndex:3,lightStartKt:0,heavyStartKt:0},
    {label:'6',handleIndex:2,lightStartKt:30,heavyStartKt:40,excludeFromDisplay:true},
    {label:'5',handleIndex:1,lightStartKt:50,heavyStartKt:60,excludeFromDisplay:true},
    {label:'N',handleIndex:0,lightStartKt:70,heavyStartKt:80}]
}]});
const json=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});

describe('published profile catalog foundation',()=>{
  it('retains physical order and rejects silent reinterpretation by native implicit indexes',()=>{
    const full=parseWsgCatalog(fixture()).profiles[0];
    expect(full.bands.map(b=>[b.label,b.handleIndex,b.excludeFromDisplay])).toEqual([['L',3,false],['6',2,true],['5',1,true],['N',0,false]]);
    expect(nativeMappingCompatible(full)).toBe(true);
    const changed=fixture();changed.profiles[0].bands[1].handleIndex=1;changed.profiles[0].bands[2].handleIndex=2;
    const incompatible=parseWsgCatalog(changed).profiles[0];
    expect(nativeMappingCompatible(incompatible)).toBe(false);
    expect(resolveWsgOverrides(incompatible,{[full.variantKey]:{mapping:mappingIdentity(full)}})).toEqual({state:'mapping-changed'});
  });
  it('keeps landing stall independent of visibility, never transfers a pair after changing weights',()=>{
    const full=parseWsgCatalog(fixture()).profiles[0];
    const t=transitionIdentity(full.bands[1],full.bands[2]);
    const hidden=resolveWsgOverrides(full,{[full.variantKey]:{mapping:mappingIdentity(full),transitions:{[t]:{excludeFromDisplay:false}}}});
    expect(hidden.state).toBe('ok');
    if(hidden.state==='ok')expect(hidden.profile.lightStallIasKph).toBe(70);
    expect(resolveWsgOverrides(full,{[full.variantKey]:{mapping:mappingIdentity(full),lightWeightKg:450}}).state).toBe('invalid');
  });
  it('matches only exact published aliases, checks handle/label crosswalk and keeps TAS separate',()=>{
    const full=parseWsgCatalog(fixture()).profiles[0];
    const rules={ok:true,gliders:[{GliderKey:full.variantKey}],rules:[{RuleType:'EXACT',Pattern:'publisher_model_18m',GliderKey:full.variantKey}]};
    expect(aircraftContainer('C:/sim/SimObjects/Airplanes/publisher_model/aircraft.cfg')).toBe('publisher_model');
    expect(resolveWsgAlias('publisher_model',18,rules)?.key).toBe(full.variantKey);
    expect(resolveWsgAlias('publisher_model',15,rules)).toBeNull();
    const ref={ok:true,schemaVersion:1,status:'matched',glider:{gliderKey:full.variantKey,hasFlaps:true,flapCount:4,flapLabels:{'1':'N','2':'5','3':'6','4':'L'},vneTasKph:277.8}};
    expect(verifyWsgReference(full.variantKey,ref,full)?.visualVneTasKph).toBe(277.8);
    ref.glider.flapLabels['2']='wrong';
    expect(verifyWsgReference(full.variantKey,ref,full)).toBeNull();
  });
  it('publishes only a validated current-session catalog, coalesces a pending request and never reads old downloads',async()=>{
    let unblock!:(response:Response)=>void;
    const request=vi.fn(()=>new Promise<Response>(resolve=>{unblock=resolve}));
    const source=new SessionWsgSource(request as unknown as typeof fetch);
    const seen:number[]=[];const ready=source.startCatalog(c=>seen.push(c.revision));
    await vi.waitFor(()=>expect(request).toHaveBeenCalledWith(WSG_PUBLIC_CATALOG,expect.objectContaining({method:'GET',credentials:'omit',redirect:'error',headers:{Accept:'application/json'}})));
    expect(seen).toEqual([]);
    const pending=source.catalog();expect(request).toHaveBeenCalledTimes(1);
    unblock(json(fixture(27)));await ready;expect((await pending).revision).toBe(27);
    expect(seen).toEqual([27]);expect((await source.catalog()).revision).toBe(27);
    const broken=new SessionWsgSource(async()=>json({schema:'wrong'}));
    await expect(broken.catalog()).rejects.toThrow();
    const offline=new SessionWsgSource(async()=>{throw Error('offline');});
    const none:number[]=[];await offline.startCatalog(c=>none.push(c.revision));expect(none).toEqual([]);
    await expect(offline.catalog()).rejects.toThrow('offline');
  });
});
it('creates a virtual full physical profile; TAS is never a FAST warning and unknown count inhibits cues',()=>{
  const base=parseWsgCatalog(fixture()).profiles[0];
  const match={variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8};
  const p=wsgFlightProfile(match,{})!;
  expect(p.vne).toBeNull();expect(p.flaps.map(f=>f.label)).toEqual(['L','6','5','N']);
  expect(validateProfile(p,{liveHandleCount:4}).ok).toBe(true);
  expect(effectiveBoundaries(p,0)).toEqual([70/1.852,70,150]);
  const at=sample({flapCount:4,flapIndex:3,iasKt:200,totalWeightKg:400});
  const model=(s:typeof at)=>buildDisplayModel({profile:p,validation:validateProfile(p,{liveHandleCount:s.flapCount}),sample:s,link:'live',flap:new CurrentFlapResolver().resolve(p,s,0),manualBallast:0,ias:s.iasKt,aglFt:s.aglFt,groupHiddenFlapLabels:true});
  expect(model(at).alert).toBeNull();expect(model(at).simple.suggestion).toEqual({label:'N',direction:'faster'});
  expect(model({...at,flapCount:null}).simple.suggestion).toBeNull();
  expect(model({...at,flapCount:3}).barVisible).toBe(false);
});
it('saves field-level overrides, explicit manual ballast, and rejects stale weight or mapping context',()=>{
  const base=parseWsgCatalog(fixture()).profiles[0];
  const match={variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8};
  const p=wsgFlightProfile(match,{})!;
  p.transitions[2].no_ballast_kt=72;p.wsg!.ballastMode='manual';
  const next=draftWsgOverrides(match,p,{},false);
  expect(next[base.variantKey].transitions).toEqual({[transitionIdentity(base.bands[2],base.bands[3])]:{lightStartKt:72}});
  expect(wsgFlightProfile(match,next)?.wsg?.ballastMode).toBe('manual');
  const publishedLater={...base,bands:base.bands.map((b,i)=>i===3?{...b,heavyStartKt:85}:b)};
  expect(wsgFlightProfile({...match,profile:publishedLater},next)?.transitions[2].max_ballast_kt).toBe(85);
  expect(()=>draftWsgOverrides({...match,profile:publishedLater},p,next,false)).toThrow('changed');
  p.weight_kg.light=420;
  expect(()=>draftWsgOverrides(match,p,next,false)).toThrow('Confirm');
  p.vs_min={no_ballast_kt:null,max_ballast_kt:null};
  expect(wsgFlightProfile(match,draftWsgOverrides(match,p,next,true))?.vs_min.no_ballast_kt).toBeNull();
});
it('uses the authoritative main session for exact auto match, aircraft switches, assigned/fallback and local overrides',async()=>{
  const base=parseWsgCatalog(fixture()).profiles[0];
  const match={variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8};
  const custom=makeProfile(4,{id:'my-custom'});
  custom.weight_kg={light:null,heavy:null};
  const store=new MemoryProfileStore([custom]);
  const provider={aircraft:vi.fn(async(container:string|null,span:number|null)=>container==='publisher_model'&&span===18?match:null),variant:vi.fn(async(key:string)=>key===base.variantKey?match:null)};
  const runtime=new PanelRuntime(store,()=>{},()=>{},provider,'simconnect');
  await runtime.initialize();expect(runtime.getState().profile).toBeNull();
  expect((await store.list()).map(m=>m.id)).toEqual([custom.id]);
  runtime.sample(sample({aircraftTitle:'AS33',aircraftContainer:'publisher_model',wingSpanM:18,flapCount:4}),1000);
  await vi.waitFor(()=>expect(runtime.getState().profile?.id).toBe('WSG:'+base.variantKey));
  const draft=await runtime.editWsgProfile(base.variantKey);draft!.transitions[2].no_ballast_kt=72;
  const copy=await runtime.saveWsgCustomization(draft!,false);
  expect(copy).toMatchObject({source:'user',wsgReference:{variantKey:base.variantKey,customized:true}});
  expect(copy.wsg).toBeUndefined();expect(copy.vne).toBeNull();
  expect(copy.transitions[2].no_ballast_kt).toBeCloseTo(72,1);
  expect(runtime.getState().profile?.id).toBe(copy.id);
  expect((await runtime.editWsgProfile(base.variantKey,false,true))?.transitions[2].no_ballast_kt).toBe(70);
  expect((await store.getSettings()).wsg_profile_overrides).toEqual({});
  await expect(runtime.saveWsgCustomization(draft!,false)).rejects.toThrow('exists');
  copy.transitions[2].no_ballast_kt=73;
  const saved=await runtime.saveWsgCustomization(copy,false);
  expect(saved.id).toBe(copy.id);expect(runtime.getState().profile?.transitions[2].no_ballast_kt).toBeCloseTo(73,1);
  expect((await store.list()).filter(m=>m.wsgCustomization===base.variantKey)).toHaveLength(1);
  // A non-bundled customization still works offline on restart using only a
  // previously verified exact container/span, even if the livery title changes.
  const offline={aircraft:vi.fn(async()=>{throw Error('offline');}),variant:vi.fn(async()=>{throw Error('offline');})};
  const restarted=new PanelRuntime(store,()=>{},()=>{},offline,'simconnect');await restarted.initialize();
  restarted.sample(sample({aircraftTitle:'Different livery',aircraftContainer:'publisher_model',wingSpanM:18,flapCount:4}),Date.now());
  await vi.waitFor(()=>expect(restarted.getState().profile?.id).toBe(saved.id));
  expect(offline.aircraft).not.toHaveBeenCalled();
  restarted.sample(sample({aircraftTitle:'Different livery',aircraftContainer:'publisher_model',wingSpanM:15,flapCount:4}),Date.now());
  await vi.waitFor(()=>expect(restarted.getState()).toMatchObject({ready:true,profile:null}));
  restarted.stopProfileLookups();
  runtime.sample(sample({aircraftTitle:'AS33',aircraftContainer:'publisher_model',wingSpanM:15,flapCount:4}),1100);
  await vi.waitFor(()=>expect(runtime.getState()).toMatchObject({ready:true,profile:null}));
  await runtime.selectProfile(custom.id,true);expect(runtime.getState().profile?.id).toBe(custom.id);
  runtime.sample(sample({aircraftTitle:'Different',aircraftContainer:'unknown_vendor',wingSpanM:17,flapCount:4}),1200);
  await vi.waitFor(()=>expect(runtime.getState()).toMatchObject({ready:true,profile:null}));
  await runtime.chooseProfileSelection('auto',null,custom.id);expect(runtime.getState()).toMatchObject({profileSource:'fallback',profile:{id:custom.id}});
  await runtime.chooseProfileSelection('manual',custom.id,null);expect(runtime.getState().profile?.id).toBe(custom.id);
  expect(await runtime.setBallast(0.35,custom.id)).toBe(true);
  await runtime.flush();expect((await store.getSettings()).ballast_by_profile[custom.id]).toBe(0.35);
});
it('retains a previous override and copies it explicitly with its manual ballast and missing IAS limit',async()=>{
  const base=parseWsgCatalog(fixture()).profiles[0];
  const match={variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8};
  const draft=wsgFlightProfile(match,{})!;
  draft.transitions[2].no_ballast_kt=72;draft.wsg!.ballastMode='manual';
  const previous=draftWsgOverrides(match,draft,{},false);
  const store=new MemoryProfileStore();
  const settings=await store.getSettings();settings.wsg_profile_overrides=previous;
  settings.ballast_by_profile['WSG:'+base.variantKey]=0.4;await store.setSettings(settings);
  const provider={aircraft:async()=>match,variant:async()=>match};
  const runtime=new PanelRuntime(store,()=>{},()=>{},provider,'simconnect');await runtime.initialize();
  const official=await runtime.editWsgProfile(base.variantKey);
  expect(official?.transitions[2].no_ballast_kt).toBe(70);
  const old=await runtime.editWsgProfile(base.variantKey,true);
  expect(old?.wsg?.legacyPreview).toBe(true);expect(old?.transitions[2].no_ballast_kt).toBe(72);
  const copy=await runtime.saveWsgCustomization(old!,false);
  expect(copy.weight_kg).toEqual({light:null,heavy:null});
  expect(copy.wsgReference?.referenceWeights).toEqual([400,600]);
  expect(copy.ballast.default_fraction).toBe(0.4);
  expect(copy.vne).toBeNull();expect(effectiveBoundaries(copy,0)?.slice(-1)[0]).toBeCloseTo(150,1);
  expect(validateProfile(copy,{liveHandleCount:3}).ok).toBe(false);
  const s=sample({flapCount:4,iasKt:180,flapIndex:2,totalWeightKg:400});
  const model=buildDisplayModel({profile:copy,sample:s,link:'live',ias:s.iasKt,units:'kt',height:'ft',manualBallast:0.4,validation:validateProfile(copy),flap:new CurrentFlapResolver().resolve(copy,s,0)});
  expect(model.alert).not.toBe('FAST');
  expect((await store.getSettings()).wsg_profile_overrides).toEqual(previous);
  expect((await runtime.editWsgProfile(base.variantKey,false,true))?.transitions[2].no_ballast_kt).toBe(70);
  // Changed physical mapping must never apply the archived transition to another row.
  match.profile={...base,bands:base.bands.map((b,i)=>i===2?{...b,label:'X'}:b)};
  expect(await runtime.editWsgProfile(base.variantKey,true)).toBeNull();
  expect((await store.getSettings()).wsg_profile_overrides).toEqual(previous);
  // An old stall pair may also have an obsolete weight/detent context even
  // if the physical mapping is unchanged. Do not silently replace the pair.
  match.profile=base;
  const obsolete={...previous[base.variantKey],lightStallIasKph:65,heavyStallIasKph:75,stallContext:'old context'};
  const legacySettings=await store.getSettings();
  legacySettings.wsg_profile_overrides={[base.variantKey]:obsolete};
  await store.setSettings(legacySettings);
  const restarted=new PanelRuntime(store,()=>{},()=>{},provider,'simconnect');await restarted.initialize();
  expect(await restarted.editWsgProfile(base.variantKey,true)).toBeNull();
  expect((await store.getSettings()).wsg_profile_overrides[base.variantKey]).toEqual(obsolete);
});
it('keeps exact long WSG labels without loosening native custom label validation',()=>{
 const data=fixture();data.profiles[0].bands[1].label='Partial';
 const base=parseWsgCatalog(data).profiles[0];
 const p=wsgFlightProfile({variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8},{})!;
 expect(validateProfile(p).ok).toBe(true);expect(p.flaps[1].label).toBe('Partial');
 const local=makeProfile(4);local.flaps[1].label='Partial';
 expect(validateProfile(local).ok).toBe(false);
});
it('preserves the legacy saved files and assignments and never reseeds a missing starter, including offline Demo',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fh-wsg-upgrade-'));
 try{
   const old=new FileProfileStore(root);
   const untouched={...PRESETS[1].profile,id:'as33-15m',source:'user' as const};
   const modified={...PRESETS[0].profile,id:'as33-18m',source:'user' as const,notes:'personal edits'};
   await old.save(untouched);await old.save(modified);
   const settings=await old.getSettings();settings.active_by_title['My aircraft']=modified.id;settings.last_profile_id=modified.id;await old.setSettings(settings);
   const before=await Promise.all([untouched.id,modified.id].map(id=>readFile(join(old.profilesDir,id+'.json'),'utf8')));
   const offline={aircraft:async()=>{throw Error('offline')},variant:async()=>{throw Error('offline')}};
   const store=new FileProfileStore(root),runtime=new PanelRuntime(store,()=>{},()=>{},offline,'simconnect');
   await runtime.initialize();expect(runtime.getState().profile).toBeNull();
   runtime.sample(sample({aircraftTitle:'My aircraft',aircraftContainer:'vendor_model',wingSpanM:18,flapCount:8}),1000);
   await vi.waitFor(()=>expect(runtime.getState().profile?.id).toBe(modified.id));
   await runtime.setSourceKind('simulated');
   await runtime.chooseProfileSelection('manual','WSG:JS3-18-BC',null);
   expect(runtime.getState().profile?.bundledDefault).toBe(true);
   await runtime.flush();
   expect((await store.list()).map(m=>m.id).sort()).toEqual([untouched.id,modified.id].sort());
   expect(await Promise.all([untouched.id,modified.id].map(id=>readFile(join(old.profilesDir,id+'.json'),'utf8')))).toEqual(before);
   expect((await store.getSettings()).active_by_title['My aircraft']).toBe(modified.id);
   // A previous PR build stored the original virtual example ID.
   const persisted=await store.getSettings();
   persisted.profile_selection.manualId='Demo:js3';
   persisted.last_profile_id='Demo:js3';
   await store.setSettings(persisted);
   const restartStore=new FileProfileStore(root);
   const restarted=new PanelRuntime(restartStore,()=>{},()=>{},offline,'simulated');await restarted.initialize();
   expect((await restartStore.getSettings()).profile_selection.manualId).toBe('WSG:JS3-18-BC');
   await vi.waitFor(()=>expect(restarted.getState().profile?.id).toBe('Bundled:js3-18-bc'));
 }finally{await rm(root,{recursive:true,force:true});}
});
it.each(['503','invalid-reference','invalid-rules'])('recovers the same aircraft after an uncached published reference temporarily fails (%s)',async(failure)=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-wsg-reference-recovery-'));
  const raw=fixture(),key=raw.profiles[0].variantKey;
  const rules={ok:true,gliders:[{GliderKey:key}],rules:[{RuleType:'EXACT',Pattern:'publisher_model_18m',GliderKey:key}]};
  const reference={ok:true,schemaVersion:1,status:'matched',glider:{gliderKey:key,hasFlaps:true,flapCount:4,flapLabels:{'1':'N','2':'5','3':'6','4':'L'},vneTasKph:277.8}};
  let online=false,referenceCalls=0,ruleCalls=0,now=1000;
  const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
  try{
    // The current session gets a catalog, but the aircraft reference is unavailable.
    const source=new SessionWsgSource(async url=>{
      if(String(url)===WSG_PUBLIC_CATALOG)return json(raw);
      if(String(url).includes('GetGliderRules.php')){ruleCalls++;return !online&&failure==='invalid-rules'?json({...rules,rules:[{}]}):json(rules);}
      referenceCalls++;
      return online?json(reference):failure==='invalid-reference'?json({...reference,glider:{...reference.glider,flapCount:99}}):new Response('unavailable',{status:503});
    });
    const custom=makeProfile(4,{id:'offline-fallback'});
    const store=new MemoryProfileStore([custom]);
    const settings=await store.getSettings();settings.profile_selection.fallbackId=custom.id;await store.setSettings(settings);
    const runtime=new PanelRuntime(store,()=>{},()=>{},source,'simconnect');
    await runtime.initialize();
    const revisions:number[]=[];
    await source.startCatalog(c=>{revisions.push(c.revision);runtime.catalogUpdated();});
    expect(revisions).toEqual([27]); // A same-revision refresh doesn't wake the session later.
    const aircraft=()=>sample({t:now,aircraftTitle:'AS33',aircraftContainer:'publisher_model',wingSpanM:18,flapCount:4});
    runtime.sample(aircraft(),now);
    await vi.waitFor(()=>{expect(referenceCalls).toBe(failure==='invalid-rules'?0:1);expect(runtime.getState()).toMatchObject({ready:true,profileSource:'fallback',profile:{id:custom.id}});});
    online=true;
    for(const advance of [100,1000,899]){now+=advance;runtime.sample(aircraft(),now);await Promise.resolve();}
    expect(ruleCalls).toBe(1);expect(referenceCalls).toBe(failure==='invalid-rules'?0:1);
    now+=1;
    runtime.sample(aircraft(),now);
    await vi.waitFor(()=>{expect(referenceCalls).toBe(failure==='invalid-rules'?1:2);expect(runtime.getState()).toMatchObject({ready:true,profileSource:'wsg',profile:{id:'WSG:'+key}});},{timeout:700});
  }finally{clock.mockRestore();await rm(dir,{recursive:true,force:true});}
});
it('backs off recurring failures, ignores stale samples, and does not retry a definitive miss',async()=>{
  let now=1000;
  const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
  const provider={aircraft:vi.fn(async():Promise<null>=>{throw Error('offline');}),variant:vi.fn(async()=>null)};
  const runtime=new PanelRuntime(new MemoryProfileStore([]),()=>{},()=>{},provider,'simconnect');
  const s=()=>sample({t:now,aircraftTitle:'AS33',aircraftContainer:'publisher_model',wingSpanM:18,flapCount:4});
  try{
    await runtime.initialize();runtime.sample(s(),now);
    await vi.waitFor(()=>expect(runtime.getState().profileMessage).toContain('Retrying'));
    for(const delay of [2000,5000,15000,30000,60000,60000]){
      const count=provider.aircraft.mock.calls.length;
      now+=delay;runtime.sample(s(),now-2000);await runtime.refresh();
      expect(provider.aircraft).toHaveBeenCalledTimes(count);
      runtime.sample(s(),now);runtime.sample(s(),now);
      await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(count+1));
      await runtime.refresh();
      expect(provider.aircraft).toHaveBeenCalledTimes(count+1);
    }
    provider.aircraft.mockResolvedValueOnce(null);
    now+=60000;runtime.sample(s(),now);
    await vi.waitFor(()=>expect(runtime.getState().profileMessage).toContain('No matching profile'));
    const resolvedCalls=provider.aircraft.mock.calls.length;
    now+=120000;runtime.sample(s(),now);await runtime.refresh();
    expect(provider.aircraft).toHaveBeenCalledTimes(resolvedCalls);
    runtime.sample(sample({connected:false,t:now}),now);await runtime.refresh();
    runtime.sample(s(),now);await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(resolvedCalls+1));
  }finally{runtime.stopProfileLookups();clock.mockRestore();}
});
it('coalesces concurrent requests and ignores a late aircraft result after manual/Demo/quit',async()=>{
  const base=parseWsgCatalog(fixture()).profiles[0];
  const match={variantKey:base.variantKey,displayName:'Test',profile:base,visualVneTasKph:277.8};
  let finish!:(v:typeof match|null)=>void;
  const provider={aircraft:vi.fn(()=>new Promise<typeof match|null>(resolve=>{finish=resolve;})),variant:vi.fn(async()=>null)};
  const custom=makeProfile(4,{id:'local-only'});
  const runtime=new PanelRuntime(new MemoryProfileStore([custom]),()=>{},()=>{},provider,'simconnect');
  const s=(span=18)=>sample({aircraftTitle:'AS33',aircraftContainer:'publisher_model',wingSpanM:span,flapCount:4});
  await runtime.initialize();runtime.sample(s(),Date.now());
  await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(1));
  const first=finish;
  const a=runtime.refresh(),b=runtime.refresh();
  await new Promise(resolve=>setTimeout(resolve,10));expect(provider.aircraft).toHaveBeenCalledTimes(1);
  runtime.sample(s(15),Date.now());await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(2));
  first(match);await Promise.all([a,b]);expect(runtime.getState().profile).toBeNull();
  const second=finish;
  await runtime.chooseProfileSelection('manual',custom.id,null);second(match);
  await Promise.resolve();expect(runtime.getState().profile?.id).toBe(custom.id);
  const auto=runtime.chooseProfileSelection('auto',null,null);await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(3));
  const third=finish;
  await runtime.setSourceKind('simulated');third(match);await auto;
  expect(runtime.getState().profile?.id).not.toBe('WSG:'+base.variantKey);
  runtime.sample(s(),Date.now());await runtime.refresh();expect(provider.aircraft).toHaveBeenCalledTimes(3);
  await runtime.setSourceKind('simconnect');runtime.sample(s(),Date.now());
  await vi.waitFor(()=>expect(provider.aircraft).toHaveBeenCalledTimes(4));
  runtime.stopProfileLookups();finish(match);await runtime.refresh();runtime.sample(s(),Date.now());
  expect(provider.aircraft).toHaveBeenCalledTimes(4);expect(runtime.getState().profile).toBeNull();
});
it('publishes a later validated cold catalog exactly once after offline startup',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-wsg-cold-publication-'));
  let response:'offline'|'invalid'|'valid'='offline',requests=0;
  try{
    const source=new SessionWsgSource(async()=>{
      requests++;
      return response==='valid'?json(fixture()):response==='invalid'?json({schema:'wrong'}):new Response('offline',{status:503});
    });
    const revisions:number[]=[];
    await source.startCatalog(c=>revisions.push(c.revision));
    expect(revisions).toEqual([]);
    response='invalid';await expect(source.catalog()).rejects.toThrow();
    expect(revisions).toEqual([]);
    response='valid';
    const [a,b]=await Promise.all([source.catalog(),source.catalog()]);
    expect(a.revision).toBe(27);expect(b.revision).toBe(27);
    expect(revisions).toEqual([27]);expect(requests).toBe(3);
    expect(await source.catalog()).toEqual(a);expect(revisions).toEqual([27]);expect(requests).toBe(3);
  }finally{await rm(dir,{recursive:true,force:true});}
});
it('matches only verified bundled physical variants and retains their original display-only TAS bound',()=>{
 const cases=[['gotfriends_schleicher_as_33_me',15,8,'as33-15-gf'],['gotfriends_schleicher_as_33_me_18m',18,8,'as33-18-gf'],['bc_js3_18m',18,6,'js3-18-bc']] as const;
 for(const [container,span,count,id] of cases){
  const p=bundledForAircraft(container,span,count)!;
  expect(p.id).toBe('Bundled:'+id);expect(p.bundledDefault).toBe(true);
  expect(p.vne).toBeNull();expect(p.wsgReference?.visualMaxKt).toBeGreaterThan(0);
  expect(validateProfile(p,{liveHandleCount:count}).ok).toBe(true);
  expect(bundledForAircraft(container,span,count-1)).toBeNull();
 }
 expect(bundledForAircraft('gotfriends_schleicher_as_33_me_18m',15,8)).toBeNull();
 expect(bundledForAircraft('gotfriends_schleicher_as_33_me',17,8)).toBeNull();
 expect(bundledForAircraft('madolo_as33',18,8)).toBeNull();
 expect(bundledForAircraft('bc_js3_15m',15,6)).toBeNull();
 expect(bundledForAircraft('AS33',18,8)).toBeNull();
});

it('prefers the exact bundled default to an unassigned local fallback, then honors an explicit custom assignment',async()=>{
 const custom=makeProfile(8,{id:'pilot-as33'});
 custom.match.title_contains=['AS 33 Me'];
 const store=new MemoryProfileStore([custom]);
 const settings=await store.getSettings();settings.profile_selection.fallbackId=custom.id;await store.setSettings(settings);
 const provider={aircraft:async()=>{throw Error('offline');},variant:async()=>{throw Error('offline');}};
 const runtime=new PanelRuntime(store,()=>{},()=>{},provider,'simconnect');
 await runtime.initialize();
 runtime.sample(sample({aircraftTitle:'AS 33 Me 18m',aircraftContainer:'gotfriends_schleicher_as_33_me',wingSpanM:18,flapCount:8}),Date.now());
 await vi.waitFor(()=>expect(runtime.getState().profile?.id).toBe('Bundled:as33-18-gf'));
 await runtime.refresh();
 expect(runtime.getState().profileSource).toBe('bundled');
 await runtime.selectProfile(custom.id,true);
 expect(runtime.getState().profileSource).toBe('local');
 expect(runtime.getState().profile?.id).toBe(custom.id);
});

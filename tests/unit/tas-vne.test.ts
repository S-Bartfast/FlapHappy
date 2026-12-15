import {SimulatedSource} from '../../adapters/simulated/simulated-source';
import {describe,it,expect} from 'vitest';
import {buildDisplayModel,deriveLink} from '../../core/display-model';
import {CurrentFlapResolver} from '../../core/flapmap';
import {validateProfile} from '../../core/validate';
import {exportProfileJson,parseProfileJson} from '../../core/profile';
import {PRESETS} from '../../profiles';
import {makeProfile,sample} from './helpers';
import type {Profile,VneRibbonScale} from '../../core/types';
import type {SimSample} from '../../core/sim';

function display(profile:Profile, s:SimSample, smoothIas:number|null=null, received=1000, now=1000, scale?:VneRibbonScale){
 return buildDisplayModel({profile,validation:validateProfile(profile),sample:s,link:deriveLink(s,received,now),ias:smoothIas,vneRibbonScale:scale,flap:new CurrentFlapResolver().resolve(profile,s,now)});
}
describe('TAS VNE and shared ribbon scale',()=>{
 const p=makeProfile(6);p.vne=150;p.vne_kind='tas';
 const high=sample({flapCount:6,flapIndex:3,iasKt:90,tasKt:151,airDensityKgM3:0.45});
 it('defaults to the dynamic IAS limit and keeps fixed geometry as an option',()=>{
  const m=display(p,high,60);
  expect(m.vneExceeded).toBe(true);expect(m.alert).toBe('FAST');
  expect(m.vneLimit?.iasKt).toBeCloseTo(150*Math.sqrt(.45/1.225));
  expect(m.vneLimit?.iasKt).toBeLessThan(p.transitions.at(-1)!.no_ballast_kt!);
  expect(m.cells).toHaveLength(5);expect(m.fullCellCount).toBe(6);
  expect(m.boundaries?.slice(1,-1)).toEqual([52,64,76,88]);
  expect(m.boundaries?.at(-1)).toBeCloseTo(m.vneLimit!.iasKt);
  expect(m.marker.pos).toBe(1);expect(m.vneOverflowEnd).toBeNull();
  const fixed=display(p,high,120,1000,1000,'fixed');
  expect(fixed.cells).toHaveLength(6);expect(fixed.boundaries).toEqual([40,52,64,76,88,100,150]);
  expect(fixed.vneLimit!.pos).toBeLessThan(1);
  expect(fixed.vneOverflowEnd).toBeNull(); // raw IAS does not exceed converted limit despite smoothing
  expect(m.simple.suggestion).toEqual(display(p,{...high,airDensityKgM3:1.225,tasKt:149},140).simple.suggestion);
  // Even if very dense air extends the display above the nominal end, the
  // display-only equivalent must not create a new recommendation bucket.
  const above={...high,iasKt:160,airDensityKgM3:2,tasKt:149};
  expect(display(p,above).boundaries!.at(-1)).toBeGreaterThan(160);
  expect(display(p,above).simple.suggestion?.label).toBe('6');
  expect(display(p,above,null,1000,1000,'fixed').boundaries!.at(-1)).toBe(150);
  expect(display(p,{...high,tasKt:150}).vneExceeded).toBe(false);
  expect(display(p,{...high,tasKt:149,iasKt:180},180).alert).toBeNull();
 });
 it('models Demo altitude independently of AGL and supports exact TAS thresholds',()=>{
  const sim=new SimulatedSource(()=>1000);
  Object.assign(sim.controls,{iasKt:120,aglFt:450,totalWeightKg:400,flapCount:6});
  const sea=sim.snapshot();
  expect(sea).toMatchObject({iasKt:120,tasKt:120,airDensityKgM3:1.225,aglFt:450});
  expect(display(p,sea).vneExceeded).toBe(false);
  sim.controls.mslFt=20000;
  const high=sim.snapshot();
  expect(high.iasKt).toBe(120);
  expect(high.aglFt).toBe(450);
  expect(high.airDensityKgM3).toBeCloseTo(.653,2);
  expect(display(p,high).vneExceeded).toBe(true);
  expect(display(p,high).vneLimit!.iasKt).toBeLessThan(display(p,sea).vneLimit!.iasKt);
  expect(display(p,high).marker.pos).toBe(1);
  expect(display(p,high,null,1000,1000,'fixed').vneLimit!.pos).toBeLessThan(display(p,sea,null,1000,1000,'fixed').vneLimit!.pos);
  sim.controls.mslFt=-2000;
  expect(sim.snapshot().airDensityKgM3).toBeGreaterThan(1.225);
  sim.controls.densityOverrideKgM3=1.225;
  sim.controls.iasKt=p.vne!;
  expect(sim.snapshot().tasKt).toBe(p.vne);
  expect(display(p,sim.snapshot()).vneExceeded).toBe(false);
  sim.controls.iasKt+=.001;
  expect(display(p,sim.snapshot()).vneExceeded).toBe(true);
  sim.controls.densityOverrideKgM3=1.5;
  expect(display(p,sim.snapshot()).vneLimit!.pos).toBe(1);
  expect(display(p,sim.snapshot()).vneExceeded).toBe(false);
  sim.controls.connected=false;
  expect(sim.snapshot()).toMatchObject({tasKt:null,airDensityKgM3:null});
 });
 it('warns with TAS alone; clears warning and marker on invalid, stale, paused or disconnected samples',()=>{
  const onlyTas={...high,iasKt:null,airDensityKgM3:null,totalWeightKg:null};
  expect(display(p,onlyTas)).toMatchObject({vneExceeded:true,vneLimit:null,barVisible:false});
  for(const tasKt of [undefined,null,NaN,Infinity,-1]){
   expect(display(p,{...high,tasKt}).vneExceeded).toBe(false);
  }
  for(const airDensityKgM3 of [undefined,null,NaN,Infinity,-1,0]){
   expect(display(p,{...high,airDensityKgM3})).toMatchObject({vneExceeded:true,vneLimit:null});
  }
  for(const s of [{...high,connected:false},{...high,inFlight:false}])expect(display(p,s)).toMatchObject({vneExceeded:false,vneLimit:null});
  expect(display(p,high,null,1000,3000)).toMatchObject({vneExceeded:false,vneLimit:null});
  expect(display(p,high)).toMatchObject({vneExceeded:true});
 });
 it('keeps untyped custom profiles and old recordings compatible, with explicitly typed bundled profiles round-tripping',()=>{
  const legacy=makeProfile(3);const raw=exportProfileJson(legacy);
  expect(JSON.parse(raw).vne_kind).toBeUndefined();
  const reopened=parseProfileJson(raw).profile!;
  expect(display(reopened,{...high,iasKt:90,tasKt:500}).vneExceeded).toBe(true);
  expect(display(reopened,{...high,iasKt:200,tasKt:null}).alert).toBeNull();
  expect(display(p,sample({iasKt:180,tasKt:undefined,airDensityKgM3:undefined}))).toMatchObject({vneExceeded:false,vneLimit:null,alert:null});
  for(const bundle of PRESETS)expect(parseProfileJson(exportProfileJson(bundle.profile)).profile?.vne_kind).toBe('tas');
 });
 it('drops the off-chart current and suggested group but retains theoretical simple guidance',()=>{
  const s={...high,flapIndex:0,iasKt:65,tasKt:100};
  const m=display(p,s);
  expect(m.currentRow).toBeNull();expect(m.cells.every(c=>c.state==='other')).toBe(true);
  expect(m.recommendedRow).toBe(2);expect(m.simple.suggestion?.label).toBe('3');
  const faster=display(p,{...s,flapIndex:4,iasKt:125,tasKt:170});
  expect(faster.recommendedRow).toBeNull();expect(faster.simple.suggestion?.label).toBe('6');
  expect(faster.marker.pos).toBe(1);expect(faster.vneExceeded).toBe(true);
 });
 it('keeps an explicit, stable fallback when density is absent or the limit is below stall',()=>{
  const missing=display(p,{...high,airDensityKgM3:null});
  expect(missing.scaleNotice).toContain('density unavailable');
  expect(missing.boundaries).toEqual([40,52,64,76,88,100,150]);
  expect(missing.vneLimit).toBeNull();expect(missing.alert).toBe('FAST');
  const below=display(p,{...high,airDensityKgM3:.01});
  expect(below.scaleNotice).toContain('at/below stall');expect(below.boundaries).toEqual(missing.boundaries);
  const fixed=display(p,{...high,iasKt:120},100,1000,1000,'fixed');
  expect(fixed.vneOverflowEnd).toBeCloseTo((100-40)/110);
  expect(display(p,{...high,iasKt:80},120,1000,1000,'fixed').vneOverflowEnd).toBeNull();
 });
 it('draws TAS as a fixed-scale extension beyond the IAS marker only',()=>{
  const s={...high,iasKt:80,tasKt:100};
  const fixed=display(p,s,80,1000,1000,'fixed');
  expect(fixed.tasMarker).not.toBeNull();expect(fixed.tasMarker!.pos).toBeCloseTo((100-40)/110);expect(fixed.tasMarker!.pos).toBeGreaterThan(fixed.marker.pos!);
  expect(display(p,s,80,1000,1000,'dynamic').tasMarker).toBeNull();
  expect(display(p,{...s,tasKt:80},80,1000,1000,'fixed').tasMarker).toBeNull();
  expect(display(p,{...s,tasKt:undefined},80,1000,1000,'fixed').tasMarker).toBeNull();
 });
 it('does not compare TAS to IAS in validation, extends the visual bound beyond the final IAS trigger',()=>{
  const typed={...p,vne:60};
  expect(validateProfile(typed).ok).toBe(true);
  const m=display(typed,high,null,1000,1000,'fixed');
  expect(m.cells).toHaveLength(6);
  expect(m.boundaries!.at(-1)).toBeGreaterThan(m.boundaries!.at(-2)!);
  expect(m.boundaries?.slice(1,-1)).toEqual(p.transitions.map(t=>t.no_ballast_kt));
 });
});


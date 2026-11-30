import {describe,it,expect} from 'vitest';
import {buildDisplayModel,deriveLink} from '../../core/display-model';
import {CurrentFlapResolver} from '../../core/flapmap';
import {validateProfile} from '../../core/validate';
import {exportProfileJson,parseProfileJson} from '../../core/profile';
import {PRESETS} from '../../profiles';
import {makeProfile,sample} from './helpers';
import type {Profile} from '../../core/types';
import type {SimSample} from '../../core/sim';

function display(profile:Profile, s:SimSample, smoothIas:number|null=null, received=1000, now=1000){
 return buildDisplayModel({profile,validation:validateProfile(profile),sample:s,link:deriveLink(s,received,now),ias:smoothIas,flap:new CurrentFlapResolver().resolve(profile,s,now)});
}
describe('explicit TAS VNE',()=>{
 const p=makeProfile(6);p.vne=150;p.vne_kind='tas';
 const high=sample({flapCount:6,flapIndex:3,iasKt:90,tasKt:151,airDensityKgM3:0.45});
 it('uses actual TAS even when IAS and its smoothing are well below VNE, preserving every band',()=>{
  const m=display(p,high,60);
  expect(m.vneExceeded).toBe(true);expect(m.alert).toBe('FAST');
  expect(m.vneLimit?.iasKt).toBeCloseTo(150*Math.sqrt(.45/1.225));
  expect(m.vneLimit?.iasKt).toBeLessThan(p.transitions.at(-1)!.no_ballast_kt!);
  expect(m.cells).toHaveLength(6);expect(m.boundaries?.slice(1,-1)).toEqual(p.transitions.map(t=>t.no_ballast_kt));
  expect(m.simple.suggestion).toEqual(display(p,{...high,airDensityKgM3:1.225,tasKt:149},140).simple.suggestion);
  // Even if very dense air extends the display above the nominal end, the
  // display-only equivalent must not create a new recommendation bucket.
  const above={...high,iasKt:160,airDensityKgM3:2,tasKt:149};
  expect(display(p,above).boundaries!.at(-1)).toBeGreaterThan(160);
  expect(display(p,above).simple.suggestion).toBeNull();
  expect(display(p,{...high,tasKt:150}).vneExceeded).toBe(false);
  expect(display(p,{...high,tasKt:149,iasKt:180},180).alert).toBeNull();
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
  expect(display(reopened,{...high,iasKt:90,tasKt:500}).vneExceeded).toBe(false);
  expect(display(reopened,{...high,iasKt:200,tasKt:null}).alert).toBe('FAST');
  expect(display(p,sample({iasKt:180,tasKt:undefined,airDensityKgM3:undefined}))).toMatchObject({vneExceeded:false,vneLimit:null,alert:null});
  for(const bundle of PRESETS)expect(parseProfileJson(exportProfileJson(bundle.profile)).profile?.vne_kind).toBe('tas');
 });
 it('does not compare TAS to IAS in validation, extends the visual bound beyond the final IAS trigger',()=>{
  const typed={...p,vne:60};
  expect(validateProfile(typed).ok).toBe(true);
  const m=display(typed,high);
  expect(m.cells).toHaveLength(6);
  expect(m.boundaries!.at(-1)).toBeGreaterThan(m.boundaries!.at(-2)!);
  expect(m.boundaries?.slice(1,-1)).toEqual(p.transitions.map(t=>t.no_ballast_kt));
 });
});


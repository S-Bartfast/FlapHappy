import { afterAll,beforeAll,expect,it } from 'vitest';
import {startEnv,type Env} from './browser-env';
import {makeProfile,sample} from '../unit/helpers';
import {defaultSettings} from '../../core/settings';
let env:Env;beforeAll(async()=>{env=await startEnv();});afterAll(async()=>{expect(env.errors).toEqual([]);await env.close();});

it('keeps IAS, weight and AGL geometry stable across divider and label changes at the same viewport',async()=>{
 const full=makeProfile(8);full.flaps.forEach((r,i)=>r.label=['L','6','5','N','4','3','2','1'][i]);
 full.transitions.forEach((r,i)=>{r.no_ballast_kt=[60,62,64,90,110,130,150][i];r.max_ballast_kt=[65,67,69,95,115,135,155][i];});
 full.vne=190;full.vne_kind='tas';
 const merged=structuredClone(full);for(const i of [0,1])merged.transitions[i].exclude_from_display=true;
 const d=await env.newPage('?seed=demo',{width:780,height:900});
 let p=full,group=false,ticks=false,density=1.225;
 const c=await env.browser.newPage({viewport:{width:780,height:500}});
 await c.route('**/api/state',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:true,profile:p,sample:sample({totalWeightKg:400,flapCount:8,flapIndex:0,iasKt:80,aglFt:600,airDensityKgM3:density,tasKt:80/Math.sqrt(density/1.225)}),receivedAt:Date.now(),ballast:0,units:'kt',height:'ft',agl:defaultSettings().agl,zoom:1,showTransitions:ticks,groupHiddenFlapLabels:group,showBallast:true,showAgl:true})}));
 await c.goto(env.url+'panel.html');
 const hosts=[[d,'.fh-display '],[c,'']] as const;
 async function apply(profile:typeof full,groupLabels:boolean,showTicks:boolean){
   p=profile;group=groupLabels;ticks=showTicks;
   await d.evaluate(({p,group,ticks})=>{const w=(window as any).__flapHappy;w.app.setActiveProfile(p,true);w.app.setGroupHiddenFlapLabels(group);w.app.setShowBallast(true);w.app.setShowAgl(true);w.app.setShowTransitions(ticks);Object.assign(w.sim.controls,{totalWeightKg:400,flapCount:8,flapIndex:0,iasKt:80,aglFt:600,densityOverrideKgM3:1.225});w.sim.tick(0);},{p,group,ticks});
   for(const [page,prefix] of hosts){
     const n=p===full?8:6,first=p===full?'L':group?'L-6-5':'5';
     await page.waitForFunction(({prefix,n,first,ticks})=>{const els=document.querySelectorAll(prefix+'.fh-cell');const labels=document.querySelector<HTMLElement>(prefix+'.fh-tick-row');return els.length===n&&els[0].textContent===first&&!!labels&&(getComputedStyle(labels).display!=='none')===ticks;},{prefix,n,first,ticks});
   }
 }
 async function geometry(){
   return Promise.all(hosts.map(async([page,prefix])=>page.evaluate(prefix=>['.fh-ias-row','.fh-weight-row','.fh-agl-row'].map(sel=>{const el=document.querySelector<HTMLElement>(prefix+sel)!;const r=el.getBoundingClientRect();const label=el.querySelector('.fh-label')!;return [Number(r.width.toFixed(2)),Number(r.height.toFixed(2)),getComputedStyle(label).fontSize];}),prefix)));
 }
 try{
   await apply(full,false,false);const baseline=await geometry();
   await apply(full,true,false);expect(await geometry()).toEqual(baseline);
   await apply(merged,false,false);expect(await geometry()).toEqual(baseline);
   await apply(merged,true,false);expect(await geometry()).toEqual(baseline);
   await apply(merged,true,true);expect(await geometry()).toEqual(baseline);
   await d.setViewportSize({width:350,height:900});await c.setViewportSize({width:350,height:500});
   await apply(full,false,true);const narrow=await geometry();
   expect(narrow).not.toEqual(baseline);
   for(const [page,prefix] of hosts)await page.waitForFunction(prefix=>document.querySelector(prefix+'.fh-ticklabels')?.getAttribute('data-lanes')==='2',prefix);
   await apply(full,false,false);expect(await geometry()).toEqual(narrow);
   await apply(merged,true,true);expect(await geometry()).toEqual(narrow);
   // In merged upstream #23 the dynamic VNE limit may clip entire bands.
   // The physical profile count, and therefore unrelated row sizes, is stable.
   density=.45;
   await d.evaluate(()=>{const sim=(window as any).__flapHappy.sim;sim.controls.densityOverrideKgM3=.45;sim.tick(0);});
   for(const [page,prefix] of hosts)await page.waitForFunction(prefix=>document.querySelectorAll(prefix+'.fh-cell').length<6,prefix);
   expect(await geometry()).toEqual(narrow);
   density=1.225;
   await apply(merged,true,true);expect(await geometry()).toEqual(narrow);
 }finally{await d.close();await c.close();}
});

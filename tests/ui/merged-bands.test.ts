import { afterAll,beforeAll,expect,it } from 'vitest';
import {startEnv,type Env} from './browser-env';
import {makeProfile,sample} from '../unit/helpers';
import {defaultSettings} from '../../core/settings';
let env:Env;beforeAll(async()=>{env=await startEnv();});afterAll(async()=>{expect(env.errors).toEqual([]);await env.close();});

it('same merged groups and exact handle in desktop and cockpit',async()=>{
 const p=makeProfile(8);p.flaps.forEach((r,i)=>r.label=['L','6','5','N','4','3','2','1'][i]);
 for(const i of [0,1,4])p.transitions[i]={no_ballast_kt:null,max_ballast_kt:null,exclude_from_display:true};
 const d=await env.newPage('?seed=demo',{width:820,height:900});
 await d.evaluate(p=>{const w=(window as any).__flapHappy;w.app.setActiveProfile(p,true);w.app.setShowTransitions(true);w.app.setGroupHiddenFlapLabels(true);Object.assign(w.sim.controls,{totalWeightKg:400,flapCount:8,flapIndex:6,iasKt:80});w.sim.tick(0);},p);
 let groupLabels=true;
 const c=await env.browser.newPage({viewport:{width:350,height:500}});
 await c.route('**/api/state',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:true,profile:p,sample:sample({totalWeightKg:400,flapCount:8,flapIndex:6,iasKt:80}),receivedAt:Date.now(),ballast:0,units:'kt',height:'ft',agl:defaultSettings().agl,zoom:1,showTransitions:true,groupHiddenFlapLabels:groupLabels})}));
 await c.goto(env.url+'panel.html');
 for(const [page,prefix] of [[d,'.fh-display '],[c,'']] as const){
   await page.waitForSelector(prefix+'.fh-cell.current');
   expect(await page.locator(prefix+'.fh-cell').allTextContents()).toEqual(['L-6-5','N','4-3','2','1']);
   expect(await page.locator(prefix+'.fh-cell.current').textContent()).toBe('L-6-5');
   expect(await page.locator(prefix+'.fh-badge').textContent()).toBe('6');
   expect(await page.locator(prefix+'.fh-ticktext').count()).toBe(6);
 }
 groupLabels=false;await d.evaluate(()=>(window as any).__flapHappy.app.setGroupHiddenFlapLabels(false));
 for(const [page,prefix] of [[d,'.fh-display '],[c,'']] as const){
   await page.waitForFunction(prefix=>document.querySelector(prefix+'.fh-cell.current')?.textContent==='5',prefix);
   expect(await page.locator(prefix+'.fh-cell').allTextContents()).toEqual(['5','N','3','2','1']);
   expect(await page.locator(prefix+'.fh-badge').textContent()).toBe('6');
   expect(await page.locator(prefix+'.fh-ticktext').count()).toBe(6);
 }
 await d.click('.fh-cog');await d.click('.fh-profile-details > summary');
 const hidden=d.locator('.fh-trow').last();
 expect(await hidden.getByRole('switch',{name:'Show divider Transition L -> 6'}).isChecked()).toBe(false);
 expect(await hidden.locator('.fh-speed:visible').count()).toBe(0);
 expect(await hidden.getAttribute('class')).toContain('fh-transition-hidden');
 const visible=d.locator('.fh-trow').nth(4);
 expect(await visible.getByRole('switch').isChecked()).toBe(true);
 expect(await visible.locator('.fh-speed:visible').count()).toBe(2);
 for (const width of [820,580,360]) {
   await d.setViewportSize({width,height:900});
   const row=await visible.boundingBox();
   expect(row!.x).toBeGreaterThanOrEqual(0);
   expect(row!.x+row!.width).toBeLessThanOrEqual(width+1);
 }
 await d.close();await c.close();
});

it('global override updates desktop and cockpit without editing the profile',async()=>{
 const p=makeProfile(8);p.transitions[0].exclude_from_display=true;p.transitions[1].exclude_from_display=true;
 const d=await env.newPage('?seed=demo',{width:820,height:900});
 await d.evaluate(p=>{const w=(window as any).__flapHappy;w.app.setActiveProfile(p,true);Object.assign(w.sim.controls,{totalWeightKg:400,flapCount:8,flapIndex:6,iasKt:80});w.sim.tick(0);},p);
 let override=false;
 const c=await env.browser.newPage({viewport:{width:350,height:500}});
 await c.route('**/api/state',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:true,profile:p,sample:sample({totalWeightKg:400,flapCount:8,flapIndex:6,iasKt:80}),receivedAt:Date.now(),ballast:0,units:'kt',height:'ft',agl:defaultSettings().agl,zoom:1,showTransitions:true,showAllFlapTransitions:override})}));
 await c.goto(env.url+'panel.html');
 await d.waitForFunction(()=>document.querySelectorAll('.fh-display .fh-cell').length===6);
 await c.waitForFunction(()=>document.querySelectorAll('.fh-cell').length===6);
 await d.click('.fh-cog');if(!(await d.locator('.fh-options-details').getAttribute('open')))await d.click('.fh-options-details > summary');await d.locator('.fh-group-hidden-labels').locator('..').click();
 expect(await d.locator('.fh-group-hidden-labels').isChecked()).toBe(true);
 await d.locator('.fh-show-all-transitions').locator('..').click();override=true;
 expect(await d.locator('.fh-group-hidden-labels').isDisabled()).toBe(true);
 expect(await d.locator('.fh-group-hidden-labels').isChecked()).toBe(true);
 await d.waitForFunction(()=>document.querySelectorAll('.fh-display .fh-cell').length===8);
 await c.waitForFunction(()=>document.querySelectorAll('.fh-cell').length===8);
 await d.locator('.fh-show-all-transitions').locator('..').click();override=false;
 expect(await d.locator('.fh-group-hidden-labels').isDisabled()).toBe(false);
 expect(await d.locator('.fh-group-hidden-labels').isChecked()).toBe(true);
 await d.waitForFunction(()=>document.querySelectorAll('.fh-display .fh-cell').length===6);
 await c.waitForFunction(()=>document.querySelectorAll('.fh-cell').length===6);
 await d.close();await c.close();
});
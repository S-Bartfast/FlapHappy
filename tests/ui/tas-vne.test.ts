import {afterAll,beforeAll,expect,it} from 'vitest';
import {startEnv,type Env} from './browser-env';
import {makeProfile,sample} from '../unit/helpers';
import {defaultSettings} from '../../core/settings';
let env:Env;
beforeAll(async()=>{env=await startEnv();});afterAll(async()=>{expect(env.errors).toEqual([]);await env.close();});
it('displays explicit TAS warning and estimated IAS limit independently in the cockpit renderer',async()=>{
 const p=makeProfile(6);p.vne=150;p.vne_kind='tas';
 let current=sample({flapCount:6,flapIndex:3,iasKt:90,tasKt:151,airDensityKgM3:.45,aglFt:600});
 let fresh=true,simple=false;
 const page=await env.browser.newPage({viewport:{width:350,height:500}});
 await page.route('**/api/state',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:true,profile:p,sample:current,receivedAt:Date.now()-(fresh?0:3000),ballast:0,units:'kt',height:'ft',agl:defaultSettings().agl,zoom:1,showTransitions:true,simpleFlap:simple})}));
 await page.goto(env.url+'panel.html');
 const warning=page.locator('.fh-vne-warning'),marker=page.locator('.fh-vne-marker');
 try{
  await warning.waitFor({state:'visible'});expect(await warning.textContent()).toContain('TAS');
  await marker.waitFor({state:'visible'});
  const pos=await marker.evaluate(e=>parseFloat((e as HTMLElement).style.left));expect(pos).toBeCloseTo((150*Math.sqrt(.45/1.225)-40)/(150-40)*100,1);
  expect(await page.locator('.fh-cell').count()).toBe(6);
  expect(await page.locator('.fh-ticktext').allTextContents()).toEqual(['40','52','64','76','88','100','150']);
  current={...current,tasKt:149,iasKt:200};
  await warning.waitFor({state:'hidden'});expect(await page.locator('.fh-readout.fast').count()).toBe(0);
  current={...current,tasKt:151,airDensityKgM3:null,iasKt:null,totalWeightKg:null};
  await warning.waitFor({state:'visible'});await marker.waitFor({state:'hidden'});
  simple=true;await page.waitForFunction(()=>getComputedStyle(document.querySelector('.fh-ias-row')!).display==='none');
  expect(await warning.isVisible()).toBe(true);
  fresh=false;await warning.waitFor({state:'hidden'});
  fresh=true;await warning.waitFor({state:'visible'});
  current={...current,connected:false};await warning.waitFor({state:'hidden'});
  current={...current,connected:true,tasKt:undefined};await page.waitForTimeout(400);expect(await warning.isVisible()).toBe(false);
 }finally{await page.close();}
});

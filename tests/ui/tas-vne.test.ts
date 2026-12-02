import {afterAll,beforeAll,expect,it} from 'vitest';
import {startEnv,type Env} from './browser-env';
import {makeProfile,sample} from '../unit/helpers';
import {defaultSettings} from '../../core/settings';

let env:Env;
beforeAll(async()=>{env=await startEnv();});
afterAll(async()=>{expect(env.errors).toEqual([]);await env.close();});

it('draws just the limit and completed IAS overflow, with a separate raw TAS cue',async()=>{
 const density=.45, limit=150*Math.sqrt(density/1.225);
 const profile=makeProfile(6);
 profile.vne=150;
 profile.vne_kind='tas';
 profile.marker_smoothing_ms=0;
 let current=sample({flapCount:6,flapIndex:3,iasKt:80,tasKt:149,airDensityKgM3:density,aglFt:600});
 let fresh=true,simple=false,responseCount=0;
 let scale:'dynamic'|'fixed'|undefined;
 let units:'kt'|'kmh'='kt';
 const page=await env.browser.newPage({viewport:{width:350,height:500}});
 await page.route('**/api/state',r=>{
  responseCount++;
  return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:true,profile,sample:current,receivedAt:Date.now()-(fresh?0:3000),ballast:0,units,vneRibbonScale:scale,height:'ft',agl:defaultSettings().agl,zoom:1,showTransitions:true,simpleFlap:simple})});
 });
 const marker=page.locator('.fh-vne-marker'), overflow=page.locator('.fh-vne-fill');
 const cue=page.locator('.fh-panel.tas-exceeded'), status=page.locator('.fh-vne-status');
 const track=page.locator('.fh-track').first();
 const limits=['40','52','64','76','88','100','150'];
 const settle=async()=>{
  const requests=responseCount;
  await expect.poll(()=>responseCount).toBeGreaterThanOrEqual(requests+2);
 };
 try{
  await page.goto(env.url+'panel.html');
  await page.locator('.fh-cell').first().waitFor();
  expect(await marker.isVisible()).toBe(false);
  expect(await overflow.isVisible()).toBe(false);
  expect(await page.locator('.fh-cell').count()).toBe(5);
  expect(await page.locator('.fh-ticktext').allTextContents()).toEqual(['40','52','64','76','88',String(Math.round(limit))]);
  const fullWidth=await page.locator('.fh-panel').evaluate(el=>(el as HTMLElement).style.width);
  expect(await page.locator('.fh-fill').evaluate(el=>parseFloat((el as HTMLElement).style.width))).toBeCloseTo((80-40)/(limit-40)*100,2);
  current={...current,iasKt:110,tasKt:151,flapIndex:0};
  await cue.waitFor({state:'visible'});
  expect(await page.locator('.fh-fill').evaluate(el=>(el as HTMLElement).style.width)).toBe('100%');
  expect(await page.locator('.fh-readout').evaluate(el=>getComputedStyle(el).color)).toBe('rgb(255, 90, 90)');
  expect(await page.locator('.fh-cell.current,.fh-cell.recommended').count()).toBe(0);
  expect(await page.locator('.fh-panel').evaluate(el=>(el as HTMLElement).style.width)).toBe(fullWidth);
  expect(await overflow.isVisible()).toBe(false);
  expect(await track.evaluate(el=>getComputedStyle(el).borderTopColor)).not.toBe('rgb(255, 90, 90)');
  current={...current,flapIndex:4};
  simple=true;
  await page.locator('.fh-simple-pill').filter({visible:true}).waitFor();
  expect(await page.locator('.fh-simple-pill').filter({visible:true}).textContent()).toBe('6');
  simple=false;
  current={...current,iasKt:80,tasKt:149,flapIndex:3};
  units='kmh';await settle();
  expect(await page.locator('.fh-readout').textContent()).toBe('148 km/h');
  expect((await page.locator('.fh-ticktext').allTextContents()).at(-1)).toBe(String(Math.round(limit*1.852)));
  current={...current,airDensityKgM3:null,tasKt:151};
  await page.locator('.fh-scale-notice').waitFor({state:'visible'});
  expect(await page.locator('.fh-scale-notice').textContent()).toContain('density unavailable');
  expect(await page.locator('.fh-cell').count()).toBe(6);
  expect(await marker.isVisible()).toBe(false);
  expect(await page.locator('.fh-readout').evaluate(el=>getComputedStyle(el).color)).toBe('rgb(255, 90, 90)');
  current={...current,airDensityKgM3:density,tasKt:149};units='kt';scale='fixed';
  await marker.waitFor({state:'visible'});
  expect(await page.locator('.fh-scale-notice').isVisible()).toBe(false);
  const style=await marker.evaluate(e=>parseFloat((e as HTMLElement).style.left));
  expect(style).toBeCloseTo((limit-40)/110*100,2);
  expect(await overflow.isVisible()).toBe(false);
  expect(await cue.count()).toBe(0);
  expect(await page.locator('.fh-cell').count()).toBe(6);
  expect(await page.locator('.fh-ticktext').allTextContents()).toEqual(limits);
  expect(await page.locator('.fh-vne-warning,.fh-vne-label,.fh-vne-region').count()).toBe(0);

  current={...current,iasKt:limit,tasKt:150};
  await settle();
  expect(await overflow.isVisible()).toBe(false);
  expect(await cue.count()).toBe(0);

  current={...current,iasKt:100,tasKt:151};
  await overflow.waitFor({state:'visible'});
  await cue.waitFor({state:'visible'});
  const fillBounds=await overflow.evaluate(e=>[(e as HTMLElement).style.left,(e as HTMLElement).style.width].map(parseFloat));
  expect(fillBounds[0]).toBeCloseTo(style,2);
  expect(fillBounds[0]+fillBounds[1]).toBeCloseTo((100-40)/110*100,2);
  expect(await status.textContent()).toBe('VNE exceeded (TAS)');
  expect(await status.evaluate(e=>getComputedStyle(e).clip)).toBe('rect(0px, 0px, 0px, 0px)');
  const color=()=>track.evaluate(e=>getComputedStyle(e).borderTopColor);
  expect(await color()).toBe('rgb(255, 90, 90)');
  await settle();
  expect(await color()).toBe('rgb(255, 90, 90)');

  current={...current,tasKt:149};
  await cue.waitFor({state:'hidden'});
  expect(await overflow.isVisible()).toBe(true);

  current={...current,iasKt:160,tasKt:160,airDensityKgM3:1.225};
  await page.locator('.fh-vne-marker.end').waitFor({state:'visible'});
  await cue.waitFor({state:'visible'});
  expect(await overflow.isVisible()).toBe(false);
  expect(await color()).toBe('rgb(255, 90, 90)');
  expect(await page.locator('.fh-ticktext').allTextContents()).toEqual(limits);
  const [lineBox,trackBox]=await Promise.all([marker.boundingBox(),track.boundingBox()]);
  expect(lineBox!.x+lineBox!.width).toBeLessThanOrEqual(trackBox!.x+trackBox!.width);

  current={...current,airDensityKgM3:null,iasKt:null,totalWeightKg:null};
  await marker.waitFor({state:'hidden'});
  expect(await color()).toBe('rgb(255, 90, 90)');
  simple=true;
  const currentFlap=page.locator('.fh-simple-current');
  await currentFlap.waitFor({state:'visible'});
  expect(await currentFlap.evaluate(e=>getComputedStyle(e).boxShadow)).toContain('255, 90, 90');
  fresh=false;await cue.waitFor({state:'hidden'});
  expect(await status.textContent()).toBe('');
  fresh=true;await cue.waitFor({state:'visible'});
  current={...current,connected:false};await cue.waitFor({state:'hidden'});
  current={...current,connected:true,tasKt:undefined};
  await settle();
  expect(await cue.count()).toBe(0);
 }finally{await page.close();}
});

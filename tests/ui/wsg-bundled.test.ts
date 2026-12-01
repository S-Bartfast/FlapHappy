
import { expect, it } from 'vitest';
import { _electron as electron, chromium } from 'playwright-core';
import { chromePath } from './browser-env';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { exportProfileJson } from '../../core/profile';
import { makeProfile } from '../unit/helpers';
import { sample } from '../unit/helpers';

const root=path.resolve(__dirname,'../..');
const bin=(()=>{try{return require('electron') as string;}catch{return '';}})();
const canRun=!!bin&&fs.existsSync(path.join(root,'dist/main.js'))&&(process.platform==='win32'||!!process.env.DISPLAY);
const variant='AS33-18-GF';
const id='WSG:'+variant;
const labels=['L','6','5','N','4','3','2','1'];
// Public catalog revision 27, captured 2026-12-01.
const light=[0,41.57883369330454,46.43844492440605,51.29805615550756,59.40388768898488,69.64794816414687,84.2267818574514,96.64794816414685];
const heavy=[0,46.43844492440605,52.36717062634989,57.77105831533477,68.03455723542116,78.84233261339092,93.94600431965442,106.36717062634987];
const catalog={schema:'wsg.flaphappy.catalog/2',revision:27,profiles:[{
 schema:'wsg.flaphappy.profile/1',variantKey:variant,handleCount:8,lightWeightKg:485,heavyWeightKg:600,lightStallIasKph:66.996,heavyStallIasKph:74.016,
 bands:labels.map((label,i)=>({label,handleIndex:7-i,lightStartKt:light[i],heavyStartKt:heavy[i],excludeFromDisplay:i===1||i===2}))
}]};
const rules={ok:true,gliders:[{GliderKey:variant}],rules:[{RuleType:'EXACT',Pattern:'gotfriends_schleicher_as_33_me_18m',GliderKey:variant}]};
const reference={ok:true,schemaVersion:1,status:'matched',glider:{gliderKey:variant,hasFlaps:true,flapCount:8,flapLabels:Object.fromEntries(labels.map((label,i)=>[8-i,label])),vneTasKph:282}};
const feed=async()=>await (await fetch('http://127.0.0.1:47321/api/state')).json();
async function wait<T>(fn:()=>Promise<T>,message:string){
 for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch{}await new Promise(r=>setTimeout(r,100));}
 throw Error('Waiting for '+message);
}

it.skipIf(!canRun)('uses exact bundled and custom profiles instead of stale disk downloads, then recovers current WSG',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fh-wsg-bundled-'));
 const user=path.join(tmp,'user'),entry=path.join(tmp,'entry'),cache=path.join(user,'wsg-catalog');
 fs.mkdirSync(cache,{recursive:true});fs.mkdirSync(entry);
 const api='https://wesimglide.org/api/';
 const alias='gotfriends_schleicher_as_33_me_18m';
 const disk=JSON.parse(JSON.stringify(catalog));disk.revision=26;disk.profiles[0].bands[3].lightStartKt=53;
 catalog.profiles[0].bands[3].lightStartKt=54;
 fs.writeFileSync(path.join(user,'settings.json'),JSON.stringify({schema:'flaphappy.settings/1',ui:{show_transitions:true}}));
 const seed=(url:string,data:unknown)=>fs.writeFileSync(path.join(cache,createHash('sha256').update(url).digest('hex')+'.json'),JSON.stringify(data));
 seed(api+'flap-happy/catalog-v2.json',disk);seed(api+'GetGliderRules.php',rules);
 seed(api+'GetGliderReference.php?'+new URLSearchParams({type:alias,wingMeters:'18'}),reference);
 seed(api+'GetGliderReference.php?'+new URLSearchParams({type:variant}),reference);
 let online=false,hold=true;
 const waiting:import('node:http').ServerResponse[]=[];
 const server=createServer((req,res)=>{
  if(!online){if(hold){waiting.push(res);return;}res.writeHead(503);res.end('offline');return;}
  const route=new URL(req.url??'/','http://localhost').pathname;
  const p=route.endsWith('catalog-v2.json')?catalog:route.endsWith('GetGliderRules.php')?rules:route.endsWith('GetGliderReference.php')?reference:null;
  res.writeHead(p?200:404,{'Content-Type':'application/json'});res.end(JSON.stringify(p));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const local='http://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port;
 fs.writeFileSync(path.join(entry,'package.json'),JSON.stringify({name:'fh-test',version:'1.0.0',main:'index.cjs'}));
 fs.writeFileSync(path.join(entry,'index.cjs'),[
   'const original=globalThis.fetch;',
   'globalThis.fetch=(input,options)=>{const u=new URL(String(input));return original(u.origin==="https://wesimglide.org"?'+JSON.stringify(local)+'+u.pathname+u.search:input,options);};',
   'require('+JSON.stringify(path.join(root,'dist/main.js'))+');'
 ].join('\n'));
 const trace=path.join(tmp,'as33.jsonl');
 fs.writeFileSync(trace,Array.from({length:20},(_,i)=>JSON.stringify(sample({t:1000+i*100,aircraftTitle:'AS 33 Me 18 m',aircraftContainer:'gotfriends_schleicher_as_33_me',wingSpanM:18,totalWeightKg:500,flapCount:8,flapIndex:2}))).join('\n'));
 const args=[entry,'--no-sandbox','--user-data='+user,'--source=replay','--loop','--trace='+trace];
 const originalCache=Object.fromEntries(fs.readdirSync(cache).map(f=>[f,fs.readFileSync(path.join(cache,f),'utf8')]));
 const localProfile=makeProfile(8,{id:'pilot-as33'});
 const customFile=path.join(user,'profiles',localProfile.id+'.json');
 fs.mkdirSync(path.dirname(customFile));fs.writeFileSync(customFile,exportProfileJson(localProfile));
 const originalCustom=fs.readFileSync(customFile,'utf8');
 const unchanged=()=>expect(Object.fromEntries(fs.readdirSync(cache).map(f=>[f,fs.readFileSync(path.join(cache,f),'utf8')]))).toEqual(originalCache);
 let app:import('playwright-core').ElectronApplication|undefined;
 let browser:import('playwright-core').Browser|undefined;
 const releaseOffline=()=>{hold=false;for(const r of waiting.splice(0)){r.writeHead(503);r.end('offline');}};
 try{
  const launch=async(extra:string[]=args)=>{app=await electron.launch({executablePath:bin,args:extra,cwd:root});return app.firstWindow();};
  let page=await launch();
  await wait(async()=> (await feed()).profile?.id==='Bundled:as33-18-gf','bundled default while remote remains pending');
  expect(waiting.length).toBeGreaterThan(0);
  expect((await feed()).profileSource).toBe('bundled');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBeCloseTo(light[3],1);
  expect(await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg'))).toBeNull();
  expect(await page.locator('[aria-label="Active profile"] .fh-title').textContent()).toContain('Bundled default');
  releaseOffline();
  await page.locator('.fh-external-toggle').click();
  const panel=await wait(async()=>app!.windows().find(w=>w.url().endsWith('/panel.html')),'external panel');
  await panel.waitForSelector('.fh-cell.current');
  expect(await panel.locator('.fh-cell').count()).toBe(6);
  browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
  const cockpit=await browser.newPage();await cockpit.goto('http://127.0.0.1:47321/panel.html');
  await cockpit.waitForSelector('.fh-cell.current');
  for(const view of [panel,cockpit])await view.waitForFunction(()=>Array.from(document.querySelectorAll('.fh-ticktext')).some(e=>e.textContent==='52'));
  unchanged();
  // Real retry path, same connected replay aircraft, no restart.
  online=true;
  await wait(async()=> (await feed()).profile?.id===id,'fresh WSG recovery');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(54);
  for(const view of [panel,cockpit])await view.waitForFunction(()=>Array.from(document.querySelectorAll('.fh-ticktext')).some(e=>e.textContent==='54'));
  await browser.close();browser=undefined;
  expect((await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg')) as any)?.revision).toBe(27);
  const mode=page.getByRole('combobox',{name:'Profile mode'});
  await mode.selectOption('manual');
  await page.getByRole('combobox',{name:'Active profile'}).selectOption(id);
  await wait(async()=> (await feed()).profile?.id===id,'manual published choice');
  // Valid data fetched in this run remains current-session WSG, even
  // if the network goes away. A new run cannot inherit those bytes.
  online=false;await page.waitForTimeout(250);
  expect((await feed()).profile?.id).toBe(id);
  await app!.close();app=undefined;
  page=await launch();
  await wait(async()=> (await feed()).profile?.id==='Bundled:as33-18-gf','manual WSG choice falls back to bundled after restart');
  expect(await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg'))).toBeNull();
  await page.getByRole('combobox',{name:'Profile mode'}).selectOption('auto');
  await page.click('.fh-main-settings');
  await page.getByRole('combobox',{name:'Edit profile'}).selectOption(localProfile.id);
  await page.locator('.fh-use-custom').click();
  await wait(async()=> (await feed()).profile?.id===localProfile.id,'explicit custom assignment');
  expect((await feed()).profileSource).toBe('local');
  await app!.close();app=undefined;
  page=await launch();
  await wait(async()=> (await feed()).profile?.id===localProfile.id,'custom on offline restart');
  expect(await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg'))).toBeNull();
  expect(fs.readFileSync(customFile,'utf8')).toBe(originalCustom);
  unchanged();await app!.close();app=undefined;
  // Custom takes priority even when WSG succeeds on a new app startup.
  online=true;
  page=await launch();
  await wait(async()=> (await feed()).profile?.id===localProfile.id,'custom on online restart');
  await wait(async()=> (await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg')) as any)?.revision===27,'current catalog loaded');
  expect((await feed()).profile.id).toBe(localProfile.id);
  expect(fs.readFileSync(customFile,'utf8')).toBe(originalCustom);
  unchanged();
  await app!.close();app=undefined;
  // The assignment cannot jump to a different aircraft. No guessed
  // bundled profile for an unknown package with a similar name/count.
  online=false;
  fs.writeFileSync(trace,Array.from({length:20},(_,i)=>JSON.stringify(sample({t:1000+i*100,aircraftTitle:'Unknown glider',aircraftContainer:'other_vendor_as33',wingSpanM:18,totalWeightKg:500,flapCount:8,flapIndex:2}))).join('\n'));
  page=await launch();
  await wait(async()=> {const f=await feed();return f.ready&&f.sample?.aircraftTitle==='Unknown glider'&&f.profile===null;},'unknown aircraft has no guessed profile');
  expect((await feed()).profileSource).toBe('none');
  online=true;
  await wait(async()=> {const f=await feed();return f.profile===null&&f.profileMessage?.includes('No matching profile');},'definitive online miss has no guessed profile');
  await app!.close();app=undefined;online=false;
  // Demo has the same three virtual defaults, usable with no service.
  const demo=path.join(tmp,'demo');fs.mkdirSync(demo);
  page=await launch([entry,'--no-sandbox','--user-data='+demo,'--source=simulated']);
  await wait(async()=> (await feed()).profile?.id==='Bundled:as33-18-gf','offline Demo default');
  await page.getByRole('combobox',{name:'Profile mode'}).selectOption('manual');
  const picker=page.getByRole('combobox',{name:'Active profile'});
  expect(await picker.locator('optgroup[label="WSG.org profiles"] option').count()).toBe(3);
  await picker.selectOption('WSG:JS3-18-BC');
  await wait(async()=> {const f=await feed();return f.profile?.id==='Bundled:js3-18-bc'&&f.sample?.flapCount===6;},'same bundled JS3 in Demo');
  expect(fs.readdirSync(path.join(demo,'profiles'))).toEqual([]);
  await app!.close();app=undefined;
  // A slow catalog on a fresh Demo startup also replaces the same logical
  // default immediately when it arrives, without creating another choice.
  const demoSlow=path.join(tmp,'demo-slow');fs.mkdirSync(demoSlow);
  hold=true;online=false;
  page=await launch([entry,'--no-sandbox','--user-data='+demoSlow,'--source=simulated']);
  await wait(async()=> (await feed()).profile?.id==='Bundled:as33-18-gf'&&waiting.length>0,'Demo bundled while fetch pending');
  hold=false;online=true;
  for(const r of waiting.splice(0)){r.writeHead(200,{'Content-Type':'application/json'});r.end(JSON.stringify(catalog));}
  await wait(async()=> (await feed()).profile?.id===id,'current WSG replaces fresh Demo bundle');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(54);
  await page.getByRole('combobox',{name:'Profile mode'}).selectOption('manual');
  const logical=page.getByRole('combobox',{name:'Active profile'});
  expect(await logical.locator('option[value="WSG:AS33-18-GF"]').count()).toBe(1);
  expect(await logical.locator('option[value^="Bundled:"]').count()).toBe(0);
  unchanged();
 }finally{releaseOffline();await browser?.close();await app?.close();await new Promise<void>(r=>server.close(()=>r()));fs.rmSync(tmp,{recursive:true,force:true});}
});

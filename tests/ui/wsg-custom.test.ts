
import { expect, it } from 'vitest';
import { _electron as electron, chromium } from 'playwright-core';
import { chromePath } from './browser-env';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from 'node:http';
import { sample } from '../unit/helpers';
import { cloneProfile, exportProfileJson } from '../../core/profile';
import { presetById } from '../../profiles';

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
const variant15='AS33-15-GF';
const light15=[0,47.50755939524837,51.29805615550756,54.54427645788337,65.8768898488121,73.43844492440606,89.08639308855291,101.50755939524836];
const heavy15=[0,51.29805615550756,55.6133909287257,59.40388768898488,71.80561555075595,79.36717062634989,95.03455723542116,107.99999999999999];
catalog.profiles.push({schema:'wsg.flaphappy.profile/1',variantKey:variant15,handleCount:8,lightWeightKg:475,heavyWeightKg:550,lightStallIasKph:70.992,heavyStallIasKph:82.008,
 bands:labels.map((label,i)=>({label,handleIndex:7-i,lightStartKt:light15[i],heavyStartKt:heavy15[i],excludeFromDisplay:i===1||i===2}))});
const rules={ok:true,gliders:[{GliderKey:variant},{GliderKey:variant15}],rules:[
 {RuleType:'EXACT',Pattern:'gotfriends_schleicher_as_33_me_18m',GliderKey:variant},
 {RuleType:'EXACT',Pattern:'gotfriends_schleicher_as_33_me_15m',GliderKey:variant15}]};
const reference={ok:true,schemaVersion:1,status:'matched',glider:{gliderKey:variant,hasFlaps:true,flapCount:8,flapLabels:Object.fromEntries(labels.map((label,i)=>[8-i,label])),vneTasKph:282}};
const feed=async()=>await (await fetch('http://127.0.0.1:47321/api/state')).json();
async function wait<T>(fn:()=>Promise<T>,message:string){
 for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch{}await new Promise(r=>setTimeout(r,100));}
 throw Error('Waiting for '+message);
}
it.skipIf(!canRun)('ordinary Save maintains one customization per exact AS33 variant with JSON, reset and preserved old tuning',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fh-wsg-ownership-'));
 const user=path.join(tmp,'user'),entry=path.join(tmp,'entry');
 fs.mkdirSync(user);fs.mkdirSync(entry);
 const oldAdjustment={mapping:JSON.stringify(labels.map((label,i)=>[7-i,label])),
   transitions:{[JSON.stringify([[5,'5'],[4,'N']])]:{lightStartKt:53.5}}};
 const previous={[variant]:oldAdjustment};
 fs.writeFileSync(path.join(user,'settings.json'),JSON.stringify({schema:'flaphappy.settings/1',wsg_profile_overrides:previous,ballast_by_profile:{[id]:0.27}}));
 const previousNamed=cloneProfile(presetById('as33-18-gf')!.profile);
 previousNamed.id='wsg-as33-18-gf-custom';previousNamed.source='user';
 previousNamed.wsgReference={variantKey:variant,visualMaxKt:previousNamed.vne,referenceWeights:[485,600]};
 previousNamed.vne=null;
 const profilesDir=path.join(user,'profiles');fs.mkdirSync(profilesDir);
 const oldFile=path.join(profilesDir,previousNamed.id+'.json');
 fs.writeFileSync(oldFile,exportProfileJson(previousNamed));const oldBytes=fs.readFileSync(oldFile,'utf8');
 let online=true;
 const server=createServer((req,res)=>{
  if(!online){res.writeHead(503);res.end('offline');return;}
  const url=new URL(req.url??'/','http://localhost'),route=url.pathname;
  const requested=url.searchParams.get('type')??'';
  const key=requested.toLowerCase().includes('15')?variant15:variant;
  const p=route.endsWith('catalog-v2.json')?catalog:route.endsWith('GetGliderRules.php')?rules:route.endsWith('GetGliderReference.php')?{...reference,glider:{...reference.glider,gliderKey:key}}:null;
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
 const writeTrace=(span:number)=>fs.writeFileSync(trace,Array.from({length:20},(_,i)=>JSON.stringify(sample({t:1000+i*100,aircraftTitle:'AS 33 Me',aircraftContainer:'gotfriends_schleicher_as_33_me',wingSpanM:span,totalWeightKg:500,flapCount:8,flapIndex:2}))).join('\n'));
 writeTrace(18);
 const args=[entry,'--no-sandbox','--user-data='+user,'--source=replay','--loop','--trace='+trace];
 let app:import('playwright-core').ElectronApplication|undefined;
 let browser:import('playwright-core').Browser|undefined;
 const settings=()=>JSON.parse(fs.readFileSync(path.join(user,'settings.json'),'utf8'));
 const managed=(key:string)=>fs.readdirSync(profilesDir).filter(f=>f.endsWith('.json')).map(f=>({file:path.join(profilesDir,f),value:JSON.parse(fs.readFileSync(path.join(profilesDir,f),'utf8'))})).filter(x=>x.value.wsg_reference?.customized===true&&x.value.wsg_reference.variant_key===key);
 let page!:import('playwright-core').Page;
 const launch=async()=>{app=await electron.launch({executablePath:bin,args,cwd:root});page=await app.firstWindow();};
 const close=async()=>{await app?.close();app=undefined;};
 const speed=()=>page.locator('[data-path="transitions[2].no_ballast_kt"]');
 const editor=()=>page.getByRole('combobox',{name:'Edit profile'});
 const save=()=>page.locator('.fh-settings .fh-save');
 const fileOf=(key:string)=>managed(key)[0].file;
 try{
  await launch();
  await wait(async()=> (await feed()).profile?.id===id,'official AS33');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(light[3]);
  await page.click('.fh-main-settings');
  await speed().waitFor();expect(await speed().inputValue()).toBe('51.3');
  expect(await page.locator('.fh-wsg-custom-name').count()).toBe(0);
  expect(await save().textContent()).toBe('Save');
  let dialogs=0;
  const unexpected=(d:import('playwright-core').Dialog)=>{dialogs++;void d.dismiss();};
  page.on('dialog',unexpected);
  await speed().fill('52');await save().click();
  await wait(async()=> managed(variant).length===1,'one customization created');
  const managed18=fileOf(variant);
  expect(managed18).not.toBe(oldFile);
  await wait(async()=> (await feed()).profile?.wsgReference?.customized===true,'automatically active customization');
  expect((await feed()).profile.wsgReference.variantKey).toBe(variant);
  await wait(async()=> (await speed().inputValue())==='52','custom editor after first save');
  const first=JSON.parse(fs.readFileSync(managed18,'utf8'));
  expect(first.source).toBe('user');expect(first.wsg_reference.weight_kg).toEqual({light:485,heavy:600});
  expect(first.vne_ms).toBeNull();expect(first.flaps.map((f:any)=>f.label)).toEqual(labels);
  expect(first.transitions.slice(0,2).every((t:any)=>t.exclude_from_display)).toBe(true);
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBeCloseTo(52,1);
  await speed().fill('53');
  await page.click('.fh-main-settings');
  const mainSave=page.locator('[aria-label="Active profile"] .fh-save');
  await mainSave.click();
  await wait(async()=> (await feed()).profile.transitions[2].no_ballast_kt>52.9,'second save applied through main Save');
  await page.click('.fh-main-settings');
  await wait(async()=> (await speed().inputValue())==='53','saved customization reopened');
  expect(managed(variant)).toHaveLength(1);expect(fileOf(variant)).toBe(managed18);
  expect(dialogs).toBe(0);
  page.off('dialog',unexpected);
  expect(fs.readFileSync(oldFile,'utf8')).toBe(oldBytes);
  expect(settings().wsg_profile_overrides).toEqual(previous);
  expect(Object.keys(settings().active_by_title)).toEqual([]);
  // Official reference is separately identifiable and cannot overwrite the customization.
  await page.getByRole('button',{name:'View official WSG values'}).click();
  await wait(async()=> (await speed().inputValue())==='51.3','untouched official editor');
  expect(await speed().isDisabled()).toBe(true);expect(await save().isDisabled()).toBe(true);
  await page.getByRole('button',{name:'Open customization'}).click();
  await wait(async()=> (await speed().inputValue())==='53','return to customization');
  // Legacy archive export preserves both old adjustment records and saved manual fraction.
  const backup=path.join(tmp,'previous.json');
  await app!.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},backup);
  await page.getByRole('button',{name:'Export previous adjustments'}).click();
  await wait(async()=>fs.existsSync(backup),'previous records exported');
  expect(JSON.parse(fs.readFileSync(backup,'utf8'))).toMatchObject({adjustments:previous,ballast_by_profile:{[id]:0.27}});
  // Standard JSON Export and explicit replacement on import, no duplicate managed file.
  const exported=path.join(tmp,'customization.json');
  await app!.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},exported);
  await page.getByRole('button',{name:'Export JSON'}).click();
  await wait(async()=>fs.existsSync(exported),'custom JSON exported');
  expect(JSON.parse(fs.readFileSync(exported,'utf8')).wsg_reference).toMatchObject({variant_key:variant,customized:true});
  await speed().fill('52');await save().click();
  await wait(async()=> (await feed()).profile.transitions[2].no_ballast_kt<52.1,'third save applied');
  await app!.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},exported);
  await page.locator('.fh-open').click();
  await page.locator('.fh-accept').waitFor();
  page.once('dialog',d=>d.accept());await page.locator('.fh-accept').click();
  await wait(async()=> (await feed()).profile.transitions[2].no_ballast_kt>52.9,'export/import restored values');
  expect(managed(variant)).toHaveLength(1);expect(fileOf(variant)).toBe(managed18);
  const bytes18=fs.readFileSync(managed18,'utf8');
  // Editing another variant while flying the 18m never changes the active aircraft.
  await editor().selectOption('WSG:'+variant15);
  await wait(async()=> (await speed().inputValue())==='54.5','15m official');
  await speed().fill('56');
  await page.locator('[data-path="weight_kg.light"]').fill('476');
  const confirmWeights=page.getByRole('checkbox',{name:'Confirm speeds for changed reference weights'});
  await confirmWeights.waitFor();expect(await save().isDisabled()).toBe(true);
  await confirmWeights.check();await save().click();
  await wait(async()=> managed(variant15).length===1,'15m customization saved');
  expect(managed(variant15)[0].value.weight_kg.light).toBe(476);
  expect((await feed()).profile.wsgReference.variantKey).toBe(variant);
  expect(fs.readFileSync(managed18,'utf8')).toBe(bytes18);
  const bytes15=fs.readFileSync(fileOf(variant15),'utf8');
  await page.click('.fh-main-settings');
  expect(await page.locator('[aria-label="Active profile"] .fh-title').textContent()).toContain('Customized');
  // Both panels receive the same assigned customization.
  await page.locator('.fh-external-toggle').click();
  const panel=await wait(async()=>app!.windows().find(w=>w.url().endsWith('/panel.html')),'external panel');
  await panel.waitForSelector('.fh-cell.current');
  browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
  const cockpit=await browser.newPage();
  await cockpit.goto('http://127.0.0.1:47321/panel.html');
  await cockpit.waitForSelector('.fh-cell.current');
  expect(await cockpit.locator('.fh-cell').allTextContents()).toEqual(await panel.locator('.fh-cell').allTextContents());
  await browser.close();browser=undefined;
  await close();
  // Identical simulator title but different true wingspan: choose exact 15m customization offline.
  online=false;writeTrace(15);
  await launch();await wait(async()=> (await feed()).profile?.wsgReference?.variantKey===variant15&&(await feed()).profile?.wsgReference?.customized,'15m offline restart');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBeCloseTo(56,1);
  expect(await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg'))).toBeNull();
  await close();
  // New official revisions do not replace either customization.
  online=true;catalog.revision=28;catalog.profiles[0].bands[3].lightStartKt=54;catalog.profiles[1].bands[3].lightStartKt=55;
  await launch();
  await wait(async()=> (await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg')) as any)?.revision===28,'new official catalog');
  expect((await feed()).profile.wsgReference.variantKey).toBe(variant15);
  expect(fs.readFileSync(fileOf(variant15),'utf8')).toBe(bytes15);
  expect(fs.readFileSync(managed18,'utf8')).toBe(bytes18);
  await page.click('.fh-main-settings');
  await page.getByRole('button',{name:'View official WSG values'}).click();
  await wait(async()=> (await speed().inputValue())==='55','current official values');
  await page.getByRole('button',{name:'Open customization'}).click();
  await wait(async()=> (await speed().inputValue())==='56','unchanged 15m customization');
  const exported15=path.join(tmp,'customization15.json');
  await app!.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},exported15);
  await page.getByRole('button',{name:'Export JSON'}).click();
  await wait(async()=>fs.existsSync(exported15),'15m JSON exported');
  const removed=fileOf(variant15);
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Reset customization'}).click();
  await wait(async()=> (await feed()).profile?.id==='WSG:'+variant15,'reset to current official');
  expect(fs.existsSync(removed+'.deleted.bak')).toBe(true);
  expect(managed(variant15)).toHaveLength(0);
  const archived=fs.readFileSync(removed+'.deleted.bak','utf8');
  await app!.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},exported15);
  await page.locator('.fh-open').click();await page.locator('.fh-accept').click();
  await wait(async()=> managed(variant15).length===1&&(await feed()).profile?.wsgReference?.customized===true,'import creates the sole customization after reset');
  expect(fileOf(variant15)).toBe(removed);
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Reset customization'}).click();
  await wait(async()=> (await feed()).profile?.id==='WSG:'+variant15,'second reset returns to WSG');
  expect(fs.readFileSync(removed+'.deleted.bak','utf8')).toBe(archived);
  expect(fs.existsSync(removed+'.deleted.1.bak')).toBe(true);
  // Explicitly recover the older named 18m copy without changing its source
  // file or switching the current 15m aircraft.
  await editor().selectOption(previousNamed.id);
  await page.getByRole('button',{name:'Recover as WSG customization'}).waitFor();
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Recover as WSG customization'}).click();
  await wait(async()=> fs.readFileSync(managed18,'utf8')!==bytes18,'older named copy explicitly recovered');
  expect(managed(variant)).toHaveLength(1);
  expect((await feed()).profile.id).toBe('WSG:'+variant15);
  expect(fs.readFileSync(oldFile,'utf8')).toBe(oldBytes);
  expect(settings().wsg_profile_overrides).toEqual(previous);
 }finally{await browser?.close();await app?.close();await new Promise<void>(r=>server.close(()=>r()));fs.rmSync(tmp,{recursive:true,force:true});}
});


import { expect, it } from 'vitest';
import { _electron as electron, chromium } from 'playwright-core';
import { chromePath } from './browser-env';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer } from 'node:http';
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
const rules={ok:true,gliders:[{GliderKey:variant}],rules:[{RuleType:'EXACT',Pattern:'gotfriends_as33_18m',GliderKey:variant}]};
const reference={ok:true,schemaVersion:1,status:'matched',glider:{gliderKey:variant,hasFlaps:true,flapCount:8,flapLabels:Object.fromEntries(labels.map((label,i)=>[8-i,label])),vneTasKph:282}};
const feed=async()=>await (await fetch('http://127.0.0.1:47321/api/state')).json();
async function wait<T>(fn:()=>Promise<T>,message:string){
 for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch{}await new Promise(r=>setTimeout(r,100));}
 throw Error('Waiting for '+message);
}
it.skipIf(!canRun)('saves a named custom AS33, retains previous adjustments and separates official refresh and pilot selection',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fh-wsg-ownership-'));
 const user=path.join(tmp,'user'),entry=path.join(tmp,'entry');
 fs.mkdirSync(user);fs.mkdirSync(entry);
 const oldAdjustment={mapping:JSON.stringify(labels.map((label,i)=>[7-i,label])),
   transitions:{[JSON.stringify([[5,'5'],[4,'N']])]:{lightStartKt:53.5}}};
 const previous={[variant]:oldAdjustment};
 fs.writeFileSync(path.join(user,'settings.json'),JSON.stringify({schema:'flaphappy.settings/1',wsg_profile_overrides:previous,ballast_by_profile:{[id]:0.27}}));
 const server=createServer((req,res)=>{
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
 fs.writeFileSync(trace,Array.from({length:20},(_,i)=>JSON.stringify(sample({t:1000+i*100,aircraftTitle:'AS 33 Me 18 m',aircraftContainer:'gotfriends_as33',wingSpanM:18,totalWeightKg:500,flapCount:8,flapIndex:2}))).join('\n'));
 const args=[entry,'--no-sandbox','--user-data='+user,'--source=replay','--loop','--trace='+trace];
 let app:import('playwright-core').ElectronApplication|undefined;
 let browser:import('playwright-core').Browser|undefined;
 const name='my-as33';
 const file=path.join(user,'profiles',name+'.json');
 const settings=()=>JSON.parse(fs.readFileSync(path.join(user,'settings.json'),'utf8'));
 try{
  app=await electron.launch({executablePath:bin,args,cwd:root});
  let page=await app.firstWindow();
  await wait(async()=> (await feed()).profile?.id===id,'official AS33');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(light[3]);
  await page.click('.fh-main-settings');
  const speed=page.locator('[data-path="transitions[2].no_ballast_kt"]');
  await speed.waitFor();expect(await speed.inputValue()).toBe('51.3');
  await speed.fill('52');
  await page.getByRole('textbox',{name:'Custom profile name'}).fill(name);
  await page.getByRole('button',{name:'Save as custom profile',exact:true}).click();
  await wait(async()=>fs.existsSync(file),'custom file saved');
  await page.locator('.fh-use-custom').waitFor();
  const contents=fs.readFileSync(file,'utf8');
  const parsed=JSON.parse(contents);
  expect(parsed.id).toBe(name);expect(parsed.source).toBe('user');expect(parsed.vne_ms).toBeNull();
  expect(parsed.wsg_reference.variant_key).toBe(variant);
  expect(parsed.wsg_reference.weight_kg).toEqual({light:485,heavy:600});
  expect(parsed.flaps.map((f:any)=>f.label)).toEqual(labels);
  expect(parsed.transitions.slice(0,2).every((t:any)=>t.exclude_from_display)).toBe(true);
  expect(parsed.transitions[2].no_ballast_ms).toBeCloseTo(52*1852/3600,2);
  expect((await feed()).profile.id).toBe(id);
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(light[3]);
  // Reopening the provider shows its untouched values.
  const editor=page.getByRole('combobox',{name:'Edit profile'});
  await editor.selectOption(id);await speed.waitFor();
  expect(await speed.inputValue()).toBe('51.3');
  // A duplicate name may not overwrite an existing local profile.
  await speed.fill('53');await page.getByRole('textbox',{name:'Custom profile name'}).fill(name);
  await page.getByRole('button',{name:'Save as custom profile',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.fh-savestate')?.textContent?.includes('already exists'));
  expect(fs.readFileSync(file,'utf8')).toBe(contents);
  // Compatible preview-era adjustments can be recovered as their own copy.
  page.once('dialog',d=>d.accept());
  await page.locator('.fh-open-wsg-legacy').click();
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('[data-path="transitions[2].no_ballast_kt"]')?.value==='53.5');
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(light[3]);
  await page.getByRole('textbox',{name:'Custom profile name'}).fill('my-previous-adjustment');
  await page.getByRole('button',{name:'Save as custom profile',exact:true}).click();
  const previousFile=path.join(user,'profiles','my-previous-adjustment.json');
  await wait(async()=>fs.existsSync(previousFile),'previous adjustments copied');
  expect(JSON.parse(fs.readFileSync(previousFile,'utf8')).transitions[2].no_ballast_ms).toBeCloseTo(53.5*1852/3600,2);
  const backup=path.join(tmp,'exported-adjustments.json');
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},backup);
  await page.getByRole('button',{name:'Export previous adjustments'}).click();
  await wait(async()=>fs.existsSync(backup),'previous records exported');
  expect(JSON.parse(fs.readFileSync(backup,'utf8'))).toMatchObject({adjustments:previous,ballast_by_profile:{[id]:0.27}});
  await editor.selectOption(name);
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('[data-path="transitions[2].no_ballast_kt"]')?.value==='52');
  expect(await page.locator('.fh-settings .fh-save').textContent()).toBe('Save');
  await page.locator('.fh-use-custom').click();
  await wait(async()=> (await feed()).profile?.id===name,'explicit assignment');
  expect((await feed()).profileSource).toBe('local');
  expect((await feed()).profile.wsg).toBeUndefined();
  expect((await feed()).profile.transitions[2].no_ballast_kt).toBeCloseTo(52,1);
  expect(settings().wsg_profile_overrides).toEqual(previous);
  expect(Object.values(settings().active_by_title)).toContain(name);
  await page.click('.fh-main-settings');
  expect(await page.locator('[aria-label="Active profile"] .fh-title').textContent()).toContain('Custom \u00b7 '+name);
  // Both views should receive the explicit assignment.
  await page.locator('.fh-external-toggle').click();
  const panel=await wait(async()=>app!.windows().find(w=>w.url().endsWith('/panel.html')),'external panel');
  await panel.waitForSelector('.fh-cell.current');
  expect(await panel.locator('.fh-cell').count()).toBe(6);
  browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
  const cockpit=await browser.newPage();
  await cockpit.goto('http://127.0.0.1:47321/panel.html');
  await cockpit.waitForSelector('.fh-cell.current');
  expect(await cockpit.locator('.fh-cell').allTextContents()).toEqual(await panel.locator('.fh-cell').allTextContents());
  await browser.close();browser=undefined;
  await app.close();app=undefined;
  // A later published revision at startup must not change custom file bytes,
  // old records or automatic per-aircraft assignment.
  catalog.revision=28;catalog.profiles[0].bands[3].lightStartKt=53;
  app=await electron.launch({executablePath:bin,args,cwd:root});page=await app.firstWindow();
  await wait(async()=> (await feed()).profile?.id===name,'restored custom assignment');
  await wait(async()=> {const c=await page.evaluate(()=>window.flapHappyBridge!.invoke('catalog:getPublishedWsg')) as any;return c?.revision===28;},'updated official catalog');
  expect(fs.readFileSync(file,'utf8')).toBe(contents);
  expect(settings().wsg_profile_overrides).toEqual(previous);
  const mode=page.getByRole('combobox',{name:'Profile mode'});
  await mode.selectOption('manual');
  await page.getByRole('combobox',{name:'Active profile'}).selectOption(id);
  await wait(async()=> (await feed()).profile?.id===id&&(await feed()).profile.transitions[2].no_ballast_kt===53,'new official values');
  await mode.selectOption('auto');
  await wait(async()=> (await feed()).profile?.id===name,'custom retains auto precedence');
  expect(fs.readFileSync(file,'utf8')).toBe(contents);
 }finally{await browser?.close();await app?.close();await new Promise<void>(r=>server.close(()=>r()));fs.rmSync(tmp,{recursive:true,force:true});}
});

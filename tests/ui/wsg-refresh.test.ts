import { expect, it } from 'vitest';
import { _electron as electron, chromium, type ElectronApplication, type Browser } from 'playwright-core';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import { chromePath } from './browser-env';
import fixture from '../fixtures/wsg-catalog-rev27.json';

const root = path.resolve(__dirname, '../..');
const bin = (() => { try { return require('electron') as string; } catch { return ''; } })();
const canRun = !!bin && fs.existsSync(path.join(root, 'dist/main.js')) && (process.platform === 'win32' || !!process.env.DISPLAY);
const panelUrl = 'http://127.0.0.1:47321';
const feed = async () => (await (await fetch(panelUrl + '/api/state')).json());
async function wait(fn: () => Promise<boolean>, name: string) {
  for (let i=0;i<120;i++) {
    try { if (await fn()) return; } catch { /* startup */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw Error('Waiting for ' + name);
}

it.skipIf(!canRun)('starts offline, publishes changed and new defaults to both panels and the editor, and never replaces local tuning', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-catalog-refresh-'));
  const user = path.join(temp, 'user');
  const entry = path.join(temp, 'entry');
  fs.mkdirSync(entry); fs.mkdirSync(path.join(user,'profiles'), {recursive:true});
  const profileFile = (id: string) => path.join(user,'profiles',id+'.json');
  const raw = (id: string) => JSON.parse(fs.readFileSync(path.join(root,'profiles',id+'.json'),'utf8'));
  const pilot = raw('as33-15-gf'); pilot.notes = 'Pilot-owned original';
  const pilotBytes = JSON.stringify(pilot);
  fs.writeFileSync(profileFile(pilot.id), pilotBytes);
  // Any previous download is inert, including an intentionally wrong profile.
  const cache = path.join(user,'wsg-catalog');
  fs.mkdirSync(cache); fs.writeFileSync(path.join(cache,'old.json'), JSON.stringify({revision:1, profiles:[]}));
  const catalog = structuredClone(fixture.catalog);
  const changed = catalog.profiles.find(p => p.variantKey==='AS33-18-GF')!;
  changed.bands[3].lightStartKt=53;
  catalog.profiles.push({...structuredClone(changed),variantKey:'TEST-GLIDER'});
  const newRef = structuredClone(fixture.references['AS33-18-GF']);
  newRef.glider.gliderKey='TEST-GLIDER';
  const refs: Record<string,unknown> = {...fixture.references,'TEST-GLIDER':newRef};
  let online = false, hold = true;
  const requests: ServerResponse[] = [];
  const server = createServer((req,res) => {
    const request = new URL(req.url ?? '/', 'http://localhost');
    if (!online) {
      if (hold) { requests.push(res); return; }
      res.writeHead(503);res.end();return;
    }
    const data = request.pathname.endsWith('catalog-v2.json') ? catalog : refs[request.searchParams.get('type') ?? ''];
    res.writeHead(data ? 200 : 404, {'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const local = 'http://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port;
  fs.writeFileSync(path.join(entry,'package.json'),JSON.stringify({name:'fh-catalog-test',version:'1.0.0',main:'index.cjs'}));
  fs.writeFileSync(path.join(entry,'index.cjs'),[
    'const original=globalThis.fetch;',
    'globalThis.fetch=(input,options)=>{const u=new URL(String(input));return original(u.origin==="https://wesimglide.org"?'+JSON.stringify(local)+'+u.pathname+u.search:input,options);};',
    'require('+JSON.stringify(path.join(root,'dist/main.js'))+');',
  ].join('\n'));
  let app: ElectronApplication | undefined, browser: Browser | undefined;
  const launch = async () => {
    app = await electron.launch({executablePath:bin,args:[entry,'--no-sandbox','--source=simulated','--user-data='+user],cwd:root});
    const page = await app.firstWindow();
    await page.waitForFunction(()=>!!(window as any).__flapHappy);
    return page;
  };
  try {
    let page = await launch();
    await wait(async()=> (await feed()).profile?.id==='as33-18-gf','bundled profile before a slow fetch');
    expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(51.3);
    const bundledBytes = fs.readFileSync(profileFile('as33-18-gf'),'utf8');
    await page.locator('.fh-dev-profile').selectOption('as33-18-gf');
    await page.getByLabel('Simulated weight (kg)').fill('485');
    await wait(async()=> (await feed()).sample?.flapCount===8 && (await feed()).sample?.totalWeightKg===485,'profile-aware Demo');
    await page.click('.fh-external-toggle');
    await wait(async()=>app!.windows().some(w=>w.url()===panelUrl+'/panel.html'),'external view');
    const external=app!.windows().find(w=>w.url()===panelUrl+'/panel.html')!;
    browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
    const cockpit=await browser.newPage();
    await cockpit.goto(panelUrl+'/panel.html');
    await external.waitForSelector('.fh-cell');
    await cockpit.waitForSelector('.fh-cell');
    const firstBand = async (panel: import('playwright-core').Page) => panel.locator('.fh-cell').first().evaluate(e=>e.getBoundingClientRect().width);
    const externalBefore = await firstBand(external), cockpitBefore = await firstBand(cockpit);
    await page.click('.fh-profile-details > summary');
    await page.waitForSelector('.fh-library-profile');
    const field=page.locator('[data-path="transitions[3].no_ballast_kt"]');
    await field.fill('61.2');
    online=true;hold=false;
    for (const r of requests.splice(0)) { r.writeHead(200,{'Content-Type':'application/json'});r.end(JSON.stringify(catalog)); }
    await wait(async()=> (await feed()).profile?.transitions[2].no_ballast_kt===53,'current WSG default');
    await page.waitForFunction(()=>!!document.querySelector('.fh-library-profile option[value="test-glider"]'));
    expect(await field.inputValue()).toBe('61.2'); // dirty editor draft survived the background refresh
    expect(await page.locator('.fh-library-profile').isDisabled()).toBe(true);
    expect(fs.readFileSync(profileFile('as33-18-gf'),'utf8')).not.toBe(bundledBytes);
    expect(fs.readFileSync(profileFile('as33-18-gf')+'.bak','utf8')).toBe(bundledBytes);
    expect(fs.readFileSync(profileFile('as33-15-gf'),'utf8')).toBe(pilotBytes);
    expect(fs.existsSync(profileFile('test-glider'))).toBe(true);
    const officialNew = fs.readFileSync(profileFile('test-glider'),'utf8');
    await wait(async()=> Math.abs(await firstBand(external)-externalBefore)>0.5 &&
      Math.abs(await firstBand(cockpit)-cockpitBefore)>0.5,'changed transition geometry in both panels');
    await page.click('.fh-settings .fh-save');
    await wait(async()=> (await feed()).profile?.source==='user','customized profile');
    const saved=fs.readFileSync(profileFile('as33-18-gf'),'utf8');
    // Restored edits refer to the same variant, even though official data changed while editing.
    expect(JSON.parse(saved).transitions[3].no_ballast_ms).toBeGreaterThan(31);
    await page.locator('.fh-library-profile').selectOption('test-glider');
    await wait(async()=> (await feed()).profile?.id==='test-glider','new profile selection');
    await app!.close(); app=undefined;
    online=false;
    page=await launch();
    await wait(async()=> (await feed()).profile?.id==='test-glider' && (await feed()).profile?.source==='preset','offline newly discovered profile available');
    expect(fs.readFileSync(profileFile('test-glider'),'utf8')).toBe(officialNew);
    // Settings may already have opened automatically for unavailable active profile.
    await page.click('.fh-profile-details > summary');
    await page.locator('.fh-library-profile').selectOption('as33-18-gf');
    await wait(async()=> (await feed()).profile?.id==='as33-18-gf' && (await feed()).profile?.source==='user','custom after restart');
    expect(fs.readFileSync(profileFile('as33-18-gf'),'utf8')).toBe(saved);
    expect(fs.readFileSync(profileFile('as33-15-gf'),'utf8')).toBe(pilotBytes);
    expect(await page.locator('.fh-library-profile option[value="test-glider"]').count()).toBe(1);
    expect(fs.readFileSync(path.join(cache,'old.json'),'utf8')).toBe(JSON.stringify({revision:1,profiles:[]}));
    await page.locator('.fh-library-profile').selectOption('l13-tc');
    await wait(async()=> (await feed()).profile?.id==='l13-tc' && (await feed()).profile?.source==='preset','matching offline bundled profile');
    await page.locator('.fh-library-profile').selectOption('as33-18-gf');
    await wait(async()=> (await feed()).profile?.id==='as33-18-gf','select customization');
    await app!.close(); app=undefined;
    online=true; page=await launch();
    await page.click('.fh-profile-details > summary');
    await page.waitForFunction(()=>!!document.querySelector('.fh-library-profile option[value="test-glider"]'));
    expect((await feed()).profile?.source).toBe('user');
    expect(fs.readFileSync(profileFile('as33-18-gf'),'utf8')).toBe(saved);

    // An official persisted file must not swallow a distinct accepted import.
    const importProfile = async (native: object) => {
      await page.evaluate(text => (window as any).__flapHappy.app.importText(text, 'pilot.json'), JSON.stringify(native));
      await page.locator('.fh-accept').click();
      await page.locator('.fh-importbox').waitFor({state:'hidden'});
    };
    const custom = {...raw('as33-18-gf'), id:'test-glider', notes:'Pilot-imported tuning'};
    custom.transitions[2].no_ballast_ms=27.01;
    expect(fs.existsSync(profileFile(custom.id))).toBe(true);
    await importProfile(custom);
    expect(fs.existsSync(profileFile(custom.id))).toBe(true);
    await wait(async()=> (await feed()).profile?.id===custom.id && (await feed()).profile?.notes===custom.notes &&
      (await feed()).profile?.source==='user','imported official profile becomes local');
    expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(52.5);
    const importedBytes=fs.readFileSync(profileFile(custom.id),'utf8');

    // A duplicate import for a real stored profile still opens the saved copy.
    await importProfile({...custom,notes:'Do not replace the saved customization'});
    expect(fs.readFileSync(profileFile(custom.id),'utf8')).toBe(importedBytes);
    expect((await feed()).profile?.notes).toBe(custom.notes);
    await importProfile({...pilot,notes:'Do not overwrite the older local profile'});
    expect(fs.readFileSync(profileFile(pilot.id),'utf8')).toBe(pilotBytes);
    expect((await feed()).profile?.notes).toBe(pilot.notes);
    await page.locator('.fh-library-profile').selectOption(custom.id);
    await wait(async()=> (await feed()).profile?.id===custom.id,'reselect imported customization');
    await app!.close(); app=undefined;

    // A different official value and an additional official profile prove
    // that the new startup fetch completed, not just that the local file loaded.
    catalog.profiles.find(p=>p.variantKey==='TEST-GLIDER')!.bands[3].lightStartKt=55;
    catalog.profiles.push({...structuredClone(changed),variantKey:'TEST-GLIDER2'});
    const secondRef=structuredClone(newRef); secondRef.glider.gliderKey='TEST-GLIDER2';
    refs['TEST-GLIDER2']=secondRef;
    const preexisting = JSON.stringify({...raw('as33-18-gf'),id:'test-glider2',notes:'Local custom before WSG discovery'});
    fs.writeFileSync(profileFile('test-glider2'),preexisting,{flag:'wx'});
    page=await launch(); await page.click('.fh-profile-details > summary');
    await page.waitForFunction(()=>!!document.querySelector('.fh-library-profile option[value="test-glider2"]'));
    await wait(async()=>fs.existsSync(path.join(user,'wsg-official','test-glider2.json.wsg-origin')),'managed reference for pre-existing custom');
    expect(fs.readFileSync(profileFile('test-glider2'),'utf8')).toBe(preexisting);
    expect(fs.existsSync(path.join(user,'wsg-official','test-glider2.json'))).toBe(true);
    expect((await feed()).profile?.id).toBe(custom.id);
    expect((await feed()).profile?.notes).toBe(custom.notes);
    expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(52.5);
    expect(fs.readFileSync(profileFile(custom.id),'utf8')).toBe(importedBytes);
    await app!.close(); app=undefined;
    online=false; page=await launch();
    await wait(async()=> (await feed()).profile?.id===custom.id && (await feed()).profile?.notes===custom.notes,
      'imported customization survives offline startup');
    expect((await feed()).profile.transitions[2].no_ballast_kt).toBe(52.5);
    expect(fs.readFileSync(profileFile(custom.id),'utf8')).toBe(importedBytes);
    await page.click('.fh-profile-details > summary');
    const restore = page.getByRole('button', {name:'Restore official default'});
    await restore.waitFor();
    expect(await page.locator('.fh-library-profile option[value="test-glider"]').count()).toBe(1);
    page.once('dialog', dialog=>dialog.dismiss());
    await restore.click();
    expect(fs.readFileSync(profileFile(custom.id),'utf8')).toBe(importedBytes);
    page.once('dialog', dialog=>dialog.accept());
    await restore.click();
    await wait(async()=> (await feed()).profile?.id===custom.id && (await feed()).profile?.source==='preset'
      && (await feed()).profile.transitions[2].no_ballast_kt===55, 'offline restored latest official reference');
    expect(fs.readFileSync(profileFile(custom.id)+'.custom.bak','utf8')).toBe(importedBytes);
    expect(await page.locator('.fh-library-profile option[value="test-glider"]').count()).toBe(1);
    await restore.waitFor({state:'hidden'});
  } finally {
    for (const r of requests.splice(0)) {r.writeHead(503);r.end();}
    await browser?.close(); await app?.close();
    await new Promise<void>(r=>server.close(()=>r()));
    fs.rmSync(temp,{recursive:true,force:true});
  }
}, 60000);

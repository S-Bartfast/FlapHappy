import { afterAll, beforeAll, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { startEnv, type Env } from './browser-env';
import type { CockpitState } from '../../core/cockpit';
import { parseProfileJson } from '../../core/profile';
import { sample } from '../unit/helpers';

// To regenerate: npm run build; set FH_CAPTURE_GUIDE=1; then run this file with vitest.ui.config.ts.
// On Windows, keep the real Flap Happy app closed for the isolated Electron capture.
const enabled = process.env.FH_CAPTURE_GUIDE === '1';
const output = path.resolve(__dirname, '../../docs/user-guide');
let env: Env;
beforeAll(async () => { if(enabled) env = await startEnv(); });
afterAll(async () => { if(env) { try { expect(env.errors).toEqual([]); } finally { await env.close(); } } });

it.skipIf(!enabled)('captures the actual shared ribbon for the illustrated user guide', async () => {
  fs.mkdirSync(output, {recursive:true});
  const profile = parseProfileJson(fs.readFileSync(path.resolve(__dirname,'../../profiles/as33-18-gf.json'),'utf8')).profile!;
  expect(profile).not.toBeNull();
  const baseSample = sample({iasKt: 80, tasKt: 89, airDensityKgM3: 1.0, aglFt: 650, windKt: 18,
    totalWeightKg: 550, flapIndex: 4, flapCount: 8, aircraftTitle: 'AS 33 Me 18m (guide demo)'});
  const base: CockpitState = {ready:true, profile, sample:baseSample, receivedAt:Date.now(),ballast:0.5,
    units:'kt',windUnit:'kt',height:'ft',weightUnit:'kg',agl:{bottom_m:0,top_m:365.76,low_m:121.92,high_m:243.84},
    zoom:1,showBallast:true,showAgl:true,showWind:true,showTransitions:true,
    highlightRecommended:true,groupHiddenFlapLabels:false,barShading:true,vneRibbonScale:'dynamic'};
  const capture=async(name:string, changes:Partial<CockpitState>, flight:Partial<typeof baseSample>={})=>{
    const page=await env.browser.newPage({viewport:{width:1040,height:500},deviceScaleFactor:1});
    try {
      await page.route('**/api/state',route=>{
        const now=Date.now();
        return route.fulfill({json:{...base,...changes,receivedAt:now,sample:{...baseSample,...flight,t:now}}});
      });
      await page.goto(env.url+'panel.html');
      const panel=page.locator('.fh-fit');
      await panel.waitFor({state:'visible'});
      if(changes.simpleFlap) await page.locator('.fh-simple-actual').waitFor({state:'visible'});
      else await page.locator('.fh-readout').waitFor({state:'visible'});
      await page.waitForTimeout(650);
      const details=await panel.innerText();
      console.log(name+': '+details.replace(/\s+/g,' ').trim());
      console.log(await page.locator('.fh-cell.current, .fh-cell.recommended, .fh-simple-pill:visible').allTextContents());
      await panel.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
    } finally { await page.close(); }
  };
  await capture('01-ribbon', {});
  await capture('02-grouped', {groupHiddenFlapLabels:true}, {iasKt:48,tasKt:53,flapIndex:7});
  await capture('03-minimal', {showTransitions:false,showBallast:false,showAgl:false,highlightRecommended:false});
  await capture('04-simple-faster', {simpleFlap:true});
  await capture('05-simple-slower', {simpleFlap:true}, {iasKt:60,tasKt:66,flapIndex:1});
  await capture('06-dynamic-vne', {}, {iasKt:139,tasKt:170,airDensityKgM3:.82,aglFt:1200});
  await capture('07-fixed-vne', {vneRibbonScale:'fixed'}, {iasKt:139,tasKt:170,airDensityKgM3:.82,aglFt:1200});
  const manual={...profile,weight_kg:{light:null,heavy:null},id:'guide-manual'};
  await capture('08-manual-ballast', {profile:manual,ballast:.35}, {totalWeightKg:null});
  await capture('15-overweight', {}, {totalWeightKg:625});
  await capture('09-paused', {}, {pauseSnapshot:true,inFlight:false});
});

it.skipIf(!enabled || process.platform !== 'win32')('captures the main-window settings and profile editor', async () => {
  const { _electron } = await import('playwright-core');
  const os = await import('node:os');
  const root = path.resolve(__dirname,'../..');
  const data = fs.mkdtempSync(path.join(os.tmpdir(),'fh-guide-'));
  const app = await _electron.launch({executablePath:require('electron') as string,
    args:[root,'--no-sandbox','--source=simulated','--no-wsg-fetch','--user-data='+data],cwd:root});
  try {
    const page=await app.firstWindow();
    await page.waitForFunction(()=>!!(window as any).__flapHappy?.app.lastSample);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1000,900));
    if(process.env.FH_CAPTURE_SETTINGS_ONLY !== '1') await page.locator('.fh-main-controls').screenshot({path:path.join(output,'10-main-window.png')});
    const settings=page.locator('.fh-options-details');
    if(await settings.getAttribute('open')===null) await settings.locator('summary').click();
    await page.getByLabel('Flap transitions',{exact:true}).locator('..').click();
    await page.getByLabel('Highlight suggested flap',{exact:true}).locator('..').click();
    await settings.screenshot({path:path.join(output,'11-settings.png')});
    if(process.env.FH_CAPTURE_SETTINGS_ONLY === '1') return;
    const profile=page.locator('.fh-profile-details');
    if(await profile.getAttribute('open')===null) await profile.locator('summary').click();
    await page.locator('.fh-weight-mode').waitFor();
    // Capture the visible speed table and weight selection, not the entire scrolling page.
    const geometry=await page.locator('.fh-weight-mode').evaluate(el=>({cls:el.closest('.fh-details')?.className}));
    console.log('Profile editor: '+JSON.stringify(geometry));
    await profile.screenshot({path:path.join(output,'12-profile-editor.png')});
    await profile.locator('summary').click();
    const advanced=page.locator('.fh-advanced details');
    await advanced.locator('summary').click();
    await advanced.screenshot({path:path.join(output,'13-advanced.png')});
    await advanced.locator('summary').click();
    const windowOptions=page.locator('.fh-appbox details');
    await windowOptions.locator('summary').click();
    // Capture display preferences only; never publish the detected local Community path.
    await windowOptions.locator('summary').scrollIntoViewIfNeeded();
    const sectionBox=await windowOptions.boundingBox();
    const installBox=await windowOptions.locator('.fh-panel-install').boundingBox();
    expect(sectionBox).not.toBeNull();
    expect(installBox).not.toBeNull();
    const clip={x:sectionBox!.x,y:sectionBox!.y,width:sectionBox!.width,height:installBox!.y-sectionBox!.y};
    expect(clip.y).toBeGreaterThanOrEqual(0);
    expect(clip.height).toBeGreaterThan(100);
    await page.screenshot({path:path.join(output,'14-window-app.png'),clip});
  } finally { await app.close(); fs.rmSync(data,{recursive:true,force:true}); }
});

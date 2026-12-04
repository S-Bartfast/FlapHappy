import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { startEnv, type Env } from './browser-env';
import { makeProfile, sample } from '../unit/helpers';
import { defaultSettings } from '../../core/settings';

let env: Env;
beforeAll(async () => { env = await startEnv(); });
afterAll(async () => { expect(env.errors).toEqual([]); await env.close(); });

async function fullLabelFits(page: Page, selector: string, text: string) {
  const el = page.locator(selector);
  expect(await el.textContent()).toBe(text);
  expect(await el.evaluate(node => {
    const child = node.querySelector('.fh-cell-text');
    if (!child) return node.scrollWidth <= node.clientWidth + 1;
    const bounds = node.getBoundingClientRect(), letters = child.getBoundingClientRect();
    return letters.left >= bounds.left - 1 && letters.right <= bounds.right + 1;
  })).toBe(true);
}

it('keeps the real Partial label readable in the editor, ribbon and Simple mode on both panels', async () => {
  const p = makeProfile(3);
  ['Full', 'Partial', 'Up'].forEach((s, i) => { p.flaps[i].label = s; });
  p.transitions[0].exclude_from_display = true;
  const desktop = await env.newPage('?seed=demo', { width: 820, height: 900 });
  await desktop.evaluate(p => {
    const w = (window as any).__flapHappy;
    w.app.setActiveProfile(p, true);
    w.app.setGroupHiddenFlapLabels(false);
    Object.assign(w.sim.controls, { totalWeightKg:400, flapCount:3, flapIndex:1, iasKt:60, connected:true });
    w.sim.tick(0);
  }, p);
  await desktop.click('.fh-cog');
  const field = desktop.locator('[data-path="flaps[1].label"]');
  expect(await field.inputValue()).toBe('Partial');
  expect(await field.getAttribute('maxlength')).toBe('8');
  expect(await desktop.locator('.fh-validhead').textContent()).toContain('Valid');
  await desktop.click('.fh-back');
  let grouped = false, simple = false;
  const cockpit = await env.browser.newPage({ viewport: { width: 260, height: 500 } });
  await cockpit.route('**/api/state', r => r.fulfill({
    status: 200, contentType:'application/json', body: JSON.stringify({
      ready:true, profile:p, sample:sample({ totalWeightKg:400, flapCount:3, flapIndex:1, iasKt:60 }),
      receivedAt:Date.now(), ballast:0, units:'kt', height:'ft', agl:defaultSettings().agl, zoom:1,
      groupHiddenFlapLabels:grouped, simpleFlap:simple
    })
  }));
  await cockpit.goto(env.url+'panel.html');
  for (const width of [820,260]) {
    for (const [page, prefix] of [[desktop,'.fh-display '],[cockpit,'']] as const) {
      await page.setViewportSize({ width, height:900 });
      await page.waitForSelector(prefix+'.fh-cell.current');
      await fullLabelFits(page,prefix+'.fh-cell.current','Partial');
    }
  }
  grouped = true;
  await desktop.evaluate(() => (window as any).__flapHappy.app.setGroupHiddenFlapLabels(true));
  for (const [page,prefix] of [[desktop,'.fh-display '],[cockpit,'']] as const) {
    await page.waitForFunction(s=>document.querySelector(s)?.textContent==='Full-Partial',prefix+'.fh-cell.current');
    await fullLabelFits(page,prefix+'.fh-cell.current','Full-Partial');
  }
  simple = true;
  await desktop.evaluate(() => (window as any).__flapHappy.app.setSimpleFlap(true));
  for (const [page,prefix] of [[desktop,'.fh-display '],[cockpit,'']] as const) {
    await page.waitForSelector(prefix+'.fh-simple-actual');
    await fullLabelFits(page,prefix+'.fh-simple-actual','Partial');
  }
  // Reopen both ribbons with a genuine narrow Partial bucket and ensure that
  // fit is recalculated when the geometry changes without changing the text.
  p.transitions[0].exclude_from_display = false;
  p.transitions[1] = { no_ballast_kt:56, max_ballast_kt:70 };
  simple = false;
  await desktop.evaluate(p => {
    const w = (window as any).__flapHappy;
    w.app.setActiveProfile(p, true);
    w.app.setSimpleFlap(false);
    w.sim.tick(0);
  }, p);
  for (const [page,prefix] of [[desktop,'.fh-display '],[cockpit,'']] as const) {
    await page.waitForSelector(prefix+'.fh-cell.current');
    await page.waitForFunction(s=>document.querySelector(s)?.textContent==='Partial',prefix+'.fh-cell.current');
    await fullLabelFits(page,prefix+'.fh-cell.current','Partial');
    expect(await page.locator(prefix+'.fh-cell.current .fh-cell-text').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeLessThan(20);
  }
  await desktop.close();
  await cockpit.close();
});

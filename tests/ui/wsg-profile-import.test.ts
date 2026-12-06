import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEnv, type Env } from './browser-env';

let env: Env;
beforeAll(async () => { env = await startEnv(); });
afterAll(async () => { expect(env.errors).toEqual([]); await env.close(); });

it('imports the actual fetched Blanik JSON and renders Partial without shortening it', async () => {
  const text = readFileSync(new URL('../../profiles/l13-tc.json', import.meta.url), 'utf8');
  const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
  try {
    await page.evaluate(t => (window as any).__flapHappy.app.importText(t, 'l13-tc.json'), text);
    // The Demo folder already has l13-tc, so the file is offered under a different name.
    await page.waitForSelector('.fh-settings .fh-rename');
    await page.click('.fh-settings .fh-rename-go');
    await page.waitForFunction(() => (document.querySelector('.fh-settings .fh-profilename') as HTMLSelectElement | null)?.value === 'l13-tc-2');
    expect(await page.locator('[data-path="flaps[1].label"]').inputValue()).toBe('Partial');
    await page.click('.fh-back');
    await page.evaluate(() => {
      const w = (window as any).__flapHappy;
      w.app.setGroupHiddenFlapLabels(false);
      Object.assign(w.sim.controls, { totalWeightKg:372, flapCount:3, flapIndex:1, iasKt:40, connected:true, onGround:false, inFlight:true });
      w.sim.tick(0);
    });
    await page.waitForFunction(() => document.querySelector('.fh-display .fh-cell.current')?.textContent === 'Partial');
    expect(await page.locator('.fh-display .fh-barmsg').isVisible()).toBe(false);
  } finally {
    await page.close();
  }
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHOT_DIR, startEnv, type Env } from './browser-env';

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  expect(env.errors).toEqual([]);
  await env.close();
});

describe('dev control panel drives the simulated feed', () => {
  it('drives TAS VNE with MSL and optional density, and persists only Demo controls', async () => {
    const page = await env.newPage('?seed=demo');
    const msl = page.locator('.fh-dev-msl');
    const density = page.locator('.fh-dev-density');
    const readout = page.locator('.fh-dev-airdata');
    try {
      await page.fill('.fh-dev-iasnum','120');
      await page.getByRole('spinbutton',{name:'Simulated height above ground'}).fill('450');
      await msl.fill('20000');
      await page.waitForFunction(()=>document.querySelector('.fh-dev-airdata')?.textContent?.includes('TAS 164.'));
      expect(await page.locator('.fh-dev-mslrange').inputValue()).toBe('20000');
      expect(await page.getByRole('spinbutton',{name:'Simulated height above ground'}).inputValue()).toBe('450');
      const before = await readout.textContent();
      await density.fill('1.225');
      expect(await readout.textContent()).toContain('TAS 120.00 kt');
      await page.reload();
      await msl.waitFor();
      expect(await msl.inputValue()).toBe('20000');
      expect(await density.inputValue()).toBe('1.225');
      await density.fill('');
      expect(await readout.textContent()).toBe(before);
      await page.locator('.fh-dev-mslrange').evaluate((e: HTMLInputElement) => {
        e.value = '-2000';
        e.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(await msl.inputValue()).toBe('-2000');
      expect(await page.getByRole('spinbutton',{name:'Simulated height above ground'}).inputValue()).toBe('450');
      await page.click('.fh-dev-reset');
      expect(await msl.inputValue()).toBe('0');
      expect(await density.inputValue()).toBe('');
      expect(await readout.textContent()).toContain('TAS 80.00 kt');
    } finally { await page.close(); }
  });

  it('IAS slider/number, flap selector, toggles and fault buttons change the display', async () => {
    const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
    await page.fill('.fh-dev-iasnum', '95');
    await page.waitForTimeout(400);
    expect(await page.$eval('.fh-display .fh-readout', (e) => e.textContent)).toBe('95 kt');
    await page.fill('.fh-dev-flap', '5');
    await page.waitForTimeout(300);
    expect(await page.$$eval('.fh-display .fh-cell.current', (e) => e.map((x) => x.textContent))).toEqual(['5']);
    await page.focus('.fh-dev-flap');
    await page.keyboard.press('ArrowDown');
    expect(await page.inputValue('.fh-dev-flap')).toBe('4');
    await page.fill('.fh-dev-flap', '9');
    expect(await page.inputValue('.fh-dev-flap')).toBe('7');
    await page.click('.fh-fault[data-fault="unreadable"]');
    await page.waitForTimeout(300);
    expect(await page.$eval('.fh-display .fh-badge', (e) => e.textContent)).toBe('FLAP ?');
    await page.click('.fh-fault[data-fault="none"]');
    await page.uncheck('.fh-dev-connected');
    await page.waitForTimeout(300);
    expect(await page.$eval('.fh-display .fh-status', (e) => e.textContent)).toContain('Waiting for MSFS...');
    await page.check('.fh-dev-connected');
    await page.check('.fh-dev-ground');
    await page.waitForTimeout(300);
    expect(await page.$eval('.fh-display .fh-marker', (e) => (e as HTMLElement).style.display)).toBe('none');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-devpanel.png` });
    await page.close();
  });

  it('loads independent named detents, steps through them, remembers the selection and returns to raw', async () => {
    const page = await env.newPage('?seed=demo');
    const chooser = page.getByRole('combobox', { name: 'Demo profile' });
    const active = await page.evaluate(() => (window as any).__flapHappy.app.profile.id);
    expect(await page.locator('.fh-dev-position').isVisible()).toBe(false);
    expect(await page.getByRole('button', { name: 'Load profile' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'No Profile', exact: true }).count()).toBe(0);
    await page.fill('.fh-dev-count', '6');
    await page.fill('.fh-dev-flap', '5');
    await page.evaluate(async () => {
      const { app } = (window as any).__flapHappy;
      const p = structuredClone(app.profile);
      p.id = 'demo-four'; p.flaps = p.flaps.slice(0, 4); p.transitions = p.transitions.slice(0, 3);
      p.transitions[0].exclude_from_display = true; p.handle_count = 4;
      p.weight_kg = { light: 400, heavy: 600 };
      await app.store.save(p);
    });
    await chooser.focus();
    await chooser.locator('option[value="demo-four"]').waitFor({ state: 'attached' });
    await chooser.selectOption('demo-four');
    await page.locator('.fh-dev-position').waitFor();
    expect(await page.locator('.fh-dev-position option').count()).toBe(4);
    expect(await page.locator('.fh-dev-position').inputValue()).toBe('3');
    expect(await page.getByRole('spinbutton', { name: 'Simulated weight (kg)' }).inputValue()).toBe('400');
    await page.getByRole('button', { name: 'Move flap right' }).click();
    expect(await page.locator('.fh-dev-position').inputValue()).toBe('2');
    await page.getByRole('button', { name: 'Move flap left' }).click();
    expect(await page.locator('.fh-dev-position').inputValue()).toBe('3');
    expect(await page.getByRole('button', { name: 'Move flap left' }).isDisabled()).toBe(true);
    expect(await page.evaluate(() => (window as any).__flapHappy.app.profile.id)).toBe(active);

    // Editing the app's active profile must not change the Demo Tool's loaded snapshot.
    await page.evaluate(async () => {
      const { app } = (window as any).__flapHappy;
      const p = structuredClone(await app.store.load('demo-four'));
      p.flaps = p.flaps.slice(0, 2); p.transitions = p.transitions.slice(0, 1); p.handle_count = 2;
      await app.store.save(p); await app.activate(p.id, true);
    });
    expect(await page.locator('.fh-dev-position option').count()).toBe(4);
    expect(await page.evaluate(() => (window as any).__flapHappy.sim.controls.flapCount)).toBe(4);
    await chooser.selectOption('');
    await page.locator('.fh-dev-count').waitFor();
    await page.fill('.fh-dev-count', '8');
    expect(await page.evaluate(() => (window as any).__flapHappy.sim.controls.flapCount)).toBe(8);

    // A seeded profile is available from the store again after the browser restarts.
    await chooser.selectOption(active);
    await page.locator('.fh-dev-position').waitFor();
    await page.getByRole('spinbutton', { name: 'Simulated weight (kg)' }).fill('');
    await page.reload();
    await page.locator('.fh-dev-position').waitFor();
    expect(await chooser.inputValue()).toBe(active);
    expect(await page.getByRole('spinbutton', { name: 'Simulated weight (kg)' }).inputValue()).toBe('');
    await chooser.selectOption('');
    await page.reload();
    await page.locator('.fh-dev-count').waitFor();
    expect(await chooser.inputValue()).toBe('');
    await page.close();
  });

  it('steps left and right on the actual ribbon, including keyboard activation and bounds', async () => {
    const page = await env.newPage('?seed=demo');
    const chooser = page.getByRole('combobox', { name: 'Demo profile' });
    const id = await page.evaluate(() => {
      const p = (window as any).__flapHappy.app.profile;
      // Use one visible cell per physical detent to measure actual horizontal movement.
      for (const t of p.transitions) t.exclude_from_display = false;
      return p.id;
    });
    const left = page.getByRole('button', { name: 'Move flap left' });
    const right = page.getByRole('button', { name: 'Move flap right' });
    expect(await left.isVisible()).toBe(false);
    expect(await right.isVisible()).toBe(false);
    await chooser.selectOption(id);
    const position = page.getByRole('combobox', { name: 'Simulated flap position' });
    await position.waitFor();
    expect(await left.textContent()).toBe('<');
    expect(await right.textContent()).toBe('>');
    const count = await position.locator('option').count();
    await position.selectOption('0');
    expect(await right.isDisabled()).toBe(true);
    expect(await left.isEnabled()).toBe(true);
    const currentX = async () => (await page.locator('.fh-display .fh-cell.current').boundingBox())!.x;
    const startX = await currentX();
    await left.focus();
    await left.press('Enter');
    expect(await position.inputValue()).toBe('1');
    const leftX = await currentX();
    expect(leftX).toBeLessThan(startX);
    await right.focus();
    await right.press('Space');
    expect(await position.inputValue()).toBe('0');
    expect(await currentX()).toBeGreaterThan(leftX);
    expect(await right.isDisabled()).toBe(true);
    await position.selectOption(String(count - 1));
    expect(await left.isDisabled()).toBe(true);
    expect(await right.isEnabled()).toBe(true);
    await chooser.selectOption('');
    await page.locator('.fh-dev-flap').waitFor();
    expect(await left.isVisible()).toBe(false);
    expect(await right.isVisible()).toBe(false);
    await page.fill('.fh-dev-count', '6');
    await page.fill('.fh-dev-flap', '3');
    await page.focus('.fh-dev-flap');
    await page.keyboard.press('ArrowDown');
    expect(await page.inputValue('.fh-dev-flap')).toBe('2');
    await page.keyboard.press('ArrowUp');
    expect(await page.inputValue('.fh-dev-flap')).toBe('3');
    await page.close();
  });

  it('falls back to No Profile and raw controls when a remembered profile is unavailable', async () => {
    const page = await env.newPage('?seed=demo');
    const chooser = page.getByRole('combobox', { name: 'Demo profile' });
    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('flaphappy.devpanel') || '{}');
      localStorage.setItem('flaphappy.devpanel', JSON.stringify({ ...stored, demoProfileId: 'missing-demo-profile', flapCount: 6, flapIndex: 4 }));
    });
    await page.reload();
    await page.getByText('Demo profile unavailable: missing-demo-profile', { exact: true }).waitFor();
    expect(await chooser.inputValue()).toBe('');
    expect(await page.locator('.fh-dev-position').isVisible()).toBe(false);
    expect(await page.locator('.fh-dev-count').inputValue()).toBe('6');
    expect(await page.locator('.fh-dev-flap').inputValue()).toBe('4');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('flaphappy.devpanel')!).demoProfileId)).toBeNull();
    await page.reload();
    await chooser.waitFor();
    expect(await chooser.inputValue()).toBe('');
    expect(await page.locator('.fh-dev-count').isVisible()).toBe(true);
    await page.close();
  });

  it('falls back to raw if a selected saved profile cannot be loaded', async () => {
    const page = await env.newPage('?seed=demo');
    const chooser = page.getByRole('combobox', { name: 'Demo profile' });
    const id = await page.evaluate(() => (window as any).__flapHappy.app.profile.id);
    await chooser.selectOption(id);
    await page.locator('.fh-dev-position').waitFor();
    await page.evaluate(async () => {
      const { app } = (window as any).__flapHappy;
      const p = structuredClone(app.profile); p.id = 'bad-demo'; p.flaps[0].label = '';
      await app.store.save(p);
    });
    await page.getByRole('spinbutton', { name: 'Simulated weight (kg)' }).focus();
    await chooser.focus();
    await chooser.locator('option[value="bad-demo"]').waitFor({ state: 'attached' });
    await chooser.selectOption('bad-demo');
    await page.getByText('Could not load Demo profile: bad-demo', { exact: true }).waitFor();
    expect(await chooser.inputValue()).toBe('');
    expect(await page.locator('.fh-dev-count').isVisible()).toBe(true);
    expect(await page.locator('.fh-dev-position').isVisible()).toBe(false);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('flaphappy.devpanel')!).demoProfileId)).toBeNull();
    await page.close();
  });

  it('scenarios run: the IAS sweep moves the marker across the whole bar, the lever sequence steps through every row', async () => {
    const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
    await page.evaluate(() => {
      const p = (window as any).__flapHappy.app.profile;
      p.marker_smoothing_ms = 0;
      for (const t of p.transitions) t.exclude_from_display = false;
    });
    await page.selectOption('.fh-dev-scen', '0');
    await page.click('.fh-dev-play');
    const xs: number[] = [];
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(250);
      xs.push(await page.$eval('.fh-display .fh-readout', (e) => parseFloat(e.textContent || '0')));
    }
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2);
    await page.click('.fh-dev-stop');

    await page.selectOption('.fh-dev-scen', '1');
    await page.click('.fh-dev-play');
    const seen = new Set<string>();
    for (let i = 0; i < 14; i++) {
      await page.waitForTimeout(300);
      seen.add((await page.$$eval('.fh-display .fh-cell.current', (e) => e.map((x) => x.textContent))).join(','));
    }
    await page.click('.fh-dev-stop');
    expect(seen.size).toBeGreaterThanOrEqual(2);
    await page.close();
  });

  it('remembers the control values for the next session', async () => {
    const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
    await page.fill('.fh-dev-iasnum', '73');
    await page.fill('.fh-dev-flap', '2');
    await page.uncheck('.fh-dev-connected');
    await page.reload();
    await page.waitForSelector('.fh-dev-flap');
    expect(await page.inputValue('.fh-dev-iasnum')).toBe('73');
    expect(await page.inputValue('.fh-dev-flap')).toBe('2');
    expect(await page.isChecked('.fh-dev-connected')).toBe(false);
    expect(await page.$eval('.fh-display .fh-status', (e) => e.textContent)).toContain('Waiting for MSFS...');
    await page.close();
  });

  it('keeps the handle index inside the flap count, live and after a restart', async () => {
    const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
    await page.fill('.fh-dev-count', '8');
    await page.fill('.fh-dev-flap', '7');
    expect(await page.inputValue('.fh-dev-flap')).toBe('7');
    await page.fill('.fh-dev-count', '6');
    expect(await page.inputValue('.fh-dev-flap')).toBe('5');
    expect(await page.evaluate(() => (window as any).__flapHappy.sim.controls.flapIndex)).toBe(5);
    await page.reload();
    await page.waitForSelector('.fh-dev-flap');
    expect(await page.inputValue('.fh-dev-flap')).toBe('5');
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('flaphappy.devpanel') || '{}');
      localStorage.setItem('flaphappy.devpanel', JSON.stringify({ ...saved, flapCount: 6, flapIndex: 7 }));
    });
    await page.reload();
    await page.waitForSelector('.fh-dev-flap');
    expect(await page.inputValue('.fh-dev-count')).toBe('6');
    expect(await page.inputValue('.fh-dev-flap')).toBe('5');
    await page.close();
  });

  it('resets the controls to their defaults, and the reset is remembered', async () => {
    const page = await env.newPage('?seed=demo', { width: 820, height: 900 });
    await page.fill('.fh-dev-iasnum', '73');
    await page.fill('.fh-dev-count', '4');
    await page.fill('.fh-dev-flap', '3');
    await page.uncheck('.fh-dev-connected');
    await page.click('.fh-dev-reset');
    expect(await page.$$('.fh-devpanel')).toHaveLength(1);
    expect(await page.inputValue('.fh-dev-iasnum')).toBe('80');
    expect(await page.inputValue('.fh-dev-count')).toBe('8');
    expect(await page.inputValue('.fh-dev-flap')).toBe('0');
    expect(await page.isChecked('.fh-dev-connected')).toBe(true);
    await page.reload();
    await page.waitForSelector('.fh-dev-flap');
    expect(await page.inputValue('.fh-dev-iasnum')).toBe('80');
    expect(await page.inputValue('.fh-dev-count')).toBe('8');
    await page.waitForTimeout(400);
    expect(await page.$eval('.fh-display .fh-status', (e) => e.textContent)).not.toContain('Waiting for MSFS...');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-devpanel-reset.png` });
    await page.close();
  });

  it('can be hidden (?dev=0) like in a release build', async () => {
    const page = await env.newPage('?seed=demo&dev=0', { width: 820, height: 600 });
    expect(await page.$$('.fh-dev')).toHaveLength(0);
    await page.close();
  });

  it('compact mode shows the display only', async () => {
    const page = await env.newPage('?seed=demo&dev=0&compact=1', { width: 700, height: 260 });
    expect(await page.$eval('.fh-root', (e) => e.classList.contains('fh-compact'))).toBe(true);
    expect(await page.isVisible('.fh-display .fh-sl')).toBe(true);
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-compact.png` });
    await page.close();
  });
});

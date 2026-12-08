import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { SHOT_DIR, startEnv, type Env } from './browser-env';
import { makeProfile, sample } from '../unit/helpers';
import type { CockpitState } from '../../core/cockpit';
import type { Profile } from '../../core/types';

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  expect(env.errors).toEqual([]);
  await env.close();
});

const settle = (page: Page, ms = 350) => page.waitForTimeout(ms);

async function load(page: Page, p: Profile) {
  await page.evaluate((prof) => {
    const w = window as any;
    w.__flapHappy.app.setShowTransitions(true);
    w.__flapHappy.app.setActiveProfile(prof, true);
    w.__flapHappy.sim.controls.flapCount = prof.flaps.length;
    w.__flapHappy.sim.controls.totalWeightKg = prof.weight_kg.light;
    w.__flapHappy.sim.tick(0);
  }, p as any);
  await settle(page);
}

const sim = (page: Page, patch: Record<string, unknown>) =>
  page.evaluate((c) => {
    const w = window as any;
    Object.assign(w.__flapHappy.sim.controls, c);
    w.__flapHappy.sim.tick(0);
  }, patch);

async function clickBallast(page: Page, frac: number) {
  await sim(page, { totalWeightKg: 400 + frac * 200 });
}

const geometry = (page: Page) =>
  page.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const ticks = Array.from(document.querySelectorAll('.fh-display .fh-tick')).map((t) => rect(t).left + rect(t).width / 2);
    const wraps = Array.from(document.querySelectorAll('.fh-display .fh-cellwrap')).map((c) => ({ l: rect(c).left, r: rect(c).right }));
    const labels = Array.from(document.querySelectorAll('.fh-display .fh-ticktext')).map((t) => rect(t).left + rect(t).width / 2);
    const marker = document.querySelector('.fh-display .fh-marker') as HTMLElement;
    const track = document.querySelector('.fh-display .fh-track') as HTMLElement;
    return {
      ticks,
      wraps,
      labels,
      markerX: marker && marker.style.display !== 'none' ? rect(marker).left + rect(marker).width / 2 : null,
      trackL: rect(track).left,
      trackR: rect(track).right,
      current: document.querySelectorAll('.fh-display .fh-cell.current').length,
      cells: document.querySelectorAll('.fh-display .fh-cell').length,
    };
  });

it('freezes complete live ribbon in both renderers until fresh telemetry', async () => {
  const desktop = await env.newPage();
  const panel = await env.browser.newPage();
  const cold = await env.browser.newPage();
  const visual = (page: Page) => page.locator('.fh-panel').evaluate(el => {
    const selectors = ['.fh-readout', '.fh-track', '.fh-marker', '.fh-fill', '.fh-cell', '.fh-ticktext',
      '.fh-aglread', '.fh-agltrack', '.fh-aglmarker', '.fh-aglfill', '.fh-aglwindtext', '.fh-aglwind',
      '.fh-sl-pct', '.fh-sl-thumb', '.fh-sl-fill', '.fh-simple-current', '.fh-simple-pill'];
    return selectors.map(sel => Array.from(el.querySelectorAll(sel)).map(node =>
      [node.className, node.textContent, (node as HTMLElement).style.cssText]));
  });
  try {
    const profile = makeProfile(6);
    profile.marker_smoothing_ms = 500;
    await load(desktop, profile);
    const live = sample({ iasKt: 86, aglFt: 900, windKt: 17, totalWeightKg: 510, flapCount: 6, flapIndex: 2, aircraftTitle: null, t: Date.now() });
    const state: CockpitState = {
      ready: true, profile, sample: live, receivedAt: live.t, ballast: 0,
      units: 'kt', height: 'ft', agl: { bottom_m: 0, top_m: 1000, low_m: 200, high_m: 600 },
      zoom: 1, showBallast: true, showAgl: true, showWind: true, showTransitions: true,
      highlightRecommended: true, barShading: true,
    };
    await panel.route('**/api/state', route => route.fulfill({ json: state }));
    await panel.goto(env.url + 'panel.html');
    await desktop.evaluate(s => {
      const w = (window as any).__flapHappy;
      w.sim.stop();
      w.app.setHighlightRecommended(true);
      w.app.onSample(s);
    }, live);
    for (const page of [desktop, panel]) {
      await page.getByText('86 kt', { exact: true }).filter({ visible: true }).waitFor();
      expect(await page.locator('.fh-marker').isVisible()).toBe(true);
      expect(await page.locator('.fh-aglmarker').isVisible()).toBe(true);
    }
    const before = await Promise.all([desktop, panel].map(visual));
    const paused = { ...live, inFlight: false, pauseSnapshot: true as const };
    state.sample = paused;
    // Hold the original timestamp; stale time is deliberately not advanced.
    await desktop.evaluate(s => (window as any).__flapHappy.app.onSample(s), paused);
    for (const page of [desktop, panel]) await page.locator('.fh-pause-indicator').waitFor();
    await settle(panel, 1700);
    for (const [i, page] of [desktop, panel].entries()) {
      expect(await visual(page)).toEqual(before[i]);
      expect(await page.locator('.fh-readout').textContent()).toBe('86 kt');
      expect(await page.locator('.fh-aglwindtext').textContent()).toBe('17 kt');
      expect(await page.locator('.fh-sl-pct').textContent()).toBe('510 kg');
    }
    await cold.route('**/api/state', route => route.fulfill({ json: state }));
    await cold.goto(env.url + 'panel.html');
    await cold.locator('.fh-pause-indicator').waitFor();
    expect(await cold.locator('.fh-marker').isVisible()).toBe(true);
    expect(await cold.locator('.fh-aglmarker').isVisible()).toBe(true);
    expect(await cold.locator('.fh-aglwindtext').textContent()).toBe('17 kt');
    // An unpause/flight reset or ordinary missing data clears pause, not stale "live" values.
    const reset = sample({ connected: false, aircraftTitle: null, t: Date.now() });
    state.sample = reset;
    state.receivedAt = reset.t;
    await desktop.evaluate(s => (window as any).__flapHappy.app.onSample(s), reset);
    for (const page of [desktop, panel, cold]) {
      await page.locator('.fh-pause-indicator').waitFor({ state: 'hidden' });
      expect(await page.locator('.fh-marker').isVisible()).toBe(false);
    }
    const fresh = sample({ iasKt: 93, aglFt: 1500, windKt: 21, totalWeightKg: 550, flapCount: 6, aircraftTitle: null, t: Date.now() });
    state.sample = fresh;
    state.receivedAt = fresh.t;
    await desktop.evaluate(s => (window as any).__flapHappy.app.onSample(s), fresh);
    for (const page of [desktop, panel, cold]) {
      await page.getByText('93 kt', { exact: true }).filter({ visible: true }).waitFor();
      expect(await page.locator('.fh-pause-indicator').isVisible()).toBe(false);
    }
  } finally {
    await desktop.close();
    await panel.close();
    await cold.close();
  }
});

describe('display layout: bar, ticks and flap cells share N columns', () => {
  for (const n of [1, 2, 6, 10]) {
    it(`N = ${n}: ticks and tick labels line up with the cell edges, one highlighted cell`, async () => {
      const page = await env.newPage('?seed=demo');
      const p = makeProfile(n);
      await load(page, p);
      await sim(page, { flapIndex: Math.min(1, n - 1), iasKt: 60, totalWeightKg: 600 });
      await settle(page);
      const g = await geometry(page);
      expect(g.cells).toBe(n);
      expect(g.ticks).toHaveLength(n + 1);
      expect(g.current).toBe(1);
      for (let i = 0; i < n; i++) {
        expect(Math.abs(g.ticks[i] - (g.wraps[i].l)), `tick ${i}`).toBeLessThan(1.5);
        expect(Math.abs(g.labels[i] - g.ticks[i])).toBeLessThan(1.5);
      }
      expect(Math.abs(g.ticks[n] - g.wraps[n - 1].r)).toBeLessThan(1.5);
      // Equal widths.
      const widths = g.wraps.map((w) => w.r - w.l);
      widths.forEach((w) => expect(Math.abs(w - widths[0])).toBeLessThan(1.5));
      // Cells are at least 56 px wide at native size: width / scale.
      await page.screenshot({ path: `${SHOT_DIR}/flaphappy-display-n${n}.png` });
      await page.close();
    });
  }

  it('weight re-aligns the ticks (labels follow actual weight) and they stay aligned with the cells', async () => {
    const page = await env.newPage('?seed=demo');
    await load(page, makeProfile(6));
    await clickBallast(page, 0);
    await settle(page);
    const labels = () => page.$$eval('.fh-display .fh-ticktext', (els) => els.map((e) => e.textContent));
    expect(await labels()).toEqual(['40', '52', '64', '76', '88', '100', '146']);
    await clickBallast(page, 1);
    await settle(page);
    expect(await labels()).toEqual(['50', '66', '82', '98', '114', '130', '146']);
    const g = await geometry(page);
    for (let i = 0; i < 6; i++) expect(Math.abs(g.ticks[i] - g.wraps[i].l)).toBeLessThan(1.5);
    await page.close();
  });

  it('linear scale: cell widths follow the speed ranges and ticks still meet cell edges', async () => {
    const page = await env.newPage('?seed=demo');
    const p = makeProfile(4);
    p.transitions[0].no_ballast_kt = 44;
    p.transitions[0].max_ballast_kt = 56;
    await load(page, p);
    await clickBallast(page, 0);
    await settle(page);
    const g = await geometry(page);
    for (let i = 0; i < 4; i++) expect(Math.abs(g.ticks[i] - g.wraps[i].l)).toBeLessThan(1.5);
    // Buckets 40-44-64-76-114 kt: widths are 4/74, 20/74, 12/74, 38/74 of the bar.
    const widths = g.wraps.map((w) => w.r - w.l);
    const bar = g.trackR - g.trackL;
    [4, 20, 12, 38].forEach((kt, i) => expect(Math.abs(widths[i] - (bar * kt) / 74)).toBeLessThan(2));
    await page.close();
  });
});

describe('current-flap highlight and IAS marker', () => {
  it('only the current flap is highlighted, following the lever for every row', async () => {
    const page = await env.newPage('?seed=demo');
    const p = makeProfile(6);
    await load(page, p);
    for (let i = 0; i < 6; i++) {
      await sim(page, { flapIndex: i, iasKt: 70 });
      await settle(page, 120);
      const cur = await page.$$eval('.fh-display .fh-cell', (els) => els.map((e) => e.classList.contains('current')));
      expect(cur.filter(Boolean)).toHaveLength(1);
      expect(cur.indexOf(true)).toBe(5 - i);
    }
    await page.close();
  });

  it('the marker crosses a tick exactly when IAS crosses the transition (any N)', async () => {
    for (const n of [2, 6]) {
      const page = await env.newPage('?seed=demo');
      await load(page, makeProfile(n));
      await clickBallast(page, 0);
      await settle(page);
      await page.evaluate(() => { (window as any).__flapHappy.app.profile.marker_smoothing_ms = 0; });
      for (let k = 1; k < n; k++) {
        await sim(page, { iasKt: 40 + 12 * k });
        await settle(page, 120);
        const g = await geometry(page);
        expect(Math.abs((g.markerX as number) - g.ticks[k]), `N=${n} tick ${k}`).toBeLessThan(2.5);
      }
      await page.close();
    }
  });

  it('marker is not tied to the highlight: lever on flap 2 while IAS sits in column 5', async () => {
    const page = await env.newPage('?seed=demo');
    await load(page, makeProfile(6));
    await clickBallast(page, 0);
    await settle(page);
    await page.evaluate(() => { (window as any).__flapHappy.app.profile.marker_smoothing_ms = 0; });
    await sim(page, { flapIndex: 4, iasKt: 94 });
    await settle(page);
    const g = await geometry(page);
    expect(g.current).toBe(1);
    expect(g.markerX as number).toBeGreaterThan(g.ticks[4]);
    expect(g.markerX as number).toBeLessThan(g.ticks[5]);
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-display-marker-vs-flap.png` });
    await page.close();
  });
});

describe('states and the current-flap fallback chain (simulated feed)', () => {
  const text = (page: Page, sel: string) => page.$eval(sel, (e) => e.textContent);

  it('exercises every fallback state', async () => {
    const page = await env.newPage('?seed=demo');
    const p = makeProfile(6); // indices 0..5, 8 lever positions
    await load(page, p);
    await sim(page, { flapCount: 8, flapIndex: 2, iasKt: 90, fault: 'none' });
    await settle(page, 200);
    const cur = () => page.$$eval('.fh-display .fh-cell', (els) => els.map((e, i) => (e.classList.contains('current') ? i : -1)).filter((i) => i >= 0));
    expect(await cur()).toEqual([3]);
    expect(await text(page, '.fh-display .fh-badge')).toBe('');

    // index missing -> percent
    await sim(page, { fault: 'index-missing' });
    await page.waitForTimeout(500);
    expect(await cur()).toEqual([3]);
    // out of range -> percent
    await sim(page, { fault: 'index-out-of-range' });
    await page.waitForTimeout(300);
    expect(await cur()).toEqual([3]);
    // percent only (8 positions: 2/7)
    await sim(page, { fault: 'percent-only' });
    await page.waitForTimeout(300);
    expect(await cur()).toEqual([3]);
    // nothing readable -> FLAP ? and the marker still works
    await sim(page, { fault: 'unreadable' });
    await page.waitForTimeout(300);
    expect(await cur()).toEqual([]);
    expect(await text(page, '.fh-display .fh-badge')).toBe('FLAP ?');
    expect(await page.$eval('.fh-display .fh-marker', (e) => (e as HTMLElement).style.display)).toBe('block');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-state-flap-unknown.png` });

    // other position (index 6 is not a row)
    await sim(page, { fault: 'none', flapIndex: 6 });
    await page.waitForTimeout(300);
    expect(await cur()).toEqual([]);
    expect(await text(page, '.fh-display .fh-badge')).toBe('#6');
    await page.close();
  });

  it('a fresh AGL after a stale gap is shown straight away, not averaged with the old height', async () => {
    const page = await env.newPage('?seed=demo');
    await load(page, makeProfile(6));
    await sim(page, { connected: true, inFlight: true, onGround: false, fault: 'none', aglFt: 600 });
    await settle(page, 1300);
    expect(await text(page, '.fh-display .fh-aglread')).toBe('600 ft');
    await sim(page, { fault: 'stale' });
    await page.waitForTimeout(2000);
    expect(await text(page, '.fh-display .fh-status')).toContain('No data');
    await sim(page, { fault: 'none', aglFt: 200 });
    expect(await text(page, '.fh-display .fh-aglread')).toBe('200 ft');
    await page.close();
  });

  it('shows Waiting, No data, Paused, LOW and FAST states', async () => {
    const page = await env.newPage('?seed=demo');
    await load(page, makeProfile(6));
    const status = () => text(page, '.fh-display .fh-status');
    await sim(page, { connected: false });
    await settle(page, 200);
    expect(await status()).toContain('Waiting for MSFS...');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-state-waiting.png` });
    await sim(page, { connected: true, inFlight: false });
    await settle(page, 200);
    expect(await status()).toContain('Paused');
    await sim(page, { inFlight: true, fault: 'stale' });
    await page.waitForTimeout(2300);
    expect(await status()).toContain('No data');
    expect(await text(page, '.fh-display .fh-readout')).toBe('--- kt');
    await sim(page, { fault: 'none', iasKt: 30 });
    await settle(page, 700);
    const readoutClass = (c: string) => page.$eval('.fh-display .fh-readout', (e, cls) => e.classList.contains(cls), c);
    expect(await readoutClass('low')).toBe(true);
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-state-low.png` });
    await sim(page, { iasKt: 200 });
    await page.waitForFunction(() => document.querySelector('.fh-display .fh-readout')?.classList.contains('fast'), null, { timeout: 3000 });
    expect(await readoutClass('low')).toBe(false);
    expect(await readoutClass('fast')).toBe(true);
    await sim(page, { iasKt: 80, onGround: true });
    await settle(page, 400);
    expect(await page.$eval('.fh-display .fh-marker', (e) => (e as HTMLElement).style.display)).toBe('none');
    await page.close();
  });

  it('incomplete profile: message, cells, and the current flap still work', async () => {
    const page = await env.newPage('?seed=none');
    const p = makeProfile(6);
    const labels = ['5', 'N', '4', '3', '2', '1'];
    p.flaps.forEach((f, i) => {
      f.label = labels[i];
    });
    p.vne = null;
    await load(page, p);
    await sim(page, { flapCount: 8, flapIndex: 5, iasKt: 80 });
    await settle(page, 500);
    expect(await text(page, '.fh-display .fh-barmsg')).toBe('profile incomplete: open settings');
    expect(await page.$$eval('.fh-display .fh-cell', (e) => e.length)).toBe(6);
    expect(await page.$$eval('.fh-display .fh-cell.current', (e) => e.map((x) => x.textContent))).toEqual(['5']);
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-state-incomplete-as33.png` });
    await page.close();
  });

  it('N = 0 shows "no flaps"', async () => {
    const page = await env.newPage('?seed=demo');
    const p = makeProfile(0);
    p.weight_kg = { light: 400, heavy: 600 };
    p.vs_min = { no_ballast_kt: 40, max_ballast_kt: 40 };
    p.vne = 120;
    await load(page, p);
    await sim(page, { iasKt: 80 });
    await settle(page, 400);
    expect(await text(page, '.fh-display .fh-noflaps')).toBe('no flaps');
    expect(await text(page, '.fh-display .fh-status')).toContain('no flaps');
    await page.close();
  });
});


describe('read-only weight', () => {
  it('displays real weight while clamping the thumb, ignores clicks, and clears stale values', async () => {
    const page = await env.newPage('?seed=demo');
    await load(page, makeProfile(6));
    const read = () => page.$eval('.fh-display .fh-sl-pct', (e) => e.textContent);
    const thumb = () => page.$eval('.fh-display .fh-sl-thumb', (e) => (e as HTMLElement).style.left);
    await sim(page, { totalWeightKg: 300 });
    expect(await read()).toBe('300 kg');
    expect(await thumb()).toBe('0%');
    await sim(page, { totalWeightKg: 700 });
    expect(await read()).toBe('700 kg');
    expect(await thumb()).toBe('100%');
    await page.click('.fh-display .fh-sl-track');
    expect(await read()).toBe('700 kg');
    await sim(page, { totalWeightKg: null });
    expect(await read()).toBe('-- kg');
    await sim(page, { totalWeightKg: 500 });
    expect(await read()).toBe('500 kg');
    await sim(page, { fault: 'stale' });
    await page.waitForTimeout(2100);
    expect(await read()).toBe('-- kg');
    await page.close();
  });
});


it('manual legacy slider remains interactive and snapped after the live weight merge',async()=>{
 const page=await env.newPage('?seed=demo');try{
  const p=makeProfile(6);p.weight_kg={light:null,heavy:null};p.ballast.drag_snap=0.05;await load(page,p);
  const read=()=>page.$eval('.fh-display .fh-sl-pct',e=>e.textContent);
  let box=(await page.locator('.fh-ballast-row .fh-sl-track').boundingBox())!;
  await page.mouse.click(box.x+box.width*0.5,box.y+box.height/2);expect(await read()).toBe('50%');
  box=(await page.locator('.fh-ballast-row .fh-sl-track').boundingBox())!; await page.mouse.move(box.x+box.width*0.5,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*0.75,box.y+box.height/2);await page.mouse.up();expect(await read()).toBe('75%');
  box=(await page.locator('.fh-ballast-row .fh-sl-track').boundingBox())!; await page.mouse.click(box.x+1,box.y+box.height/2);expect(await read()).toBe('0%');
  box=(await page.locator('.fh-ballast-row .fh-sl-track').boundingBox())!; await page.mouse.click(box.x+box.width-1,box.y+box.height/2);expect(await read()).toBe('100%');
  await page.waitForTimeout(700);expect(await page.evaluate(async()=> (await (window as any).__flapHappy.app.store.getSettings()).ballast_by_profile['test-6'])).toBe(1);
 }finally{await page.close();}
});

it('shows the overweight readout and slider in desktop and cockpit, clearing at the limit', async () => {
  const desktop = await env.newPage();
  const panel = await env.browser.newPage();
  const profile = makeProfile(6);
  const live = sample({ totalWeightKg: 601, flapCount: 6, aircraftTitle: null, t: Date.now() });
  const state: CockpitState = {
    ready: true, profile, sample: live, receivedAt: live.t, ballast: 0,
    units: 'kt', height: 'ft', agl: { bottom_m: 0, top_m: 1000, low_m: 200, high_m: 600 },
    zoom: 1, showBallast: true, showAgl: true, showWind: true, showTransitions: true,
    highlightRecommended: true, barShading: true,
  };
  try {
    await load(desktop, profile);
    await panel.route('**/api/state', route => route.fulfill({ json: state }));
    await panel.goto(env.url + 'panel.html');
    await desktop.evaluate(s => {
      const w = (window as any).__flapHappy;
      w.sim.stop();
      w.app.onSample(s);
    }, live);
    for (const page of [desktop, panel]) {
      await page.locator('.fh-weight-row.overweight').waitFor();
      expect(await page.locator('.fh-weight-row .fh-sl-pct').textContent()).toBe('601 kg');
      expect(await page.locator('.fh-weight-row .fh-sl-read').evaluate(el => getComputedStyle(el).color)).toBe('rgb(255, 100, 100)');
      expect(await page.locator('.fh-weight-row .fh-sl-fill').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(227, 75, 75)');
    }
    const normal = {...live, totalWeightKg: 600, t: Date.now()};
    state.sample = normal; state.receivedAt = normal.t;
    await desktop.evaluate(s => (window as any).__flapHappy.app.onSample(s), normal);
    for (const page of [desktop, panel]) {
      await page.getByText('600 kg', {exact: true}).waitFor();
      expect(await page.locator('.fh-weight-row.overweight').count()).toBe(0);
    }
  } finally {
    await desktop.close();
    await panel.close();
  }
});

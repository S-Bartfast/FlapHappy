import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { SHOT_DIR, startEnv, type Env } from './browser-env';
import { createBlankProfile, exportProfileJson } from '../../core/profile';
import { makeProfile } from '../unit/helpers';

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  expect(env.errors).toEqual([]);
  await env.close();
});

const fieldSel = (path: string) => `.fh-settings [data-path="${path}"]`;
const fill = (page: Page, path: string, v: string) => page.fill(fieldSel(path), v);
const rowCount = (page: Page) => page.$$eval('.fh-settings .fh-frow', (e) => e.length);
const transCount = (page: Page) => page.$$eval('.fh-settings .fh-trow', (e) => e.length);
const validHead = (page: Page) => page.$eval('.fh-settings .fh-validhead', (e) => e.textContent);
const saveState = (page: Page) => page.$eval('.fh-settings .fh-savestate', (e) => e.textContent);
const sim = (page: Page, patch: Record<string, unknown>) =>
  page.evaluate((c) => {
    const w = window as any;
    Object.assign(w.__flapHappy.sim.controls, c);
    w.__flapHappy.sim.tick(0);
  }, patch);

describe('settings editor: build the AS 33 Me table from scratch', () => {
  it('blank profile, six rows with automatic N-1 transitions, valid, applied to the display, stored', async () => {
    const page = await env.newPage('?seed=none', { width: 1100, height: 1500 });
    // No profile yet: the editor opens by itself.
    await page.waitForSelector('.fh-settings');
    expect(await page.$eval('.fh-settings .fh-hint', (e) => e.textContent)).toContain('No profile yet');

    await page.evaluate(async (p) => {
      const a = (window as any).__flapHappy.app;
      await a.store.save(p);
      await a.refreshMetas();
      await a.activate(p.id, true);
      a.closeSettings();
      a.openSettings();
    }, createBlankProfile('new-profile'));
    await page.click('.fh-profile-details > summary');
    await page.waitForSelector('.fh-settings .fh-addrow');
    expect(await rowCount(page)).toBe(0);
    expect(await page.$eval('.fh-settings .fh-profilename', (e) => (e as HTMLSelectElement).value)).toBe('new-profile');
    expect(await page.$('.fh-settings .fh-name')).toBeNull();

    for (let n = 1; n <= 6; n++) {
      await page.click('.fh-settings .fh-addrow');
      expect(await rowCount(page)).toBe(n);
      expect(await transCount(page)).toBe(n - 1);
    }

    const labels = ['5', 'N', '4', '3', '2', '1'];
    for (let i = 0; i < 6; i++) await fill(page, `flaps[${i}].label`, labels[i]);
    expect(await validHead(page)).toContain('Not applied: fix');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-editor-incomplete.png`, fullPage: true });

    expect(await page.locator('.fh-weight-mode').inputValue()).toBe('manual');
    expect(await page.locator(fieldSel('weight_kg.light')).count()).toBe(0);
    const speedLabels = () => page.locator('.fh-settings .fh-minrow .fh-sub').allTextContents();
    expect(await speedLabels()).toEqual(['No ballast', 'Max ballast']);
    await page.selectOption('.fh-weight-mode', 'live');
    expect(await speedLabels()).toEqual(['Min weight', 'Max weight']);
    expect(await page.locator('.fh-settings .fh-save').isDisabled()).toBe(true);
    await fill(page, 'weight_kg.light', '400');
    expect(await page.locator('.fh-settings .fh-save').isDisabled()).toBe(true);
    await fill(page, 'weight_kg.heavy', '600');
    await fill(page, 'vs_min.no_ballast_kt', '48');
    await fill(page, 'vs_min.max_ballast_kt', '56');
    // Added rows start with their dividers hidden.
    expect(await page.locator('.fh-settings .fh-trow.fh-transition-hidden').count()).toBe(5);
    for (const toggle of await page.locator('.fh-settings .fh-transition-toggle').all()) await toggle.click();
    const no = [62, 74, 86, 100, 118];
    const mx = [70, 83, 97, 113, 133];
    for (let k = 0; k < 5; k++) {
      await fill(page, `transitions[${k}].no_ballast_kt`, String(no[k]));
      await fill(page, `transitions[${k}].max_ballast_kt`, String(mx[k]));
    }
    await fill(page, 'vne', '145');
    expect(await validHead(page)).toMatch(/^Validation: Valid/);
    await page.click('.fh-settings .fh-save');
    await page.waitForFunction(() => document.querySelector('.fh-settings .fh-savestate')!.textContent === 'Saved and applied');

    const stored = await page.evaluate(async () => {
      const a = (window as any).__flapHappy.app;
      return a.store.load('new-profile');
    });
    expect(stored.schema).toBe('flaphappy.profile/3');
    expect(stored.flaps.map((f: any) => f.label)).toEqual(labels);
    expect(stored.transitions).toHaveLength(5);
    expect(stored.vne).toBe(145);
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-editor-as33.png`, fullPage: true });

    await page.click('.fh-settings .fh-back');
    await page.evaluate(() => (window as any).__flapHappy.app.setBallast(0, true));
    await sim(page, { flapCount: 8, flapIndex: 4, iasKt: 90 });
    await page.waitForTimeout(500);
    expect(await page.$$eval('.fh-display .fh-cell', (e) => e.map((x) => x.textContent))).toEqual(labels);
    expect(await page.$$eval('.fh-display .fh-cell.current', (e) => e.map((x) => x.textContent))).toEqual(['N']);
    expect(await page.$$eval('.fh-display .fh-ticktext', (e) => e.map((x) => x.textContent))).toEqual(['48', '62', '74', '86', '100', '118', '145']);
    await page.close();
  });
});

describe('settings editor: row rules, validation, undo', () => {
  async function openWith(profileJson: unknown, size = { width: 1100, height: 1400 }) {
    const page = await env.newPage('?seed=none', size);
    await page.evaluate(async (p) => {
      const a = (window as any).__flapHappy.app;
      await a.store.save(p);
      await a.refreshMetas();
      await a.activate((p as any).id, true);
      a.closeSettings();
      a.openSettings();
    }, profileJson as any);
    await page.click('.fh-profile-details > summary');
    await page.waitForSelector('.fh-settings .fh-addrow');
    return page;
  }

  it('add / remove keep N-1 transitions; undo restores a deleted row', async () => {
    const page = await openWith(makeProfile(3, { id: 'rules' }));
    expect([await rowCount(page), await transCount(page)]).toEqual([3, 2]);
    await page.click('.fh-settings .fh-addrow');
    expect([await rowCount(page), await transCount(page)]).toEqual([4, 3]);
    // The new row is added at the bottom, with its divider hidden.
    expect(await page.locator('.fh-settings .fh-lbl[data-path^="flaps"]').last().getAttribute('data-path')).toBe('flaps[0].label');
    expect(await page.locator('.fh-settings .fh-trow').last().getAttribute('class')).toContain('fh-transition-hidden');
    expect(await page.$$eval('.fh-settings .fh-trow.fh-transition-hidden', (e) => e.length)).toBe(1);
    const labelsBefore = await page.$$eval('.fh-settings .fh-lbl[data-path^="flaps"]', (e) => e.map((x) => (x as HTMLInputElement).value));
    await page.locator('.fh-settings .fh-frow').nth(1).locator('.fh-remove').click();
    expect([await rowCount(page), await transCount(page)]).toEqual([3, 2]);
    await page.click('.fh-settings .fh-undo');
    expect([await rowCount(page), await transCount(page)]).toEqual([4, 3]);
    expect(await page.$$eval('.fh-settings .fh-lbl[data-path^="flaps"]', (e) => e.map((x) => (x as HTMLInputElement).value))).toEqual(labelsBefore);
    await page.close();
  });

  it('shows per-field errors and says "Not applied" while the display keeps the last valid profile', async () => {
    const page = await openWith(makeProfile(4, { id: 'invalid' }));
    await page.waitForTimeout(700);
    await page.evaluate(() => (window as any).__flapHappy.app.setBallast(0, true));
    await page.click('.fh-settings .fh-back');
    const ticks = () => page.$$eval('.fh-display .fh-ticktext', (e) => e.map((x) => x.textContent));
    const good = await ticks();
    expect(good).toEqual(['40', '52', '64', '76', '114']);
    await page.click('.fh-cog');
    expect(await page.locator('.fh-profile-details').getAttribute('open')).not.toBeNull();
    await fill(page, 'transitions[2].no_ballast_kt', '62'); // below T2 (64)
    expect(await validHead(page)).toContain('Not applied: fix 1 error');
    expect(await page.$eval(fieldSel('transitions[2].no_ballast_kt'), (e) => e.classList.contains('err'))).toBe(true);
    expect(await page.$eval('.fh-settings .fh-issues li.error', (e) => e.textContent)).toBe('Transition 3 → 4 (Light) 62 kt must be above Transition 2 → 3 (Light) 64 kt');
    await page.click('.fh-settings .fh-save');
    await page.waitForFunction(() => /Saved as incomplete/.test(document.querySelector('.fh-settings .fh-savestate')!.textContent || ''));
    await page.click('.fh-settings .fh-back');
    expect(await ticks()).toEqual(good);
    await page.click('.fh-cog');
    expect(await page.locator('.fh-profile-details').getAttribute('open')).not.toBeNull();
    await fill(page, 'transitions[2].no_ballast_kt', '77');
    await page.click('.fh-settings .fh-save');
    await page.waitForFunction(() => document.querySelector('.fh-settings .fh-savestate')!.textContent === 'Saved and applied');
    await page.click('.fh-settings .fh-back');
    expect(await ticks()).toEqual(['40', '52', '64', '77', '114']);
    await page.close();
  });

  it('flap rows show only the label and remove; the live index is shown and its row marked', async () => {
    const page = await openWith(makeProfile(3, { id: 'live' }));
    expect(await page.$$eval('.fh-settings .fh-frow input, .fh-settings .fh-frow select', (e) => e.map((x) => x.getAttribute('data-path')))).toEqual(['flaps[2].label', 'flaps[1].label', 'flaps[0].label']);
    expect(await page.locator('.fh-settings .fh-frow').nth(0).locator('button').evaluateAll((e) => e.map((x) => x.className))).toEqual(['fh-btn fh-remove']);
    await sim(page, { flapCount: 4, flapIndex: 0, totalWeightKg: 537.25 });
    await page.waitForFunction(() => document.querySelector('.fh-settings .fh-frow.live .fh-lbl') !== null);
    expect(await page.locator('.fh-settings .fh-frow').nth(0).evaluate((e) => e.classList.contains('live'))).toBe(true);
    await sim(page, { flapIndex: 1 });
    await page.waitForTimeout(300);
    expect(await page.$eval('.fh-settings .fh-liveline', (e) => e.textContent)).toBe('Live: handle index 1 of 4 [flap "2"] · Aircraft weight: 537 kg');
    expect(await page.$$eval('.fh-settings .fh-frow.live', (e) => e.length)).toBe(1);
    expect(await page.locator('.fh-settings .fh-frow.live .fh-lbl').inputValue()).toBe('2');
    const readout = page.locator('.fh-settings .fh-liveline');
    await page.click('.fh-options-details > summary');
    await page.click('[data-weight-unit="lb"]');
    expect(await readout.textContent()).toContain('1184 lb');
    // The click re-renders the section's contents; it must stay open.
    expect(await page.locator('.fh-options-details').evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await page.click('[data-weight-unit="kg"]');
    expect(await readout.textContent()).toContain('537 kg');
    await sim(page, { totalWeightKg: 820.8 });
    await page.waitForFunction(() => document.querySelector('.fh-liveline')?.textContent?.includes('821 kg'));
    await sim(page, { totalWeightKg: null });
    await page.waitForFunction(() => document.querySelector('.fh-liveline')?.textContent?.includes('Aircraft weight: unavailable'));
    await sim(page, { totalWeightKg: 537.25, flapIndex: null });
    await page.waitForFunction(() => document.querySelector('.fh-liveline')?.textContent?.includes('537 kg'));
    await sim(page, { fault: 'stale' });
    await page.waitForFunction(() => document.querySelector('.fh-liveline')?.textContent?.includes('Aircraft weight: unavailable'));
    await sim(page, { fault: 'none', flapIndex: 1 });
    await page.waitForFunction(() => document.querySelector('.fh-liveline')?.textContent?.includes('537 kg'));
    await sim(page, { connected: false });
    expect(await readout.textContent()).toContain('Aircraft weight: unavailable');
    await page.close();
  });

  it('dragging a row moves its label; the transition speeds stay put', async () => {
    const page = await openWith(makeProfile(3, { id: 'reorder' }));
    const labels = () => page.$$eval('.fh-settings .fh-lbl[data-path^="flaps"]', (e) => e.map((x) => (x as HTMLInputElement).value));
    const t1 = () => page.$eval(fieldSel('transitions[0].no_ballast_kt'), (e) => (e as HTMLInputElement).value);
    const before = await t1();
    // Rows are shown fastest first: drag the slowest (bottom) row to the top.
    const grip = (await page.locator('.fh-settings .fh-frow').nth(2).locator('.fh-grip').boundingBox())!;
    const dest = (await page.locator('.fh-settings .fh-frow').nth(0).boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, { steps: 8 });
    const ghost = await page.evaluate(() => {
      const el = document.querySelector('.fh-dragghost') as HTMLElement | null;
      const input = el ? (el.querySelector('input') as HTMLInputElement | null) : null;
      return el ? { value: input ? input.value : '', opacity: getComputedStyle(el).opacity } : null;
    });
    expect(ghost && ghost.value).toBe('1');
    expect(Number(ghost && ghost.opacity)).toBeLessThan(1);
    const spacing = await page.$$eval('.fh-settings .fh-frow', (els) => els.map((el) => ({ open: (el as HTMLElement).style.marginTop, collapsed: el.classList.contains('fh-dragging') })));
    expect(spacing[2].collapsed).toBe(true);
    expect(parseInt(spacing[0].open, 10)).toBeGreaterThan(20);
    await page.mouse.up();
    expect(await page.$('.fh-dragghost')).toBeNull();
    expect(await labels()).toEqual(['1', '3', '2']);
    expect(await t1()).toBe(before);
    expect(await page.locator('.fh-settings .fh-transname').last().textContent()).toBe('Transition 2 -> 3');
    await page.close();
  });

});

describe('profile library: presets, import and export', () => {
  it('shows the name of the loaded profile and has no profile menus', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 900 });
    await page.click('.fh-cog');
    await page.click('.fh-profile-details > summary');
    await page.waitForSelector('.fh-settings .fh-profilename');
    // The Demo opens the first profile in the list (alphabetical by glider name).
    expect(await page.$eval('.fh-settings .fh-profilename', (e) => (e as HTMLSelectElement).value)).toBe('as33-15-gf');
    expect(await page.$eval('.fh-dev-count', (e) => (e as HTMLInputElement).value)).toBe('8');
    expect(await page.$eval('.fh-settings .fh-liveline', (e) => e.textContent)).toContain('of 8');
    expect(await page.$('.fh-settings .fh-new')).toBeNull();
    expect(await page.$('.fh-settings .fh-profile-select')).toBeNull();
    expect(await page.$('.fh-settings .fh-name')).toBeNull();
    await page.close();
  });

  it('chooses the profile from a dropdown and asks before dropping unsaved edits', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 900 });
    await page.click('.fh-cog');
    await page.click('.fh-profile-details > summary');
    await page.waitForSelector('.fh-settings select.fh-profilename');
    const options = await page.$$eval('.fh-settings select.fh-profilename option', (os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(options.length).toBe(11);
    expect(options).toContain('l13-tc');
    // A clean draft switches straight away.
    await page.selectOption('.fh-settings select.fh-profilename', 'l13-tc');
    await page.waitForFunction(() => (window as any).__flapHappy.app.profile?.id === 'l13-tc');
    expect(await page.$eval('.fh-settings .fh-profilename', (e) => (e as HTMLSelectElement).value)).toBe('l13-tc');
    // After an edit, the switch waits for confirmation.
    await page.locator('[data-path="flaps[1].label"]').fill('Edited');
    await page.selectOption('.fh-settings select.fh-profilename', 'as33-15-gf');
    await page.waitForSelector('.fh-settings .fh-importbox');
    expect(await page.locator('.fh-settings .fh-importbox').textContent()).toContain('Discard unsaved changes?');
    expect(await page.evaluate(() => (window as any).__flapHappy.app.profile?.id)).toBe('l13-tc');
    // Keep editing leaves the edit and the dropdown where they were.
    await page.click('.fh-settings .fh-discard');
    expect(await page.locator('[data-path="flaps[1].label"]').inputValue()).toBe('Edited');
    expect(await page.$eval('.fh-settings .fh-profilename', (e) => (e as HTMLSelectElement).value)).toBe('l13-tc');
    // Discard changes switches.
    await page.selectOption('.fh-settings select.fh-profilename', 'as33-15-gf');
    await page.click('.fh-settings .fh-accept');
    await page.waitForFunction(() => (window as any).__flapHappy.app.profile?.id === 'as33-15-gf');
    expect(await page.$eval('.fh-settings .fh-profilename', (e) => (e as HTMLSelectElement).value)).toBe('as33-15-gf');
    await page.close();
  });

  it('starts with Settings and Profile collapsed, opens each independently and keeps them open when a control re-renders', async () => {
    const page = await env.newPage('?seed=demo', { width: 900, height: 900 });
    await page.click('.fh-cog');
    await page.waitForSelector('.fh-settings .fh-options-details');
    const isOpen = (sel: string) => page.locator(sel).evaluate((e) => (e as HTMLDetailsElement).open);
    expect(await isOpen('.fh-options-details')).toBe(false);
    expect(await isOpen('.fh-profile-details')).toBe(false);
    expect(await page.locator('.fh-unitbtn').first().isVisible()).toBe(false);
    expect(await page.locator('.fh-profilename').isVisible()).toBe(false);
    // The validation status shows in the Profile title only while it is collapsed.
    expect(await page.locator('.fh-profile-status').textContent()).toMatch(/^Valid/);
    expect(await page.locator('.fh-profile-status').isVisible()).toBe(true);
    // The open profile's name sits in the collapsed title, ahead of the status.
    expect(await page.locator('.fh-profile-details > summary .fh-profile-title-name').textContent()).toBe('as33-15-gf');
    expect(await page.locator('.fh-profile-title-name').isVisible()).toBe(true);
    // Keyboard: Enter on the summary opens only that section.
    await page.locator('.fh-options-details > summary').focus();
    await page.keyboard.press('Enter');
    expect(await isOpen('.fh-options-details')).toBe(true);
    expect(await isOpen('.fh-profile-details')).toBe(false);
    // Choosing a unit re-renders the section's contents; it must not collapse.
    await page.getByRole('button', { name: 'km/h', exact: true }).click();
    expect(await isOpen('.fh-options-details')).toBe(true);
    expect(await page.locator('.fh-unitbtn.on').first().textContent()).toBe('km/h');
    await page.click('.fh-profile-details > summary');
    expect(await page.locator('.fh-profile-status').isVisible()).toBe(false);
    expect(await page.locator('.fh-profile-title-name').isVisible()).toBe(false);
    expect(await page.locator('.fh-profilename').isVisible()).toBe(true);
    await page.click('.fh-options-details > summary');
    expect(await isOpen('.fh-options-details')).toBe(false);
    expect(await isOpen('.fh-profile-details')).toBe(true);
    await page.close();
  });

  it('retains collapsed profile validation, draft and import access on a narrow viewport', async () => {
    const page = await env.newPage('?seed=demo', { width: 480, height: 360 });
    await page.click('.fh-cog');
    const profile = page.locator('.fh-profile-details');
    const summary = profile.locator('summary');
    const field = page.locator('[data-path="flaps[0].label"]');
    await summary.focus();
    await page.keyboard.press('Enter');
    await field.fill('');
    await page.waitForFunction(() => !!document.querySelector('.fh-issues li.error'));
    const draft = await page.evaluate(() => (window as any).__flapHappy.app.unsaved);
    await summary.focus();
    await page.keyboard.press('Space');
    expect(await field.isVisible()).toBe(false);
    expect(await page.locator('.fh-profile-status').isVisible()).toBe(true);
    expect(await page.locator('.fh-profile-status').textContent()).toMatch(/error/i);
    expect(await page.locator('.fh-settings .fh-save').isVisible()).toBe(true);
    await page.evaluate(() => (window as any).__flapHappy.app.importText('{}', 'invalid.json'));
    await page.locator('.fh-importbox.bad').waitFor();
    await page.locator('.fh-importbox.bad').getByRole('button', {name:'Dismiss'}).click();
    expect(await profile.getAttribute('open')).toBeNull();
    await summary.click();
    expect(await field.inputValue()).toBe('');
    expect(await page.evaluate(() => (window as any).__flapHappy.app.unsaved)).toEqual(draft);
    await page.close();
  });
  it('expands inline About using the keyboard, copies version info and preserves the draft', async () => {
    const page = await env.newPage('?seed=demo', { width: 480, height: 360 });
    await page.click('.fh-cog');
    expect(await page.locator('.fh-about-details').getAttribute('open')).toBeNull();
    expect(await page.locator('.fh-about').isVisible()).toBe(false);
    await page.click('.fh-profile-details > summary');
    await page.fill('[data-path="flaps[0].label"]','My draft');
    const before=await page.evaluate(()=>(window as any).__flapHappy.app.unsaved);
    const button=page.locator('.fh-about-details summary');await button.focus();await page.keyboard.press('Enter');
    const about=page.locator('.fh-about');await about.waitFor();
    expect(await about.locator('.fh-about-ver').textContent()).toMatch(/^Version /);
    expect(await about.textContent()).toContain('Slartibartfast and Major Dad');
    expect(await about.locator('img').evaluate(async (img:HTMLImageElement)=>{await img.decode();return img.complete&&img.naturalWidth>0})).toBe(true);
    expect(await about.getByRole('button',{name:'Project page'}).count()).toBe(1);
    expect(await about.getByRole('button',{name:'Report a problem'}).count()).toBe(1);
    expect(await about.evaluate(e=>{const b=e.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth&&e.scrollWidth<=e.clientWidth+1})).toBe(true);
    expect(await page.locator('dialog[open]').count()).toBe(0);
    // Restore the original nominal logo size while proving it remains contained
    // when a small window gives the inline section less than 190px of usable space.
    for (const size of [{width:1366,height:768},{width:1920,height:1080},{width:2160,height:3840},{width:480,height:360},{width:210,height:360}]) {
      await page.setViewportSize(size);
      const bounds = await about.locator('img').evaluate((img:HTMLImageElement) => {
        const b=img.getBoundingClientRect(), parent=img.parentElement!.getBoundingClientRect();
        return {width:b.width,height:b.height,naturalRatio:img.naturalWidth/img.naturalHeight,
          contained:b.left>=parent.left-1&&b.right<=Math.min(parent.right,innerWidth)+1};
      });
      expect(bounds.contained).toBe(true);
      expect(bounds.width/bounds.height).toBeCloseTo(bounds.naturalRatio,2);
      if (size.width>=480) expect(bounds.width).toBeCloseTo(190,1);
      else expect(bounds.width).toBeLessThan(190);
    }
    await page.setViewportSize({width:480,height:360});
    // Read the real Chromium clipboard, not merely the command's success flag.
    // Seed a previous value so copying nothing or stale text fails the assertion.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: env.url });
    await page.evaluate(() => navigator.clipboard.writeText('previous clipboard contents'));
    const copyButton = about.getByRole('button',{name:'Copy version info'});
    await copyButton.click();
    await page.waitForFunction(() => document.querySelector('.fh-about-copy')?.textContent === 'Copied');
    expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe('Flap Happy harness\nPlatform: browser\nData source: simulated');
    expect(await copyButton.evaluate(e => document.activeElement === e)).toBe(true);
    expect(await page.locator('textarea').count()).toBe(0);
    await button.focus();await page.keyboard.press('Space');await about.waitFor({state:'hidden'});
    expect(await button.evaluate(e=>document.activeElement===e)).toBe(true);
    expect(await page.locator('[data-path="flaps[0].label"]').inputValue()).toBe('My draft');
    expect(await page.evaluate(()=>(window as any).__flapHappy.app.unsaved)).toEqual(before);
    await button.click();await about.waitFor();await button.click();await about.waitFor({state:'hidden'});
    expect(await button.evaluate(e=>document.activeElement===e)).toBe(true);
    await page.close();
  });

  it('asks before adding a WSG profile: Not now adds nothing, Add asks the host to add it', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    const calls: string[] = [];
    await page.exposeFunction('recordWsg', (c: string) => { calls.push(c); });
    await page.evaluate(() => {
      (window as any).flapHappyBridge = { on() {}, invoke: async (c: string) => { await (window as any).recordWsg(c); return c === 'wsg:add' ? ['dg808s-18-tc'] : undefined; } };
    });
    await page.click('.fh-cog');
    await page.waitForSelector('.fh-wsgoffer', { state: 'attached' });
    expect(await page.locator('.fh-wsgoffer .fh-importbox').count()).toBe(0);
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer(['dg808s-18-tc']));
    expect(await page.locator('.fh-wsgoffer').textContent()).toContain('dg808s-18-tc');
    expect(calls).toEqual([]);
    await page.click('.fh-wsg-decline');
    expect(await page.locator('.fh-wsgoffer .fh-importbox').count()).toBe(0);
    expect(calls).toEqual(['wsg:decline']);
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer(['dg808s-18-tc', 'test-glider']));
    expect(await page.locator('.fh-wsgoffer').textContent()).toContain('2 new profiles');
    expect(await page.locator('.fh-wsgrow').count()).toBe(2);
    expect(await page.locator('.fh-wsg-add').textContent()).toBe('Add all');
    await page.click('.fh-wsg-add-one >> nth=0');
    await page.waitForFunction(() => document.querySelectorAll('.fh-wsgrow').length === 0);
    // One left: back to the single prompt.
    expect(await page.locator('.fh-wsgoffer').textContent()).toContain('test-glider');
    await page.click('.fh-wsg-add');
    await page.waitForFunction(() => !document.querySelector('.fh-wsgoffer .fh-importbox'));
    expect(calls).toEqual(['wsg:decline', 'wsg:add', 'wsg:add']);
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer(['dg808s-18-tc', 'test-glider']));
    await page.click('.fh-wsg-add');
    await page.waitForFunction(() => !document.querySelector('.fh-wsgoffer .fh-importbox'));
    expect(calls).toEqual(['wsg:decline', 'wsg:add', 'wsg:add', 'wsg:add']);
    await page.close();
  });

  it('offers an update for a profile that differs from WeSimGlide, one row each with Update and Update all', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    const calls: string[] = [];
    await page.exposeFunction('recordWsg', (c: string) => { calls.push(c); });
    await page.evaluate(() => {
      (window as any).flapHappyBridge = { on() {}, invoke: async (c: string, ids?: string[]) => { await (window as any).recordWsg(c + ':' + JSON.stringify(ids ?? null)); return c === 'wsg:update' ? ids ?? ['as33-18-gf', 'js3-18-md'] : undefined; } };
    });
    await page.click('.fh-cog');
    await page.waitForSelector('.fh-wsgoffer', { state: 'attached' });
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer([], [
      { id: 'as33-18-gf', differences: ['transition speeds', 'weights'] }, { id: 'js3-18-md', differences: ['Vne'] }]));
    const box = await page.locator('.fh-wsgoffer').textContent();
    expect(box).toContain('2 profiles differ from WeSimGlide');
    expect(box).toContain('as33-18-gf differs from the WeSimGlide version (transition speeds, weights).');
    // What Update does, including the dated backup profile, is explained in the "i" tooltip.
    expect(await page.locator('.fh-wsgoffer .fh-tip-icon').count()).toBe(2);
    expect(await page.locator('.fh-wsgoffer .fh-tip-icon').first().getAttribute('title')).toContain('.bak');
    expect(await page.locator('.fh-wsg-update-one').count()).toBe(2);
    expect(await page.locator('.fh-wsg-update').textContent()).toBe('Update all');
    expect(await page.locator('.fh-wsg-add').count()).toBe(0);
    await page.click('.fh-wsg-update-one >> nth=0');
    await page.waitForFunction(() => document.querySelectorAll('.fh-wsg-update-one').length === 1);
    expect(calls).toEqual(['wsg:update:["as33-18-gf"]']);
    // New and different together: both kinds of row, and an "all" button only when there are several.
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer(['dg808s-18-tc'], [{ id: 'js3-18-md', differences: ['Vne'] }]));
    expect(await page.locator('.fh-wsgoffer').textContent()).toContain('WeSimGlide has new and different profiles');
    expect(await page.locator('.fh-wsg-add-one').count()).toBe(1);
    expect(await page.locator('.fh-wsg-update-one').count()).toBe(1);
    expect(await page.locator('.fh-wsg-add, .fh-wsg-update').count()).toBe(0);
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOffer([], [
      { id: 'as33-18-gf', differences: ['Vne'] }, { id: 'js3-18-md', differences: ['Vne'] }]));
    await page.click('.fh-wsg-update');
    await page.waitForFunction(() => !document.querySelector('.fh-wsgoffer .fh-importbox'));
    expect(calls).toEqual(['wsg:update:["as33-18-gf"]', 'wsg:update:null']);
    await page.close();
  });

  it('lists each difference of an update, lets the pilot untick some, and sends only the ticked ones', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    const calls: string[] = [];
    await page.exposeFunction('recordWsg', (c: string) => { calls.push(c); });
    await page.evaluate(() => {
      (window as any).flapHappyBridge = { on() {}, invoke: async (c: string, ids?: string[], accepted?: unknown) => { await (window as any).recordWsg(c + ':' + JSON.stringify([ids ?? null, accepted ?? null])); return c === 'wsg:update' ? ids ?? [] : undefined; } };
    });
    await page.click('.fh-cog');
    await page.waitForSelector('.fh-wsgoffer', { state: 'attached' });
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOfferFrom({ missing: [], changed: [
      { id: 'as33-18-gf', differences: ['transition speeds', 'Vne'], items: [
        { key: 'speed:2:no', group: 'transition speeds', title: 'Transition 20 -> 30', rows: [
          { name: 'No ballast', yours: { t: 'kt', v: 80 }, wsg: { t: 'kt', v: 82.5 } }] },
        { key: 'speed:2:max', group: 'transition speeds', title: 'Transition 20 -> 30', rows: [
          { name: 'Max ballast', yours: { t: 'kt', v: null }, wsg: { t: 'kt', v: 90 } }] },
        { key: 'vne', group: 'Vne', title: 'VNE', rows: [{ name: 'VNE (TAS)', yours: { t: 'kt', v: 150 }, wsg: { t: 'kt', v: 155 } }] },
        { key: 'bad', title: 42 }] },
      { id: 'js3-18-md', differences: ['Vne'] }] }));
    // Closed by default: the short description and a way to open the list, and only for the profile that has one.
    expect(await page.locator('.fh-wsg-toggle').count()).toBe(1);
    expect(await page.locator('.fh-wsg-toggle').textContent()).toBe('Show details');
    expect(await page.locator('.fh-wsg-diff').count()).toBe(0);
    await page.click('.fh-wsg-toggle');
    expect(await page.locator('.fh-wsg-toggle >> nth=0').textContent()).toBe('Hide details');
    expect(await page.locator('.fh-wsg-diff').count()).toBe(3); // the malformed entry is dropped
    expect(await page.locator('.fh-wsg-pick:checked').count()).toBe(3);
    // Each difference is its own line, with one value and its own switch.
    expect(await page.locator('.fh-wsg-diff .fh-wsg-diffrow').count()).toBe(3);
    expect(await page.locator('.fh-wsg-diff:has(.fh-wsg-diffrow)').count()).toBe(3);
    const text = await page.locator('.fh-wsg-details').textContent();
    expect(text).toContain('Transition 20 -> 30');
    expect(text).toContain('80 kt');
    expect(text).toContain('82.5 kt');
    expect(text).toContain('none');
    expect(text).toContain('155 kt');
    // Switching one off leaves the rest on and changes the button to say so.
    await page.locator('.fh-wsg-pick[data-wsg="as33-18-gf|vne"]').locator('..').click();
    // A mouse click does not leave a focus ring on the switch; moving with the keyboard does, and still toggles.
    const ring = (key: string) => page.evaluate((k) => getComputedStyle(document.querySelector('.fh-wsg-pick[data-wsg="' + k + '"]')!.nextElementSibling!).outlineStyle, key);
    expect(await ring('as33-18-gf|vne')).toBe('none');
    await page.keyboard.press('Shift+Tab');
    expect(await ring('as33-18-gf|speed:2:max')).toBe('solid');
    await page.keyboard.press('Space');
    expect(await page.locator('.fh-wsg-pick:checked').count()).toBe(1);
    expect(await ring('as33-18-gf|speed:2:max')).toBe('solid');
    await page.keyboard.press('Space');
    expect(await page.locator('.fh-wsg-update-one >> nth=0').textContent()).toBe('Update selected');
    expect(await page.locator('.fh-wsg-pick:checked').count()).toBe(2);
    await page.click('.fh-wsg-update-one >> nth=0');
    await page.waitForFunction(() => document.querySelectorAll('.fh-wsg-update-one').length === 1);
    expect(calls).toEqual(['wsg:update:' + JSON.stringify([['as33-18-gf'], { 'as33-18-gf': ['speed:2:no', 'speed:2:max'] }])]);
    // With nothing switched on there is nothing to update.
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOfferFrom({ missing: [], changed: [
      { id: 'as33-18-gf', differences: ['Vne'], items: [{ key: 'vne', group: 'Vne', title: 'VNE', rows: [{ name: 'VNE (TAS)', yours: { t: 'kt', v: 150 }, wsg: { t: 'kt', v: 155 } }] }] }] }));
    await page.click('.fh-wsg-toggle');
    await page.locator('.fh-wsg-pick').locator('..').click();
    expect(await page.locator('.fh-wsg-update-one').isDisabled()).toBe(true);
    await page.locator('.fh-wsg-pick').locator('..').click();
    expect(await page.locator('.fh-wsg-update-one').isDisabled()).toBe(false);
    expect(await page.locator('.fh-wsg-update-one').textContent()).toBe('Update');
    await page.close();
  });

  it('keeps the update on offer and says what to change when the chosen differences do not fit together', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    await page.evaluate(() => {
      let n = 0;
      (window as any).flapHappyBridge = { on() {}, invoke: async (c: string, ids?: string[]) => {
        if (c !== 'wsg:update') return undefined;
        n++;
        return n === 1
          ? { updated: [], rejected: [{ id: 'as33-18-gf', problems: ['T4 69.6 kt must be above T3 (No ballast) 75 kt'] }] }
          : { updated: ids ?? [], rejected: [] };
      } };
    });
    await page.click('.fh-cog');
    await page.waitForSelector('.fh-wsgoffer', { state: 'attached' });
    await page.evaluate(() => (window as any).__flapHappy.app.setWsgOfferFrom({ missing: [], changed: [
      { id: 'as33-18-gf', differences: ['transition speeds'], items: [
        { key: 'speed:3:no', group: 'transition speeds', title: 'Transition 3', rows: [{ name: 'No ballast', yours: { t: 'kt', v: 59.4 }, wsg: { t: 'kt', v: 75 } }] }] },
      { id: 'js3-18-md', differences: ['Vne'] }] }));
    expect(await page.locator('.fh-wsg-problem').count()).toBe(0);
    await page.click('.fh-wsg-update-one >> nth=0');
    await page.waitForSelector('.fh-wsg-problem');
    // Still on offer, with the reason, and nothing was applied.
    expect(await page.locator('.fh-wsg-update-one').count()).toBe(2);
    const msg = await page.locator('.fh-wsg-problem').textContent();
    expect(msg).toContain('Not updated');
    expect(msg).toContain('must be above');
    // A later update that works clears the message.
    await page.click('.fh-wsg-update-one >> nth=0');
    await page.waitForFunction(() => !document.querySelector('.fh-wsg-problem'));
    expect(await page.locator('.fh-wsg-update-one').count()).toBe(1);
    await page.close();
  });

  it('an opened file whose name is already in the folder asks for another name; bad files are rejected', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    const good = exportProfileJson(makeProfile(3, { id: 'as33-18-gf' }));
    await page.evaluate((t) => (window as any).__flapHappy.app.importText(t, 'friend.flaphappy.json'), good);
    await page.waitForSelector('.fh-settings .fh-rename');
    expect(await page.$eval('.fh-settings .fh-importbox', (e) => e.textContent)).toContain('A profile for "as33-18-gf" already exists');
    expect(await page.inputValue('.fh-settings .fh-rename')).toBe('as33-18-gf-2');
    expect((await page.evaluate(async () => (await (window as any).__flapHappy.app.store.list()).length))).toBe(11);
    // Another taken name is refused, and nothing is stored.
    await page.fill('.fh-settings .fh-rename', 'l13-tc');
    await page.click('.fh-settings .fh-rename-go');
    expect(await page.textContent('.fh-settings .fh-rename-problem')).toContain('already exists too');
    expect((await page.evaluate(async () => (await (window as any).__flapHappy.app.store.list()).length))).toBe(11);
    // Cancel leaves everything as it was.
    await page.click('.fh-settings .fh-discard');
    expect(await page.locator('.fh-settings .fh-importbox').count()).toBe(0);
    expect((await page.evaluate(async () => (await (window as any).__flapHappy.app.store.list()).length))).toBe(11);
    // A free name saves the file as a new profile and opens it.
    await page.evaluate((t) => (window as any).__flapHappy.app.importText(t, 'friend.flaphappy.json'), good);
    await page.waitForSelector('.fh-settings .fh-rename');
    await page.fill('.fh-settings .fh-rename', 'Friend AS33');
    await page.click('.fh-settings .fh-rename-go');
    await page.waitForFunction(() => (document.querySelector('.fh-settings .fh-profilename') as HTMLSelectElement | null)?.value === 'friend-as33');
    const ids = await page.evaluate(async () => (await (window as any).__flapHappy.app.store.list()).map((m: { id: string }) => m.id));
    expect(ids).toContain('friend-as33');
    expect(ids).toHaveLength(12);
    expect(await page.locator('.fh-settings .fh-importbox').count()).toBe(0);

    const bad = JSON.parse(good);
    bad.transitions.pop();
    await page.evaluate((t) => (window as any).__flapHappy.app.importText(t, 'broken.json'), JSON.stringify(bad));
    await page.waitForSelector('.fh-settings .fh-importbox.bad');
    expect(await page.$eval('.fh-settings .fh-importbox.bad', (e) => e.textContent)).toContain('transitions');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-editor-import-error.png`, fullPage: true });
    await page.close();
  });

  it('advanced settings apply to the live profile', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1400 });
    await page.click('.fh-cog');
    await page.click('.fh-advanced summary');
    await page.fill('.fh-advanced input >> nth=0', '400');
    await page.click('.fh-settings .fh-save');
    await page.waitForFunction(() => document.querySelector('.fh-settings .fh-savestate')!.textContent === 'Saved and applied');
    expect(await page.evaluate(() => (window as any).__flapHappy.app.profile.marker_smoothing_ms)).toBe(400);
    await page.close();
  });

  it('demo mode toggle and window settings are available in the editor', async () => {
    const page = await env.newPage('?seed=demo', { width: 1100, height: 1000 });
    await page.click('.fh-cog');
    await page.click('.fh-appbox summary');
    expect(await page.$eval('.fh-appbox', (e) => e.textContent)).toContain('Demo mode');
    await page.screenshot({ path: `${SHOT_DIR}/flaphappy-editor-top.png` });
    await page.close();
  });
});

it('fits focused one-decimal IAS fields and suffixes without horizontal overflow',async()=>{
  const page=await env.newPage('?seed=demo',{width:820,height:900});
  await page.click('.fh-cog'); await page.click('.fh-options-details > summary'); await page.click('.fh-profile-details > summary');
  const input=page.locator('[data-path="transitions[2].no_ballast_kt"]');
  const check=async(value:string,unit:string)=>{
    await input.focus();await input.fill(value);
    const measured=await input.evaluate((el:HTMLInputElement)=>{
      const style=getComputedStyle(el),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')!;
      ctx.font=style.font;
      return {text:ctx.measureText(el.value).width,space:Math.min(el.clientWidth,el.getBoundingClientRect().width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth)),suffix:el.nextElementSibling?.textContent,overflow:document.documentElement.scrollWidth>innerWidth};
    });
    expect(measured.suffix).toBe(unit);expect(measured.space).toBeGreaterThan(measured.text+3);expect(measured.overflow).toBe(false);
  };
  await page.getByRole('button',{name:'kt',exact:true}).first().click();await check('101.8','kt');
  await page.getByRole('button',{name:'km/h',exact:true}).click();await check('188.6','km/h');
  await page.setViewportSize({width:480,height:850});await check('188.6','km/h');
  await page.close();
});


it('does not create a dirty profile from numerically unchanged or reverted displayed values', async () => {
  const page = await env.newPage('?seed=demo',{width:1100,height:1200});
  await page.click('.fh-cog'); await page.click('.fh-options-details > summary'); await page.click('.fh-profile-details > summary');
  const field=page.locator('[data-path="transitions[2].no_ballast_kt"]');
  const stall=page.locator('[data-path="vs_min.no_ballast_kt"]');
  const vne=page.locator('[data-path="vne"]');
  const weight=page.locator('[data-path="weight_kg.light"]');
  const save=page.locator('.fh-settings .fh-save');
  const isClean=async()=>{
    expect(await save.isDisabled()).toBe(true);
    expect(await page.evaluate(()=>(window as any).__flapHappy.app.unsaved)).toBeNull();
  };
  await field.waitFor();
  const initial=await page.evaluate(()=>(window as any).__flapHappy.app.profile);
  const selectUnit=async(name:string)=>page.getByRole('button',{name,exact:true}).first().click();
  for (const unit of ['kt','km/h','mph']) {
    await selectUnit(unit);
    for (const control of [field,stall,vne,weight]) {
      await control.focus(); const original=await control.inputValue();
      await control.fill(Number(original).toFixed(1)); await isClean();
      await control.fill(''); expect(await page.evaluate(()=>(window as any).__flapHappy.app.unsaved)).not.toBeNull();
      await control.fill(original); await isClean();
      await control.fill(String(Number(original)+3)); expect(await save.isEnabled()).toBe(true);
      await control.fill(original); await isClean();
    }
  }
  await selectUnit('kt');
  await field.focus(); const originalKt=await field.inputValue();
  await field.fill(String(Number(originalKt)+2));
  await selectUnit('km/h');
  await field.focus(); await field.fill(String(Math.round(initial.transitions[2].no_ballast_kt*1.852*10)/10));
  await isClean();
  await selectUnit('kt'); await field.fill(String(Number(originalKt)+2));
  await page.click('.fh-back'); await page.click('.fh-cog');
  // Reopen only if needed: independent disclosure persistence may restore these as open.
  for (const section of ['.fh-options-details', '.fh-profile-details']) {
    const closed = page.locator(section + ':not([open]) > summary');
    if (await closed.count()) await closed.click();
  }
  await field.focus(); await field.fill(originalKt); await isClean();
  await page.getByRole('button',{name:'lb',exact:true}).click();
  const pounds=await weight.inputValue(); await weight.fill(''); await weight.fill(pounds); await isClean();
  expect(await page.evaluate(()=>(window as any).__flapHappy.app.profile)).toEqual(initial);
  await page.close();
});

describe('settings editor: aircraft titles in the Profile section', () => {
  it('lists the titles in a dropdown with an x on each and an add row, and marks the profile unsaved', async () => {
    const page = await env.newPage('?seed=none', { width: 1100, height: 1500 });
    await page.waitForSelector('.fh-settings');
    await page.evaluate(async (p) => {
      const a = (window as any).__flapHappy.app;
      await a.store.save(p);
      await a.refreshMetas();
      await a.activate(p.id, true);
      a.closeSettings();
      a.openSettings();
    }, createBlankProfile('titled'));
    await page.click('.fh-profile-details > summary');
    const shown = () => page.$eval('.fh-settings .fh-titlebtn', (e) => e.textContent);
    const items = () => page.$$eval('.fh-settings .fh-title-item span', (o) => o.map((x) => x.textContent));
    expect(await shown()).toBe('None');
    expect(await page.isVisible('.fh-settings .fh-title-input')).toBe(false); // the list starts closed
    // The old field in Advanced is gone.
    expect(await page.$('.fh-settings .fh-advanced .fh-wide[placeholder="e.g. AS 33"]')).toBeNull();

    await page.click('.fh-settings .fh-titlebtn');
    await page.fill('.fh-settings .fh-title-input', 'Diana2');
    await page.click('.fh-settings .fh-title-add');
    await page.fill('.fh-settings .fh-title-input', '  AS 33 Me (18m) ');
    await page.press('.fh-settings .fh-title-input', 'Enter');
    await page.fill('.fh-settings .fh-title-input', 'as 33 me (18M)'); // a duplicate, ignoring case
    await page.click('.fh-settings .fh-title-add');
    expect(await items()).toEqual(['AS 33 Me (18m)', 'Diana2']); // alphabetical, whatever order they were added in
    expect(await shown()).toBe('AS 33 Me (18m), Diana2');
    expect(await page.isVisible('.fh-settings .fh-title-input')).toBe(true); // still open after editing
    expect(await saveState(page)).toBe('Unsaved');

    // Clicking anywhere else closes the list, and the dropdown floats over the content below it.
    await page.click('.fh-settings .fh-profilename');
    expect(await page.isVisible('.fh-settings .fh-title-input')).toBe(false);
    const below = await page.$eval('.fh-settings .fh-table', (e) => e.getBoundingClientRect().top);
    await page.click('.fh-settings .fh-titlebtn');
    expect(await page.isVisible('.fh-settings .fh-title-input')).toBe(true);
    expect(await page.$eval('.fh-settings .fh-table', (e) => e.getBoundingClientRect().top)).toBe(below);
    await page.click('.fh-settings button[aria-label="Remove AS 33 Me (18m)"]');
    expect(await items()).toEqual(['Diana2']);
    await page.keyboard.press('Escape');
    expect(await page.isVisible('.fh-settings .fh-title-input')).toBe(false);
    await page.click('.fh-settings .fh-save');
    await page.waitForFunction(() => document.querySelector('.fh-settings .fh-savestate')?.textContent !== 'Unsaved');
    const stored = await page.evaluate(async () => (await (window as any).__flapHappy.app.store.load('titled')).match.title_contains);
    expect(stored).toEqual(['Diana2']);
    await page.close();
  });
});

import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { chromePath } from './browser-env';

it('opens the self-contained guide offline and supports responsive touch hotspots', async () => {
  const browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
  try {
    const context=await browser.newContext({viewport:{width:414,height:800},hasTouch:true,offline:true});
    const page=await context.newPage();
    const external:string[]=[];
    page.on('request',request=>{if(/^https?:/.test(request.url()))external.push(request.url());});
    await page.goto(pathToFileURL(path.resolve(__dirname,'../../docs/user-guide/FlapHappy-user-guide.html')).href);
    const images=page.locator('.image-surface img');
    expect(await images.count()).toBe(15);
    expect(await images.evaluateAll(els=>els.every(el=>(el as HTMLImageElement).naturalWidth>0))).toBe(true);
    const a=page.locator('[data-image="01-ribbon.png"] [data-label="Actual flap"]');
    await a.tap();
    const tip=page.locator('#guide-tip');
    expect(await tip.innerText()).toContain('Actual flap');
    expect(await tip.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;})).toBe(true);
    await a.tap();
    await tip.waitFor({state:'hidden'});
    const check=await page.locator('.hotspot').evaluateAll(buttons=>buttons.every(button=>{
      const r=button.getBoundingClientRect(), image=button.parentElement!.querySelector('img')!.getBoundingClientRect();
      return r.width>0&&r.height>0&&r.left>=image.left-1&&r.top>=image.top-1&&r.right<=image.right+1&&r.bottom<=image.bottom+1;
    }));
    expect(check).toBe(true);
    expect(external).toEqual([]);
    await context.close();
  } finally { await browser.close(); }
});

it('keeps keyboard tooltip visible when Tab scrolls the next hotspot into view', async () => {
  const browser=await chromium.launch({executablePath:chromePath(),args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:900,height:340},offline:true});
    await page.goto(pathToFileURL(path.resolve(__dirname,'../../docs/user-guide/FlapHappy-user-guide.html')).href);
    const previous=page.locator('[data-image="10-main-window.png"] .hotspot').last();
    const next=page.locator('[data-image="01-ribbon.png"] .hotspot').first();
    const tip=page.locator('#guide-tip');
    await previous.focus();
    await page.waitForFunction(()=>document.activeElement?.matches('[data-image="10-main-window.png"] .hotspot'));
    const before=await page.evaluate(()=>scrollY);
    expect(await next.evaluate(el=>el.getBoundingClientRect().top>innerHeight)).toBe(true);
    await page.keyboard.press('Tab');
    await page.waitForFunction(y=>scrollY!==y,before);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(await next.evaluate(el=>document.activeElement===el)).toBe(true);
    expect(await tip.isVisible()).toBe(true);
    expect(await tip.locator('strong').innerText()).toBe(await next.getAttribute('data-label'));
    expect(await tip.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;})).toBe(true);
    await page.keyboard.press('Escape');
    expect(await tip.isVisible()).toBe(false);
    await page.evaluate(()=>scrollBy(0,5));
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(await tip.isVisible()).toBe(false);
  } finally { await browser.close(); }
});

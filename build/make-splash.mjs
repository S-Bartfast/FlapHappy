// Generates the portable EXE's startup splash (a 24-bit BMP, which electron-builder requires) from
// ui/logo.png and the shared About wording, so no bitmap is committed. Run: node build/make-splash.mjs
// Run under plain Node it launches Electron on this same file, which renders the page and writes the BMP.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import * as electron from 'electron';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build', '.generated', 'startup-splash.bmp');
const W = 680, H = 292;

if (!process.versions.electron) {
  mkdirSync(dirname(out), { recursive: true });
  const r = spawnSync(electron.default, ['--no-sandbox', fileURLToPath(import.meta.url)], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0 || r.error) throw new Error('Could not render the startup splash' + (r.error ? ': ' + r.error.message : ' (exit ' + r.status + ')'));
  console.log('Wrote', out);
} else {
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.disableHardwareAcceleration();

  async function render() {
  // The wording lives in a TypeScript module shared with the About screen.
  const bundled = await build({ entryPoints: [join(root, 'core/about-text.ts')], bundle: true, write: false, format: 'esm', logLevel: 'silent' });
  const { ABOUT } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  // Layout matches the original hand-made splash pixel for pixel; each line is placed absolutely.
  // The tagline is broken before "for"; as in the original, the second line is a little smaller, and no line ends in a full stop.
  const tagline = '<span class="g1">' + esc(ABOUT.tagline).replace(/\.$/, '').replace(' for ', '</span><br><span class="g2">for ') + '</span>';
  const html = `<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#0b0e13;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
    body{position:relative}
    .frame{position:absolute;left:0;top:0;right:0;bottom:5px;border:2px solid #394452;border-bottom:0}
    .bar{position:absolute;left:0;right:0;bottom:0;height:5px;background:#4383c6}
    img{position:absolute;left:24px;top:36px;width:220px;height:220px}
    div.l{position:absolute;left:262px;margin:0;white-space:nowrap;line-height:1}
    .l.h{top:51px;left:260px;font-size:42.1px;font-weight:700;color:#f2f5f9}
    .l.g{top:102px;font-size:19.8px;line-height:27px;color:#b9c7da}
    .g2{font-size:19px}
    .g1{position:relative;left:1px;top:1px}
    .l.a{top:178px;font-size:18px;color:#e0e7f0}
    .l.m{top:206px;font-size:15.9px;color:#9aabc1}
    .l.s{top:249px;left:263px;font-size:22px;font-weight:700;color:#72b6f7}
  </style><div class="frame"></div><div class="bar"></div>
  <img src="${pathToFileURL(join(root, 'ui/logo.png')).href}">
  <div class="l h">${esc(ABOUT.name)}</div><div class="l g">${tagline}</div>
  <div class="l a">${esc(ABOUT.authors.replace(/\.$/, ''))}</div><div class="l m">${esc(ABOUT.profilesPrefix + ABOUT.profilesLink)}</div>
  <div class="l s">Starting ${esc(ABOUT.name)}…</div>`;

  const win = new BrowserWindow({ show: false, width: W, height: H, useContentSize: true, frame: false, webPreferences: { offscreen: false } });
  const page = join(dirname(out), 'startup-splash.html');
  writeFileSync(page, html);
  await win.loadFile(page);
  rmSync(page, { force: true });
  await win.webContents.executeJavaScript('document.images[0].decode()');
  await new Promise((r) => setTimeout(r, 200));
  let image = await win.webContents.capturePage();
  if (image.getSize().width !== W || image.getSize().height !== H) image = image.resize({ width: W, height: H, quality: 'best' });

  // Encode as a bottom-up 24-bit BMP (the toBitmap() pixels are BGRA).
  const px = image.toBitmap(), stride = (W * 3 + 3) & ~3, size = 54 + stride * H, bmp = Buffer.alloc(size);
  bmp.write('BM'); bmp.writeUInt32LE(size, 2); bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(W, 18); bmp.writeInt32LE(H, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * H, 34); bmp.writeInt32LE(3780, 38); bmp.writeInt32LE(3780, 42);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = ((H - 1 - y) * W + x) * 4, d = 54 + y * stride + x * 3;
    bmp[d] = px[s]; bmp[d + 1] = px[s + 1]; bmp[d + 2] = px[s + 2];
  }
  writeFileSync(out, bmp);
  }
  // No top-level await here: Electron holds 'ready' back until an ES-module entry has finished loading.
  app.whenReady().then(render).then(() => app.quit(), (e) => { console.error(e && e.stack ? e.stack : JSON.stringify(e, Object.getOwnPropertyNames(Object(e)))); app.exit(1); });
}

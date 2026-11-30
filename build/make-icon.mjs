// Build build/icon.ico from PNGs in build/.icon-tmp (see make-icon.ps1). Run: node build/make-icon.mjs
import { writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pngToIco from 'png-to-ico';

const build = dirname(fileURLToPath(import.meta.url));
const tmp = join(build, '.icon-tmp');
const out = join(build, 'icon.ico');
const paths = readdirSync(tmp)
  .filter((n) => /^icon-\d+\.png$/.test(n))
  .map((n) => join(tmp, n))
  .sort((a, b) => {
    const na = Number(a.match(/icon-(\d+)/)[1]);
    const nb = Number(b.match(/icon-(\d+)/)[1]);
    return na - nb;
  });
writeFileSync(out, await pngToIco(paths));
rmSync(tmp, { recursive: true, force: true });
console.log('Wrote', out, '(' + paths.length, 'sizes)');
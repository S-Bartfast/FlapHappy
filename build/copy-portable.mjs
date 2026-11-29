import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePortableLaunchers } from './portable-launchers.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const name = 'FlapHappy-Portable.exe';
const args = process.argv.slice(2);
const option = flag => {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : args[i + 1];
};
const output = resolve(option('--out') ?? join(root, 'release'));
const from = resolve(option('--from') ?? (args.includes('--in-place') ? join(output, name) : join(root, '..', 'FlapHappy-pack', name)));
const to = join(output, name);
if (!statSync(from).isFile()) throw new Error('Portable executable is not a file: ' + from);
mkdirSync(dirname(to), { recursive: true });
if (from !== to) copyFileSync(from, to);
writePortableLaunchers(output);
console.log('Portable exe and two launchers: ' + output);

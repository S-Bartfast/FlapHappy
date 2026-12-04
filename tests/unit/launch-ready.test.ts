import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchReporter } from '../../app-electron/launch-ready';
import { parseCli } from '../../app-electron/cli';

describe('portable startup handshake', () => {
  it('requires a valid launch token in a precreated directory; never reuses an acknowledgment', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-launch-'));
    try {
      const token = '123-456-789';
      const dir = path.join(temp, 'FlapHappyLaunch', token);
      fs.mkdirSync(dir, { recursive: true });
      expect(parseCli(['--launcher-token='+token]).launcherToken).toBe(token);
      expect(parseCli(['--launcher-token=../elsewhere']).launcherToken).toBeNull();
      expect(launchReporter('../elsewhere',temp).enabled).toBe(false);
      const first = launchReporter(token,temp);
      expect(first.report('ready','ready')).toBe(true);
      expect(fs.readFileSync(path.join(dir,'ready.txt'),'utf8')).toBe('ready\r\n');
      expect(first.report('error','late')).toBe(false);
      expect(launchReporter(token,temp).report('error','stale')).toBe(false);
      expect(launchReporter('1-2-3',temp).report('ready','no directory')).toBe(false);
      expect(fs.existsSync(path.join(temp,'FlapHappyLaunch','1-2-3'))).toBe(false);
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
  });
  it('stages the stable portable name and exactly the two confirmed mode scripts', () => {
    const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fh-package-'));
    try {
      const exe=path.join(temp,'test-portable.exe');
      const out=path.join(temp,'output');
      fs.writeFileSync(exe,'fixture');
      const script=fileURLToPath(new URL('../../build/copy-portable.mjs',import.meta.url));
      execFileSync(process.execPath,[script,'--from',exe,'--out',out]);
      expect(fs.readdirSync(out).sort()).toEqual(['FlapHappy-Portable.exe','Start Demo.cmd','Start Live.cmd']);
      expect(fs.readFileSync(path.join(out,'FlapHappy-Portable.exe'),'utf8')).toBe('fixture');
      for(const [mode,source] of [['Demo','simulated'],['Live','simconnect']]) {
        const contents=fs.readFileSync(path.join(out,'Start '+mode+'.cmd'),'utf8');
        expect(contents).toContain('%* --source='+source+' --launcher-token=%token%');
        expect(contents).toContain('ready.txt');
        expect(contents).toContain('error.txt');
        expect(contents).toContain('pause');
        expect(contents).not.toMatch(/PowerShell|wscript|cscript|PreviewData/i);
      }
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
  });
});

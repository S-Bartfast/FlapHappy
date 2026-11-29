import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** One acknowledgment for one portable launcher, independent of the profile library. */
export function launchReporter(token: string | null, tempDir = os.tmpdir()) {
  const enabled = !!token && /^\d{1,5}-\d{1,5}-\d{1,5}$/.test(token);
  let reported = false;
  const report = (status: 'ready' | 'error', message: string): boolean => {
    if (!enabled || reported) return false;
    try {
      const root = path.join(tempDir, 'FlapHappyLaunch');
      const dir = path.join(root, token!);
      if (!fs.existsSync(root) || !fs.existsSync(dir)) return false;
      // These must be directories newly created by the launcher, not a path
      // provided by an arbitrary argument or a link substituted for a directory.
      const rootStat = fs.lstatSync(root);
      const dirStat = fs.lstatSync(dir);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink() ||
          !dirStat.isDirectory() || dirStat.isSymbolicLink() ||
          path.dirname(fs.realpathSync(root)) !== fs.realpathSync(tempDir) ||
          path.dirname(fs.realpathSync(dir)) !== fs.realpathSync(root)) return false;
      if (fs.existsSync(path.join(dir, 'ready.txt')) || fs.existsSync(path.join(dir, 'error.txt'))) return false;
      const file = path.join(dir, status + '.txt');
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, message + '\r\n', { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(tmp, file);
      reported = true;
      return true;
    } catch (e) {
      console.error('Could not acknowledge launcher startup', e);
      return false;
    }
  };
  return { enabled, report, get reported() { return reported; } };
}

import * as fs from 'fs';
import * as path from 'path';
import type { ProfileStore, SaveOptions } from '../../core/sim';
import type { Profile, ProfileMeta, Settings } from '../../core/types';
import { exportProfileJson, normalizeProfile, sanitizeId } from '../../core/profile';
import { defaultSettings, normalizeSettings } from '../../core/settings';
import { validateProfile } from '../../core/validate';
import { presetById } from '../../profiles';

/** Write to a temp file, keep one `.bak` of the previous version, then rename over the target. */
export function atomicWrite(file: string, text: string): void {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, file + '.bak');
    } catch {
      // A failed backup must not block saving.
    }
  }
  fs.renameSync(tmp, file);
}

/**
 * Profile library: one `<id>.json` per profile in `<root>/profiles`, plus `<root>/settings.json`.
 * Plain JSON, human-editable and copyable between machines. No Electron dependency, so it is unit-tested.
 */
export class FileProfileStore implements ProfileStore {
  readonly profilesDir: string;
  readonly settingsFile: string;
  private settings: Settings | null = null;

  constructor(public readonly root: string) {
    this.profilesDir = path.join(root, 'profiles');
    this.settingsFile = path.join(root, 'settings.json');
    fs.mkdirSync(this.profilesDir, { recursive: true });
  }

  private fileFor(id: string): string {
    const safe = sanitizeId(id);
    if (!safe) throw new Error('Invalid profile id');
    return path.join(this.profilesDir, safe + '.json');
  }

  async list(): Promise<ProfileMeta[]> {
    const out: ProfileMeta[] = [];
    for (const name of fs.readdirSync(this.profilesDir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      try {
        const parsed = normalizeProfile(JSON.parse(fs.readFileSync(path.join(this.profilesDir, name), 'utf8')));
        if (!parsed.profile) throw new Error(parsed.errors.join('; '));
        const p = parsed.profile;
        out.push({
          id,
          filename: name,
          incomplete: !validateProfile(p).ok,
          match: p.match.title_contains.slice(),
          source: p.source,
        });
      } catch (e) {
        out.push({ id, filename: name, incomplete: true, match: [], source: 'user', error: e instanceof Error ? e.message : String(e) });
      }
    }
    out.sort((a, b) => a.filename.localeCompare(b.filename));
    return out;
  }

  async load(id: string): Promise<Profile> {
    const text = fs.readFileSync(this.fileFor(id), 'utf8');
    const r = normalizeProfile(JSON.parse(text));
    if (!r.profile) throw new Error(r.errors.join('; '));
    r.profile.id = sanitizeId(id);
    return r.profile;
  }

  async save(p: Profile, opts?: SaveOptions): Promise<void> {
    const file = this.fileFor(p.id);
    if (opts?.seedPreset) {
      const preset = presetById(p.id);
      if (!preset) throw new Error('Unknown built-in profile');
      // Exclusive create: even an existing malformed or concurrently created
      // pilot-owned file must never be replaced by a preset.
      try {
        fs.writeFileSync(file, preset.fileJson, { encoding: 'utf8', flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      return;
    }
    atomicWrite(file, exportProfileJson(p));
  }

  /**
   * Adds profiles whose id is not already in the folder and returns the ids added.
   * Exclusive create: an existing file, even a malformed one, is never touched.
   */
  addMissing(profiles: { id: string; fileJson: string }[]): string[] {
    const added: string[] = [];
    for (const p of profiles) {
      try {
        fs.writeFileSync(this.fileFor(p.id), p.fileJson, { encoding: 'utf8', flag: 'wx' });
        added.push(p.id);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    return added;
  }

  /**
   * Keeps a copy of a profile as its own profile, `<id>.bak.<YYYYMMDD-HHMMSS>.json` (local time), and
   * returns the new profile id, or null if there is no such file. It is an ordinary `.json` file so it
   * shows in the profile list and in Open. The copy has its own id, so opening it gives the backup rather
   * than the current profile, and no aircraft titles, so it never takes over automatic selection.
   * Unlike the single `.bak` every save rewrites, these are never overwritten.
   */
  backupWithDate(id: string, now: Date = new Date()): string | null {
    const file = this.fileFor(id);
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf8');
    const p = (n: number) => String(n).padStart(2, '0');
    const stamp = now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds());
    for (let n = 1; ; n++) {
      const stem = sanitizeId(id) + '.bak.' + stamp + (n > 1 ? '-' + n : '');
      let out = text;
      try {
        const raw = JSON.parse(text);
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          raw.id = stem;
          raw.match = { ...(raw.match && typeof raw.match === 'object' ? raw.match : {}), title_contains: [] };
          raw.notes = 'Backup of "' + sanitizeId(id) + '" made before updating it from We Sim Glide.' + (typeof raw.notes === 'string' && raw.notes ? ' ' + raw.notes : '');
          out = JSON.stringify(raw, null, 2) + '\n';
        }
      } catch { /* an unreadable file is copied as it is */ }
      try {
        fs.writeFileSync(this.fileFor(stem), out, { encoding: 'utf8', flag: 'wx' });
        return stem;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  async remove(id: string): Promise<void> {
    const f = this.fileFor(id);
    if (fs.existsSync(f)) fs.renameSync(f, f + '.deleted.bak');
  }

  async getSettings(): Promise<Settings> {
    if (!this.settings) {
      try {
        this.settings = normalizeSettings(JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')));
      } catch {
        this.settings = defaultSettings();
      }
    }
    return JSON.parse(JSON.stringify(this.settings)) as Settings;
  }

  /** Replaces settings while keeping main-process-owned window bounds. */
  async setSettings(s: Settings): Promise<void> {
    const cur = await this.getSettings();
    const next = normalizeSettings(s);
    next.window = cur.window;
    next.main_window = cur.main_window;
    this.settings = next;
    this.flushSettings();
  }

  setWindowBounds(b: Settings['window']): void {
    const cur = this.settings ?? normalizeSettings(null);
    this.settings = { ...cur, window: b };
    this.flushSettings();
  }

  setMainWindowBounds(b: Settings['main_window']): void {
    const cur = this.settings ?? normalizeSettings(null);
    this.settings = { ...cur, main_window: b };
    this.flushSettings();
  }

  private flushSettings(): void {
    if (this.settings) atomicWrite(this.settingsFile, JSON.stringify(this.settings, null, 2) + '\n');
  }
}

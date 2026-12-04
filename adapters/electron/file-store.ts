import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import type { ProfileStore, SaveOptions } from '../../core/sim';
import type { Profile, ProfileMeta, Settings } from '../../core/types';
import { cloneProfile, exportProfileJson, normalizeProfile, sanitizeId } from '../../core/profile';
import { defaultSettings, normalizeSettings } from '../../core/settings';
import { validateProfile } from '../../core/validate';
import { PRESETS, presetById, type Preset } from '../../profiles';
import { nativeDataEqual } from './wsg-defaults';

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
  // The network defaults exist only for this run. Never use a previous download
  // when offline and never write into the pilot's profile directory on refresh.
  private currentDefaults = new Map<string, Preset>();

  applyWsgDefaults(defaults: Preset[]): boolean {
    const next = new Map(defaults.filter(p => {
      const bundled = presetById(p.id);
      return !bundled || !nativeDataEqual(bundled.fileJson, p.fileJson);
    }).map(p => [p.id, p]));
    const changed = next.size !== this.currentDefaults.size ||
      [...next].some(([id, p]) => !this.currentDefaults.has(id) ||
        !nativeDataEqual(this.currentDefaults.get(id)!.fileJson, p.fileJson));
    if (changed) this.currentDefaults = next;
    return changed;
  }

  private officialDefault(id: string, text?: string): Preset | undefined {
    const current = this.currentDefaults.get(id);
    const bundled = presetById(id);
    if (text === undefined) return current;
    if (!bundled) return undefined;
    const file = this.fileFor(id);
    // The original exact #32 seed is identifiable by its entire JSON, including
    // provenance. A receipt records only its hash, not downloaded profile data,
    // so a later app release can ship newer defaults without misclassifying an
    // untouched older seed. Any difference or an explicit save remains local.
    try {
      const digest = this.seedReceipt(text);
      if (fs.existsSync(file + '.wsg-origin')) {
        if (fs.readFileSync(file + '.wsg-origin', 'utf8') === digest) return current ?? bundled;
        return undefined;
      }
      if (!fs.existsSync(file + '.bak') && digest === this.seedReceipt(bundled.fileJson))
        return current ?? bundled;
    } catch { /* invalid local file remains visible as such */ }
    return undefined;
  }

  private seedReceipt(text: string): string {
    return 'seed:' + createHash('sha256').update(JSON.stringify(JSON.parse(text))).digest('hex');
  }

  /** Record ownership only for exact, previously untouched shipped seeds. */
  registerBundledSeedReceipts(): void {
    for (const bundled of PRESETS) {
      const file = this.fileFor(bundled.id);
      try {
        if (fs.existsSync(file + '.wsg-origin') || fs.existsSync(file + '.bak')) continue;
        const digest = this.seedReceipt(fs.readFileSync(file, 'utf8'));
        if (digest === this.seedReceipt(bundled.fileJson))
          fs.writeFileSync(file + '.wsg-origin', digest, { encoding: 'utf8', flag: 'wx' });
      } catch { /* missing, invalid or unwritable metadata must not block startup */ }
    }
  }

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
        const text = fs.readFileSync(path.join(this.profilesDir, name), 'utf8');
        const official = this.officialDefault(id, text);
        const parsed = official ? null : normalizeProfile(JSON.parse(text));
        const p = official?.profile ?? parsed?.profile;
        if (!p) throw new Error(parsed?.errors.join('; ') || 'Invalid profile');
        out.push({
          id,
          filename: name,
          incomplete: !validateProfile(p).ok,
          match: p.match.title_contains.slice(),
          source: official ? 'preset' : 'user',
        });
      } catch (e) {
        out.push({ id, filename: name, incomplete: true, match: [], source: 'user', error: e instanceof Error ? e.message : String(e) });
      }
    }
    for (const p of this.currentDefaults.values()) {
      if (!out.some(m => m.id === p.id))
        out.push({ id: p.id, filename: p.id + '.json', incomplete: false, match: p.profile.match.title_contains.slice(), source: 'preset', sessionOnly: true });
    }
    out.sort((a, b) => a.filename.localeCompare(b.filename));
    return out;
  }

  async load(id: string): Promise<Profile> {
    const file = this.fileFor(id);
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const official = this.officialDefault(id);
        if (official) return cloneProfile(official.profile);
      }
      throw error;
    }
    const official = this.officialDefault(id, text);
    if (official) return cloneProfile(official.profile);
    const r = normalizeProfile(JSON.parse(text));
    if (!r.profile) throw new Error(r.errors.join('; '));
    r.profile.id = sanitizeId(id);
    r.profile.source = 'user';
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
        return;
      }
      // A successful exclusive creation proves this file is the newly shipped
      // seed even if an older ownership receipt was left behind.
      try {
        const origin = file + '.wsg-origin';
        const digest = this.seedReceipt(preset.fileJson);
        if (!fs.existsSync(origin)) fs.writeFileSync(origin, digest, { encoding: 'utf8', flag: 'wx' });
        else if (/^(custom|seed:[a-f0-9]{64})$/.test(fs.readFileSync(origin, 'utf8'))) atomicWrite(origin, digest);
      } catch { /* leave unknown metadata alone; the exact file remains intact */ }
      return;
    }
    // An ordinary Save is an explicit customization, even if all numbers
    // happen to equal the original snapshot. No naming or second profile ID.
    if (presetById(p.id)) atomicWrite(file + '.wsg-origin', 'custom');
    atomicWrite(file, exportProfileJson({ ...p, source: 'user' }));
  }

  async remove(id: string): Promise<void> {
    const f = this.fileFor(id);
    if (fs.existsSync(f)) fs.renameSync(f, f + '.deleted.bak');
    if (fs.existsSync(f + '.wsg-origin')) fs.renameSync(f + '.wsg-origin', f + '.wsg-origin.deleted.bak');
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

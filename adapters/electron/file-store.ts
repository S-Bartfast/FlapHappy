import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import type { ProfileStore, SaveOptions } from '../../core/sim';
import type { Profile, ProfileMeta, Settings } from '../../core/types';
import { exportProfileJson, normalizeProfile, sanitizeId } from '../../core/profile';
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
  private readonly officialDir: string;
  private settings: Settings | null = null;
  // Official defaults are native profile files, not a second library.
  // Only matching ownership receipts or exact untouched shipped seeds
  // permit updates. Interrupted operations fail closed.
  applyWsgDefaults(defaults: Preset[]): boolean {
    let changed = false;
    for (const preset of defaults) {
      const file = this.fileFor(preset.id);
      try {
        // Keep the official reference even if the canonical profile is
        // customized. This directory is never enumerated as a profile library.
        if (this.saveOfficialReference(preset.id, preset.fileJson)) changed = true;
        let previous: string | undefined;
        try { previous = fs.readFileSync(file, 'utf8'); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (previous === undefined) {
          if (!this.createPresetFile(file, preset.fileJson)) continue;
        } else {
          if (!this.isOfficial(preset.id, previous) || nativeDataEqual(previous, preset.fileJson)) continue;
          const tmp = file + '.' + randomUUID() + '.tmp';
          try {
            fs.writeFileSync(tmp, preset.fileJson, { encoding: 'utf8', flag: 'wx' });
            // Recheck after staging, immediately before replacing.
            if (fs.readFileSync(file, 'utf8') !== previous || !this.isOfficial(preset.id, previous)) continue;
            fs.copyFileSync(file, file + '.bak');
            if (fs.readFileSync(file, 'utf8') !== previous) continue;
            fs.renameSync(tmp, file);
          } finally {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
          }
        }
        changed = true;
        // Publish ownership after the data. If interrupted between the two,
        // preserve the file rather than assuming uncertain ownership.
        atomicWrite(file + '.wsg-origin', this.seedReceipt(preset.fileJson));
      } catch (error) {
        console.warn('WSG profile refresh skipped:', preset.id, error instanceof Error ? error.message : error);
      }
    }
    return changed;
  }

  private officialFile(id: string): string {
    return path.join(this.officialDir, path.basename(this.fileFor(id)));
  }

  private saveOfficialReference(id: string, text: string): boolean {
    const file = this.officialFile(id);
    fs.mkdirSync(this.officialDir, { recursive: true });
    if (fs.existsSync(file)) {
      try {
        const existing = fs.readFileSync(file, 'utf8');
        if (fs.readFileSync(file + '.wsg-origin', 'utf8') === this.seedReceipt(existing) &&
            nativeDataEqual(existing, text)) return false;
      } catch { /* refresh an invalid or unverified managed reference only */ }
      atomicWrite(file, text);
    } else if (!this.createPresetFile(file, text)) return false;
    atomicWrite(file + '.wsg-origin', this.seedReceipt(text));
    return true;
  }

  private referenceFor(id: string): string | undefined {
    try {
      const file = this.officialFile(id);
      const text = fs.readFileSync(file, 'utf8');
      if (fs.readFileSync(file + '.wsg-origin', 'utf8') !== this.seedReceipt(text)) throw Error('Unverified reference');
      const raw = JSON.parse(text);
      const profile = normalizeProfile(raw).profile;
      if (raw.id === id && profile && validateProfile(profile).ok) return text;
    } catch { /* no usable fetched reference */ }
    return presetById(id)?.fileJson;
  }

  async resetToOfficial(id: string): Promise<boolean> {
    const file = this.fileFor(id);
    const reference = this.referenceFor(id);
    if (!reference || !fs.existsSync(file)) return false;
    const text = fs.readFileSync(file, 'utf8');
    if (this.isOfficial(id, text)) return false;
    // Save a recoverable copy, then publish the native default. Never treat
    // a failed backup or failed replacement as a successful reset.
    fs.copyFileSync(file, file + '.custom.bak');
    if (fs.readFileSync(file, 'utf8') !== text) return false;
    atomicWrite(file, reference);
    atomicWrite(file + '.wsg-origin', this.seedReceipt(reference));
    return true;
  }

  private createPresetFile(file: string, text: string): boolean {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
      // Publish a complete file exclusively without clobbering an existing ID.
      try { fs.linkSync(tmp, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
      }
      return true;
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }

  private isOfficial(id: string, text: string): boolean {
    const file = this.fileFor(id);
    try {
      if (!fs.lstatSync(file).isFile()) return false;
      const digest = this.seedReceipt(text);
      if (fs.existsSync(file + '.wsg-origin'))
        return fs.lstatSync(file + '.wsg-origin').isFile() &&
          fs.readFileSync(file + '.wsg-origin', 'utf8') === digest;
      const bundled = presetById(id);
      return !!bundled && !fs.existsSync(file + '.bak') && digest === this.seedReceipt(bundled.fileJson);
    } catch { return false; }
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
    this.officialDir = path.join(root, 'wsg-official');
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
        const official = this.isOfficial(id, text);
        const parsed = normalizeProfile(JSON.parse(text));
        const p = parsed.profile;
        if (!p) throw new Error(parsed.errors.join('; ') || 'Invalid profile');
        out.push({
          id,
          filename: name,
          incomplete: !validateProfile(p).ok,
          match: p.match.title_contains.slice(),
          source: official ? 'preset' : 'user',
          ...(!official && this.referenceFor(id) ? { hasOfficialDefault: true as const } : {}),
        });
      } catch (e) {
        out.push({ id, filename: name, incomplete: true, match: [], source: 'user', error: e instanceof Error ? e.message : String(e) });
      }
    }
    out.sort((a, b) => a.filename.localeCompare(b.filename));
    return out;
  }

  async load(id: string): Promise<Profile> {
    const file = this.fileFor(id);
    const text = fs.readFileSync(file, 'utf8');
    const r = normalizeProfile(JSON.parse(text));
    if (!r.profile) throw new Error(r.errors.join('; '));
    r.profile.id = sanitizeId(id);
    r.profile.source = this.isOfficial(id, text) ? 'preset' : 'user';
    return r.profile;
  }

  async save(p: Profile, opts?: SaveOptions): Promise<void> {
    const file = this.fileFor(p.id);
    if (opts?.seedPreset) {
      const preset = presetById(p.id);
      if (!preset) throw new Error('Unknown built-in profile');
      // Exclusive create: even an existing malformed or concurrently created
      // pilot-owned file must never be replaced by a preset.
      try { fs.writeFileSync(file, preset.fileJson, { encoding: 'utf8', flag: 'wx' }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; return; }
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
    if (opts?.importIfUnowned && !fs.existsSync(file)) {
      if (this.createPresetFile(file, exportProfileJson({ ...p, source: 'user' }))) {
        if (presetById(p.id) || fs.existsSync(file + '.wsg-origin')) atomicWrite(file + '.wsg-origin', 'custom');
      }
      return;
    }
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const official = this.isOfficial(p.id, text);
      if (opts?.importIfUnowned && !official) return;
      if (official) {
        const original = normalizeProfile(JSON.parse(text)).profile;
        // Compare both through the same working-profile conversion. Opening
        // and saving an unchanged profile cannot round or detach its file.
        if (original && exportProfileJson({ ...original, source: 'user' }) ===
            exportProfileJson({ ...p, source: 'user' })) return;
        // Retain the exact official bytes before converting to a customization.
        // A newer managed reference (if available) remains authoritative.
        if (!fs.existsSync(this.officialFile(p.id))) this.saveOfficialReference(p.id, text);
      }
    }
    // A meaningful edit can customize any canonical ID. Record that choice
    // first so a failed write cannot accidentally assert official ownership.
    if (presetById(p.id) || fs.existsSync(file + '.wsg-origin'))
      atomicWrite(file + '.wsg-origin', 'custom');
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

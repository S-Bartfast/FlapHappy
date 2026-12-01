import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'node:crypto';
import type { ProfileStore, SaveOptions } from '../../core/sim';
import type { Profile, ProfileMeta, Settings } from '../../core/types';
import { exportProfileJson, normalizeProfile, sanitizeId } from '../../core/profile';
import { defaultSettings, normalizeSettings } from '../../core/settings';
import { validateProfile } from '../../core/validate';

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
          ...(p.wsgReference?.customized?{wsgCustomization:p.wsgReference.variantKey}:{}),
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
    const file=this.fileFor(p.id);
    if(!opts?.createOnly){atomicWrite(file,exportProfileJson(p));return;}
    // The exclusive copy also protects a file created outside the app
    // between listing names and saving the new profile.
    const temporary=file+'.'+randomUUID()+'.new.tmp';
    fs.writeFileSync(temporary,exportProfileJson(p),{encoding:'utf8',flag:'wx'});
    try{fs.copyFileSync(temporary,file,fs.constants.COPYFILE_EXCL);}
    finally{fs.unlinkSync(temporary);}
  }

  async remove(id: string): Promise<void> {
    const f = this.fileFor(id);
    if (!fs.existsSync(f)) return;
    let archive=f+'.deleted.bak';
    for(let n=1;fs.existsSync(archive);n++)archive=f+'.deleted.'+n+'.bak';
    fs.renameSync(f,archive);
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

import type { Profile, ProfileMeta, Settings } from './types';

/** Always normalised: knots and fractions 0..1. */
export interface SimSample {
  connected: boolean;
  inFlight: boolean;
  iasKt: number | null;
  /** Optional true airspeed, knots (AIRSPEED TRUE); missing in older recordings. */
  tasKt?: number | null;
  /** Optional ambient density, kg/m³ (AMBIENT DENSITY). */
  airDensityKgM3?: number | null;
  /** True only for a held complete sample during confirmed simulator pause. */
  pauseSnapshot?: true;
  /** Distinguishes successive live flights, including reloads of the same aircraft. */
  flightEpoch?: number;
  /** Actual loaded aircraft weight in kilograms. Null when unavailable. */
  totalWeightKg: number | null;
  /** Height above the ground, in feet. `PLANE ALT ABOVE GROUND`. */
  aglFt: number | null;
  /** Ambient wind speed, in knots. `AMBIENT WIND VELOCITY`. */
  windKt: number | null;
  onGround: boolean | null;
  flapIndex: number | null;
  flapCount: number | null;
  /** 0..1 */
  flapPercent: number | null;
  lvar: number | null;
  aircraftTitle: string | null;
  /** Timestamp in ms. */
  t: number;
}

export function emptySample(t = 0): SimSample {
  return {
    connected: false,
    inFlight: false,
    iasKt: null,
    tasKt: null,
    airDensityKgM3: null,
    totalWeightKg: null,
    aglFt: null,
    windKt: null,
    onGround: null,
    flapIndex: null,
    flapCount: null,
    flapPercent: null,
    lvar: null,
    aircraftTitle: null,
    t,
  };
}

export interface DataSource {
  kind: string;
  start(cb: (s: SimSample) => void): void;
  stop(): void;
  /** Optional: profile-named L: variable to read alongside the standard set. */
  setLvarName?(name: string | null): void;
}

export interface SaveOptions {
  /** Informational only; the store recomputes it when listing. */
  incomplete?: boolean;
  /** Main-process startup only: create an absent built-in from its original JSON. */
  seedPreset?: boolean;
  /** Import may replace an official default, never an existing local profile. */
  importIfUnowned?: boolean;
}

export interface ProfileStore {
  list(): Promise<ProfileMeta[]>;
  load(id: string): Promise<Profile>;
  save(p: Profile, opts?: SaveOptions): Promise<void>;
  remove(id: string): Promise<void>;
  resetToOfficial?(id: string): Promise<boolean>;
  getSettings(): Promise<Settings>;
  setSettings(s: Settings): Promise<void>;
}

export interface HostCapabilities {
  files: boolean;
  alwaysOnTop: boolean;
  textCopy: boolean;
  opacity: boolean;
  compact: boolean;
  openFolder: boolean;
}

export interface HostInfo {
  /** Data source requested at startup by the shell (`--source=`). */
  source: 'simconnect' | 'simulated' | 'replay';
  /** Show the dev control panel. */
  dev: boolean;
  /** Electron control window; telemetry and optional ribbon are hosted by the main process. */
  mainWindow?: boolean;
  panelAvailable?: boolean;
  version: string;
  platform: string;
}

export interface Host {
  capabilities: HostCapabilities;
  info(): Promise<HostInfo>;
  openJson(): Promise<string | null>;
  saveJson(name: string, text: string): Promise<boolean>;
  setAlwaysOnTop(on: boolean): void;
  setOpacity(opacity: number): void;
  setCompact(on: boolean): void;
  openProfilesFolder(): void;
  /** Opens a fixed project page in the default browser. Only known targets are accepted. */
  openLink?(target: 'project' | 'issues' | 'wsg'): void;
  copyText?(text: string): Promise<boolean>;
  quit(): void;
  panelStatus?(choice: import('./panel-install').PanelDestination): Promise<import('./panel-install').PanelInstallStatus>;
  browsePanelParent?(): Promise<string | null>;
  setPanelInstalled?(choice: import('./panel-install').PanelDestination, enabled: boolean): Promise<import('./panel-install').PanelInstallResult>;
  updatePanel?(choice: import('./panel-install').PanelDestination): Promise<import('./panel-install').PanelInstallResult>;
  setExternalPanel?(on: boolean): Promise<boolean>;
  getExternalPanel?(): Promise<boolean>;
}

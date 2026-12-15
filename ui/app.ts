import type { DisplayPreferences, DisplayUnitOverrides, SpeedUnit, WindUnit } from '../core/units';
import type { DataSource, Host, HostInfo, ProfileStore, SimSample } from '../core/sim';
import type { ActiveSession } from '../core/cockpit';
import type { Profile, ProfileMeta, Settings, ValidationResult } from '../core/types';
import { validateProfile } from '../core/validate';
import { CurrentFlapResolver, type CurrentFlap } from '../core/flapmap';
import { STALE_MS, buildDisplayModel, deriveLink, PauseDisplay, type DisplayModel } from '../core/display-model';
import { canSaveWeightMode, interpolationFraction, liveWeight, profileForWeightMode, usesManualBallast, validWeightAnchors, weightModeForProfile, type WeightMode } from '../core/weight';
import { initialBallast, type BallastState } from '../core/ballast';
import { selectProfileId } from '../core/select';
import type { WsgDifference, WsgValue } from '../core/wsg';
import { AGL_AVERAGE_MS, RollingAverage, effectiveBoundaries, smoothStep } from '../core/scale';
import { clamp01, cloneProfile, exportProfileJson, parseProfileJson, profileLabel, rebaseNativeSpeeds } from '../core/profile';
import { defaultSettings } from '../core/settings';
import { SimulatedSource } from '../adapters/simulated/simulated-source';
import { PRESETS } from '../profiles';
import { clear, h, setText, toggleClass } from './dom';
import { StripView } from './strip';
import { WeightControl } from './slider';
import { SettingsView, type ImportDraft } from './settings';

export interface AppDeps {
  root: HTMLElement;
  store: ProfileStore;
  host: Host;
  info: HostInfo;
  /** Bridge-backed source (Electron); null in the plain browser harness. */
  realSource: DataSource | null;
  sim: SimulatedSource;
  compact: boolean;
  /** Mounts the dev control panel (simulated mode only). */
  mountDevPanel?: (container: HTMLElement, app: App) => () => void;
}

const SAVE_DEBOUNCE_MS = 500;

/** Profiles WeSimGlide offers: ones the folder lacks, and ones whose WSG-supplied data differs. */
export interface WsgOffer { missing: string[]; changed: { id: string; differences: string[]; items?: WsgDifference[] }[] }

const WSG_VALUE_KINDS = ['kt', 'kg', 'text'];

function cleanWsgValue(v: unknown): WsgValue | null {
  const r = v as { t?: unknown; v?: unknown } | null;
  if (!r || typeof r.t !== 'string' || WSG_VALUE_KINDS.indexOf(r.t) < 0) return null;
  if (r.v !== null && typeof r.v !== 'string' && typeof r.v !== 'number') return null;
  return { t: r.t as WsgValue['t'], v: r.v };
}

/** The differences the main process lists for one profile, keeping only well-formed entries. */
function cleanWsgItems(value: unknown): WsgDifference[] {
  const out: WsgDifference[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const r = raw as { key?: unknown; group?: unknown; title?: unknown; rows?: unknown };
    if (typeof r?.key !== 'string' || typeof r.title !== 'string' || !Array.isArray(r.rows)) continue;
    const rows: WsgDifference['rows'] = [];
    for (const row of r.rows) {
      const q = row as { name?: unknown; yours?: unknown; wsg?: unknown };
      const yours = cleanWsgValue(q?.yours);
      const wsg = cleanWsgValue(q?.wsg);
      if (typeof q?.name === 'string' && yours && wsg) rows.push({ name: q.name, yours, wsg });
    }
    out.push({ key: r.key, group: typeof r.group === 'string' ? r.group : '', title: r.title, rows });
  }
  return out;
}

export class App {
  settings: Settings = defaultSettings();
  launchUnits: DisplayUnitOverrides = {};
  get displayUnits(): DisplayPreferences {
    const { units, height, weight_unit, wind_unit } = this.settings;
    return { units, height, weight_unit, wind_unit, ...this.launchUnits };
  }
  metas: ProfileMeta[] = [];
  profile: Profile | null = null;
  validation: ValidationResult | null = null;
  ballast: BallastState = { f: 0, unconfirmed: true, restored: false };
  lastSample: SimSample | null = null;
  lastRx = 0;
  flap: CurrentFlap = { status: 'unknown', rowIndex: null, label: null, handleIndex: null, via: null };
  usingSim = false;
  lastModel: DisplayModel | null = null;
  onModel: (() => void) | null = null;

  private resolver = new CurrentFlapResolver();
  private pauseDisplay = new PauseDisplay();
  private smoothIas: number | null = null;
  private smoothTas: number | null = null;
  private smoothAgl: number | null = null;
  private readonly aglAverage = new RollingAverage(AGL_AVERAGE_MS);
  private avgAgl: number | null = null;
  private smoothAt = 0;
  private strip?: StripView;
  private slider?: WeightControl;
  private externalBtn: HTMLButtonElement | null = null;
  /** Slot under the main window's "Flap Happy" heading; Settings puts the in-sim panel button here. */
  panelToggleHost: HTMLElement | null = null;
  /** Status text in the main window's "In-sim panel" card, kept current by Settings. */
  panelStateEl: HTMLElement | null = null;
  private launchCheck: HTMLInputElement | null = null;
  private externalOpen = false;
  private displayView!: HTMLElement;
  private statusEl!: HTMLElement;
  private mainAircraftEl?: HTMLElement;
  private mainExternalState?: HTMLElement;
  private titleEl!: HTMLElement;
  private pinBtn: HTMLElement | null = null;
  private settingsView: SettingsView | null = null;
  private settingsHost!: HTMLElement;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveBtn: HTMLButtonElement | null = null;
  /** Profile edits that have not been written yet. The display keeps the last saved profile until Save. */
  unsaved: Profile | null = null;
  /** Original draft context survives closing the editor and aircraft changes. */
  unsavedOrigin: { profile: Profile; transitionsAligned: boolean } | null = null;
  /** In-memory editor intent; only the anchors are persisted in a profile file. */
  unsavedWeightMode: WeightMode = 'manual';
  private lastTitle: string | null = null;
  private manualPick = false;
  private sessionRevision = -1;
  private devHost?: HTMLElement;
  private stopDevScenario?: () => void;
  private pendingImport: ImportDraft | null = null;

  constructor(private deps: AppDeps) {}

  get host(): Host {
    return this.deps.host;
  }
  get store(): ProfileStore {
    return this.deps.store;
  }
  get sim(): SimulatedSource {
    return this.deps.sim;
  }
  get info(): HostInfo {
    return this.deps.info;
  }
  get compact(): boolean {
    return this.deps.compact;
  }

  async init(): Promise<void> {
    this.settings = await this.deps.store.getSettings();
    this.metas = await this.deps.store.list();
    if (!this.deps.info.mainWindow && this.deps.info.platform !== 'browser') {
      // New install: write each built-in once. An id that is already there is left alone.
      let added = false;
      for (let i = 0; i < PRESETS.length; i++) {
        const id = PRESETS[i].id;
        if (this.metas.some((m) => m.id === id)) continue;
        await this.deps.store.save({ ...PRESETS[i].profile, source: 'user' });
        added = true;
      }
      if (added) {
        this.metas = await this.deps.store.list();
        if (!this.settings.last_profile_id) {
          const preferred = this.metas.find((m) => m.id === 'as33-18-gf');
          if (preferred) {
            this.settings.last_profile_id = preferred.id;
            await this.deps.store.setSettings(this.settings);
          }
        }
      }
    }
    this.usingSim = this.deps.info.source === 'simulated' || this.settings.ui.demo_mode || !this.deps.realSource;
    this.buildUi();
    void this.refreshPanelUpdateIndicator();
    this.installDrop();

    const mainBridge = this.deps.info.mainWindow ? window.flapHappyBridge : undefined;
    if (mainBridge) {
      mainBridge.on('panel:session', value => this.receiveSession(value as ActiveSession));
      mainBridge.on('wsg:offer', value => this.setWsgOfferFrom(value));
      void mainBridge.invoke('wsg:pending').then(v => this.setWsgOfferFrom(v)).catch(() => undefined);
      this.receiveSession(await mainBridge.invoke('panel:getSession') as ActiveSession);
    } else {
      const id = selectProfileId(this.metas, this.settings, null);
      if (id) await this.activate(id, false);
      else this.renderAll();
    }

    this.startSource();
    this.applyHostSettings();
    const bridge = window.flapHappyBridge;
    if (this.deps.info.mainWindow && bridge) {
      bridge.on('host:externalPanel', value => { this.externalOpen = value === true; this.paintExternal(); });
      this.externalOpen = await this.host.getExternalPanel?.() ?? false;
      this.paintExternal();
    }
    setInterval(() => this.renderAll(), 500);
    // The main window always shows the settings page; the standalone panel opens it on demand.
    if (this.deps.info.mainWindow || !this.profile) this.openSettings();
  }

  /** What WeSimGlide has offered and the pilot has not yet accepted or declined. */
  wsgOffer: WsgOffer = { missing: [], changed: [] };

  /** Per profile id: why the last update was refused (the chosen differences do not fit together). */
  wsgProblems: Record<string, string[]> = {};

  setWsgOffer(missing: string[], changed: WsgOffer['changed'] = []): void {
    this.wsgOffer = { missing, changed };
    this.settingsView?.renderWsgOffer();
  }

  /** Adds the named offered profiles, or all of them, to the profile folder; they are fetched already but written only now. */
  async acceptWsgOffer(ids?: string[]): Promise<void> {
    const added = await window.flapHappyBridge?.invoke('wsg:add', ids) as string[] | undefined;
    this.wsgOffer = { ...this.wsgOffer, missing: ids ? this.wsgOffer.missing.filter(id => !ids.includes(id)) : [] };
    await this.refreshMetas();
    this.settingsView?.renderWsgOffer();
    if (added?.length) this.settingsView?.profilesChanged();
  }

  /**
   * Replaces the WSG-supplied data in the named profiles, or all differing ones, with WeSimGlide's.
   * `accepted` lists, per profile, the differences to take; a profile without an entry takes them all.
   */
  async updateFromWsg(ids?: string[], accepted?: Record<string, string[]>): Promise<void> {
    const bridge = window.flapHappyBridge;
    const reply = await bridge?.invoke('wsg:update', ids, accepted) as unknown;
    // The main process answers { updated, rejected }; a bare list of ids is also accepted.
    const body = (reply && typeof reply === 'object' && !Array.isArray(reply) ? reply : {}) as { updated?: unknown; rejected?: unknown };
    const strings = (x: unknown): string[] => Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [];
    const updated = Array.isArray(reply) ? strings(reply) : strings(body.updated);
    // Profiles left untouched because the chosen differences do not fit together, with what to fix.
    for (const id of updated) delete this.wsgProblems[id];
    for (const r of Array.isArray(body.rejected) ? body.rejected : []) {
      const o = r as { id?: unknown; problems?: unknown };
      if (typeof o?.id === 'string') this.wsgProblems[o.id] = strings(o.problems);
    }
    this.wsgOffer = { ...this.wsgOffer, changed: this.wsgOffer.changed.filter(c => updated.indexOf(c.id) < 0) };
    if (updated?.length && this.deps.info.mainWindow && bridge) this.receiveSession(await bridge.invoke('panel:getSession') as ActiveSession);
    await this.refreshMetas();
    this.settingsView?.renderWsgOffer();
    if (updated?.length) this.settingsView?.profilesChanged();
  }

  /** The same check as at startup. Resolves with how many profiles are new or differ, or an error message. */
  async checkWsgNow(): Promise<{ missing: number; changed: number; error: string | null }> {
    try {
      const r = await window.flapHappyBridge?.invoke('wsg:check') as { missing?: unknown; changed?: unknown; error?: unknown } | undefined;
      const error = typeof r?.error === 'string' ? r.error : null;
      if (error) return { missing: 0, changed: 0, error };
      const offer = await window.flapHappyBridge?.invoke('wsg:pending');
      this.setWsgOfferFrom(offer);
      return { missing: this.wsgOffer.missing.length, changed: this.wsgOffer.changed.length, error: null };
    } catch {
      return { missing: 0, changed: 0, error: 'Could not reach WeSimGlide' };
    }
  }

  /** Accepts the main process's offer payload, ignoring anything malformed. */
  setWsgOfferFrom(value: unknown): void {
    const v = (value && typeof value === 'object' ? value : {}) as { missing?: unknown; changed?: unknown };
    const missing = Array.isArray(v.missing) ? v.missing.filter((x): x is string => typeof x === 'string') : [];
    const changed: WsgOffer['changed'] = [];
    for (const c of Array.isArray(v.changed) ? v.changed : []) {
      const r = c as { id?: unknown; differences?: unknown; items?: unknown };
      if (typeof r?.id === 'string' && Array.isArray(r.differences))
        changed.push({ id: r.id, differences: r.differences.filter((x): x is string => typeof x === 'string'), items: cleanWsgItems(r.items) });
    }
    this.setWsgOffer(missing, changed);
  }

  async declineWsgOffer(): Promise<void> {
    this.wsgOffer = { missing: [], changed: [] };
    this.settingsView?.renderWsgOffer();
    await window.flapHappyBridge?.invoke('wsg:decline');
  }

  /** Whether the installed in-sim panel is older than the bundled one. */
  panelUpdatePending = false;

  setPanelUpdateIndicator(status: import('../core/panel-install').PanelInstallStatus): void {
    const pending=status.installed&&status.action==='Update';
    this.panelUpdatePending=pending;
    // The standalone window marks its cog; the main window shows the badge on the Update button itself.
    for(const el of this.deps.root.querySelectorAll<HTMLElement>('.fh-cog')) this.paintPanelUpdate(el);
  }
  paintPanelUpdate(el: HTMLElement): void {
    el.classList.toggle('fh-panel-update',this.panelUpdatePending);
    el.title=this.panelUpdatePending?'Settings — panel update available':'Settings';
  }
  async refreshPanelUpdateIndicator(): Promise<void> {
    try{const status=await this.host.panelStatus?.(this.settings.panel_destination);if(status)this.setPanelUpdateIndicator(status);}catch{/* no verified update */}
  }

  // ---------------------------------------------------------------- UI shell

  private buildUi(): void {
    const root = this.deps.root;
    clear(root);
    root.className = 'fh-root' + (this.deps.compact ? ' fh-compact' : '');

    if (!this.deps.info.mainWindow) {
      this.slider = new WeightControl((f) => this.setManualBallast(f, true));
      this.strip = new StripView({ weightRow: this.slider.el });
    }
    this.titleEl = h('div', { class: 'fh-title' }, 'Flap Happy');
    this.statusEl = h('div', { class: 'fh-status' });

    const iconBtn = (text: string, title: string, fn: () => void, cls = '') =>
      h('button', { class: 'fh-btn fh-icon ' + cls, type: 'button', title, 'aria-label': title, onclick: fn }, text);

    const caps = this.deps.host.capabilities;
    const buttons: HTMLElement[] = [];
    if (caps.alwaysOnTop && !this.deps.info.mainWindow) {
      this.pinBtn = iconBtn('PIN', 'Keep window on top', () => this.toggleAlwaysOnTop(), 'fh-pin');
      buttons.push(this.pinBtn);
    }
    this.saveBtn = h('button', { class: 'fh-btn fh-save', type: 'button', title: 'Save profile', disabled: true, onclick: () => void this.saveProfile() }, 'Save') as HTMLButtonElement;
    buttons.push(this.saveBtn);
    if (!this.deps.info.mainWindow) buttons.push(iconBtn('⚙', 'Settings', () => this.openSettings(), 'fh-cog'));
    if (this.deps.compact && caps.compact) buttons.push(iconBtn('\u00d7', 'Close', () => this.deps.host.quit(), 'fh-close'));

    const header = h('div', { class: 'fh-header' }, h('div', { class: 'fh-head-text' }, this.titleEl, this.statusEl), h('div', { class: 'fh-head-btns' }, ...buttons));
    if (this.deps.info.mainWindow) {
      this.externalBtn = h('button', { class: 'fh-btn fh-external-toggle', type: 'button', onclick: () => void this.toggleExternal() }, 'Show external panel') as HTMLButtonElement;
      this.launchCheck = h('input', { class: 'fh-external-launch', type: 'checkbox', checked: this.settings.ui.external_panel_on_launch,
        onchange: (e: Event) => { this.settings.ui.external_panel_on_launch = (e.target as HTMLInputElement).checked; this.persistSoon(); } }) as HTMLInputElement;
      this.mainAircraftEl = h('div', { class: 'fh-main-value' }, 'Waiting for aircraft');
      this.mainExternalState = h('div', { class: 'fh-main-value' }, 'Closed');
      const card = (label: string, ...children: HTMLElement[]) => h('section', { class: 'fh-main-card', 'aria-label': label },
        h('h2', null, label), ...children);
      this.panelStateEl = h('div', { class: 'fh-main-value fh-panel-state' }, this.deps.host.panelStatus ? 'Checking…' : 'Unavailable');
      this.panelToggleHost = h('div', { class: 'fh-main-panel-toggle' });
      const controls = h('div', { class: 'fh-main-controls' },
        h('div', { class: 'fh-main-heading' }, h('h1', null, 'Flap Happy'),
          this.host.openUserGuide ? h('button', { class: 'fh-btn fh-user-guide', type: 'button', onclick: () => this.host.openUserGuide?.() }, 'User guide') : null),
        h('div', { class: 'fh-main-grid' },
          card('Simulator connection', this.statusEl),
          card('Detected aircraft', this.mainAircraftEl),
          card('Active profile', this.titleEl, this.saveBtn),
          card('External panel', this.mainExternalState, this.externalBtn,
            h('label', { class: 'fh-check fh-main-launch' }, this.launchCheck, ' Open the external panel on launch')),
          card('In-sim panel', this.panelStateEl, this.panelToggleHost)),
        this.deps.info.panelAvailable ? null : h('p', { class: 'fh-hint' }, 'Panel feed unavailable. Check that another instance is not using the cockpit port.'));
      this.displayView = h('div', { class: 'fh-display fh-main-display' }, controls);
      this.paintExternal();
    } else {
      this.displayView = h('div', { class: 'fh-display' }, header, this.strip!.el);
    }
    this.settingsHost = h('div', { class: 'fh-settings-host' });
    root.appendChild(this.displayView);
    root.appendChild(this.settingsHost);
    this.updateDemoControls();
  }

  private updateDemoControls(): void {
    if (!this.deps.mountDevPanel) return;
    if (!this.usingSim) {
      if (this.devHost) this.devHost.hidden = true;
      this.stopDevScenario?.();
      return;
    }
    if (!this.devHost) {
      this.devHost = h('div', { class: 'fh-dev' });
      this.deps.root.appendChild(this.devHost);
      this.stopDevScenario = this.deps.mountDevPanel(this.devHost, this);
    }
    this.devHost.hidden = false;
  }

  private installDrop(): void {
    const stop = (e: Event) => {
      e.preventDefault();
    };
    document.addEventListener('dragover', stop);
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => this.importText(String(r.result), f.name);
      r.readAsText(f);
    });
  }

  importText(text: string, name: string): void {
    const parsed = parseProfileJson(text);
    if (!parsed.profile) {
      this.pendingImport = { name, profile: null, errors: parsed.errors, validation: null };
    } else {
      const p = parsed.profile;
      p.source = 'user';
      this.pendingImport = { name, profile: p, errors: [], validation: validateProfile(p) };
    }
    this.openSettings();
    if (this.settingsView) this.settingsView.setImport(this.pendingImport);
  }

  consumeImport(): ImportDraft | null {
    const p = this.pendingImport;
    this.pendingImport = null;
    return p;
  }

  // ------------------------------------------------------------- Data source

  private startSource(): void {
    const d = this.deps;
    d.sim.stop();
    if (d.realSource) d.realSource.stop();
    this.resolver.reset();
    this.smoothIas = this.smoothTas = null;
    this.smoothAgl = this.avgAgl = null;
    this.aglAverage.reset();
    this.lastSample = null;
    this.pauseDisplay.reset();
    if (d.info.mainWindow && d.realSource) {
      d.realSource.start((s) => this.onSample(s));
      if (this.usingSim) d.sim.start(() => {}); // synthetic control updates only; the session emits samples
    } else if (this.usingSim) {
      this.syncSimToProfile();
      d.sim.start((s) => this.onSample(s));
    } else if (d.realSource) {
      d.realSource.start((s) => this.onSample(s));
      d.realSource.setLvarName?.(this.profile ? this.profile.current_flap.lvar_name : null);
    }
  }

  setDemoMode(on: boolean): void {
    this.settings.ui.demo_mode = on;
    this.usingSim = on || this.deps.info.source === 'simulated' || !this.deps.realSource;
    this.updateDemoControls();
    this.startSource();
    this.persistSoon();
    this.renderAll();
  }

  /** Keep the simulated L var consistent with the active profile. The flap count stays at the sim's own setting. */
  syncSimToProfile(): void {
    const p = this.profile;
    const sim = this.deps.sim;
    if (!p) return;
    sim.setLvarName(p.current_flap.lvar_name);
  }

  private onSample(s: SimSample): void {
    const now = Date.now();
    const oldCount = this.liveCount();
    this.lastSample = s;
    if (this.deps.info.mainWindow && this.profile && oldCount !== this.liveCount()) {
      this.validation = validateProfile(this.profile, {liveHandleCount: this.liveCount()});
    }
    this.lastRx = this.deps.info.source === 'replay' && !this.usingSim ? now : s.t;
    if (s.connected && s.aircraftTitle && s.aircraftTitle !== this.lastTitle) {
      this.lastTitle = s.aircraftTitle;
      if (!this.deps.info.mainWindow) void this.autoSelectForTitle(s.aircraftTitle);
    }
    if (s.connected && s.inFlight && this.profile && !s.pauseSnapshot) {
      const dt = this.smoothAt ? now - this.smoothAt : 0;
      const tau = this.profile.marker_smoothing_ms;
      if (s.iasKt !== null) this.smoothIas = smoothStep(this.smoothIas, s.iasKt, dt, tau);
      else this.smoothIas = null;
      const tasNow = s.tasKt;
      this.smoothTas = typeof tasNow === 'number' && isFinite(tasNow) ? smoothStep(this.smoothTas, tasNow, dt, tau) : null;
      if (s.aglFt !== null && isFinite(s.aglFt)) {
        if (dt > STALE_MS) this.aglAverage.reset();
        this.aglAverage.add(now, s.aglFt);
        this.avgAgl = this.aglAverage.value(now);
        this.smoothAgl = this.avgAgl === null ? null : smoothStep(this.smoothAgl, this.avgAgl, dt, tau);
      } else {
        this.aglAverage.reset();
        this.avgAgl = this.smoothAgl = null;
      }
      this.smoothAt = now;
    } else {
      this.smoothIas = this.smoothTas = null;
      this.smoothAgl = this.avgAgl = null;
      this.aglAverage.reset();
      this.smoothAt = 0;
    }
    this.renderAll();
  }

  private async autoSelectForTitle(title: string): Promise<void> {
    if (this.settingsView) return;
    const id = selectProfileId(this.metas, this.settings, title);
    if (!id) {
      // A title nothing claims has no profile, as in PanelRuntime.refresh; never keep the previous aircraft's.
      if (this.profile) this.clearActiveProfile();
      return;
    }
    if ((!this.profile || this.profile.id !== id) && (!this.manualPick || this.settings.active_by_title[title])) {
      await this.activate(id, false);
    }
  }

  /** No profile is active: the aircraft in the simulator has none. */
  private clearActiveProfile(): void {
    this.profile = null;
    this.validation = null;
    this.resolver.reset();
    this.smoothIas = this.smoothAgl = this.avgAgl = null;
    this.aglAverage.reset();
    this.smoothAt = 0;
    this.renderAll();
  }

  // ---------------------------------------------------------------- Profiles

  private receiveSession(session: ActiveSession | null): void {
    if (!session || session.revision < this.sessionRevision) return;
    this.sessionRevision = session.revision;
    const inherited = session.launchUnits ?? {};
    if (JSON.stringify(inherited) !== JSON.stringify(this.launchUnits)) {
      this.launchUnits = { ...inherited };
      this.settingsView?.launchUnitsChanged();
    }
    const changed = this.profile?.id !== session.profile?.id;
    this.profile = session.profile;
    this.validation = this.profile ? validateProfile(this.profile, { liveHandleCount: this.liveCount() }) : null;
    // Never dispose or replace a user's draft when the active aircraft changes.
    if (changed) {
      this.resolver.reset();
      this.smoothIas = this.smoothTas = this.smoothAgl = this.avgAgl = null;
      this.aglAverage.reset();
      this.smoothAt = 0;
      this.syncSimToProfile();
    }
    if (this.profile) {
      this.settings.last_profile_id = this.profile.id;
      if (usesManualBallast(this.profile)) this.settings.ballast_by_profile[this.profile.id] = session.ballast;
    }
    this.ballast = { f: session.ballast, unconfirmed: false, restored: false };
    this.renderAll();
  }

  async refreshMetas(): Promise<void> {
    this.metas = await this.deps.store.list();
  }

  /** Make a stored profile the active one. `manual` remembers the choice for the current aircraft title. */
  async activate(id: string, manual: boolean): Promise<void> {
    if (this.deps.info.mainWindow && window.flapHappyBridge) {
      const session = await window.flapHappyBridge.invoke('panel:selectProfile', id, manual) as ActiveSession;
      this.receiveSession(session);
      if (session?.profile?.id === id) this.setUnsaved(null);
      return;
    }
    let p: Profile;
    try {
      p = await this.deps.store.load(id);
    } catch {
      return;
    }
    if (manual) {
      this.manualPick = true;
      if (this.lastTitle) this.settings.active_by_title[this.lastTitle] = id;
    }
    this.settings.last_profile_id = id;
    this.setUnsaved(null);
    this.setActiveProfile(p, true);
    if (this.deps.info.mainWindow) await this.persistNow();
    else this.persistSoon();
  }

  /** Remember an edited profile until Save. Passing null clears the unsaved copy. */
  setUnsaved(p: Profile | null, weightMode = weightModeForProfile(p), origin: typeof this.unsavedOrigin = this.unsavedOrigin): void {
    this.unsaved = p ? cloneProfile(p) : null;
    this.unsavedOrigin = p && origin ? { profile: cloneProfile(origin.profile), transitionsAligned: origin.transitionsAligned } : null;
    this.unsavedWeightMode = p ? weightMode : 'manual';
    this.paintSaveButton();
  }

  private paintSaveButton(): void {
    if (!this.saveBtn) return;
    const dirty = this.unsaved !== null;
    this.saveBtn.disabled = !dirty || !canSaveWeightMode(this.unsaved, this.unsavedWeightMode);
    toggleClass(this.saveBtn, 'dirty', dirty);
  }

  /**
   * Write a profile and apply it when it is valid. Uses the unsaved draft when no profile is passed.
   * Returns whether the display switched to the saved profile.
   */
  async saveProfile(p?: Profile, weightMode = p ? weightModeForProfile(p) : this.unsavedWeightMode): Promise<boolean> {
    const draft = p ?? this.unsaved;
    if (!draft || !canSaveWeightMode(draft, weightMode)) return false;
    const d = rebaseNativeSpeeds(cloneProfile(profileForWeightMode(draft, weightMode)));
    await this.deps.store.save(d);
    await this.refreshMetas();
    if (this.deps.info.mainWindow && window.flapHappyBridge) {
      // Saving an old aircraft's draft writes that file, not a new assignment
      // for whichever aircraft is live now. The session reloads its own profile.
      this.receiveSession(await window.flapHappyBridge.invoke('panel:getSession') as ActiveSession);
      const did = this.profile?.id === d.id && validateProfile(d, {liveHandleCount: this.liveCount()}).ok;
      this.setUnsaved(null);
      return did;
    }
    const did = this.setActiveProfile(cloneProfile(d), false);
    this.settings.last_profile_id = d.id;
    if (this.deps.info.mainWindow) await this.persistNow();
    else this.persistSoon();
    this.setUnsaved(null);
    return did;
  }

  /** Apply a profile to the live display. Invalid drafts do not replace a valid profile of the same id. */
  setActiveProfile(p: Profile, restoreBallast: boolean): boolean {
    const v = validateProfile(p, { liveHandleCount: this.liveCount() });
    const prevValid = this.profile && this.validation && this.validation.ok;
    if (!v.ok && prevValid && this.profile && this.profile.id === p.id) return false;
    const changed = !this.profile || this.profile.id !== p.id || usesManualBallast(this.profile) !== usesManualBallast(p);
    this.profile = p;
    this.validation = v;
    if (changed || restoreBallast) this.ballast = initialBallast(p, this.settings.ballast_by_profile[p.id]);
    this.resolver.reset();
    this.syncSimToProfile();
    if (this.deps.realSource && !this.usingSim) this.deps.realSource.setLvarName?.(p.current_flap.lvar_name);
    this.renderAll();
    return true;
  }

  liveCount(): number | null {
    const s = this.lastSample;
    return s && s.connected && s.flapCount !== null && s.flapCount > 0 ? s.flapCount : null;
  }

  setSpeedUnit(unit: SpeedUnit): void {
    if (this.launchUnits.units !== undefined) return;
    this.settings.units = unit;
    this.persistSoon();
    this.renderAll();
  }

  setWeightUnit(unit: 'kg' | 'lb'): void {
    if (this.launchUnits.weight_unit !== undefined) return;
    this.settings.weight_unit = unit;
    this.persistSoon();
    this.renderAll();
  }

  setHeightUnit(unit: 'ft' | 'm'): void {
    if (this.launchUnits.height !== undefined) return;
    this.settings.height = unit;
    this.persistSoon();
    this.renderAll();
  }

  setWindUnit(unit: WindUnit): void {
    if (this.launchUnits.wind_unit !== undefined) return;
    this.settings.wind_unit = unit;
    this.persistSoon();
    this.renderAll();
  }

  setManualBallast(f: number, touched: boolean): void {
    if (!usesManualBallast(this.profile) || !this.profile || !isFinite(f)) return;
    if (this.deps.info.mainWindow && window.flapHappyBridge) {
      void window.flapHappyBridge.invoke('panel:setBallast', this.profile.id, clamp01(f)).catch(e => console.error('Could not save panel ballast', e));
      return;
    }
    this.ballast = { f: clamp01(f), unconfirmed: touched ? false : this.ballast.unconfirmed, restored: touched ? false : this.ballast.restored };
    this.settings.ballast_by_profile[this.profile.id] = this.ballast.f;
    this.persistSoon();
    this.renderAll();
  }

  /** Demo scenarios may synthesize weight for an anchored profile; never affect live telemetry. */
  setBallast(f: number, touched: boolean): void {
    const p = this.profile;
    if (!p || !isFinite(f)) return;
    if (usesManualBallast(p)) { this.setManualBallast(f, touched); return; }
    if (!this.usingSim || !validWeightAnchors(p)) return;
    this.sim.controls.totalWeightKg = p.weight_kg.light! + Math.max(0, Math.min(1, f)) * (p.weight_kg.heavy! - p.weight_kg.light!);
    this.sim.tick(0);
  }

  currentBoundaries(): number[] | null {
    const w = liveWeight(this.profile, this.lastSample, deriveLink(this.lastSample, this.lastRx, Date.now()) === 'live');
    const fraction = interpolationFraction(this.profile, w, this.ballast.f);
    return this.profile && this.validation?.ok && fraction !== null ? effectiveBoundaries(this.profile, fraction) : null;
  }

  // ------------------------------------------------------------------ Window

  private toggleAlwaysOnTop(): void {
    this.settings.ui.always_on_top = !this.settings.ui.always_on_top;
    this.deps.host.setAlwaysOnTop(this.settings.ui.always_on_top);
    this.persistSoon();
    this.renderAll();
  }

  setOpacity(o: number): void {
    this.settings.ui.opacity = o;
    this.deps.host.setOpacity(o);
    this.persistSoon();
  }

  setZoom(z: number): void {
    this.settings.ui.zoom = z;
    this.persistSoon();
    this.renderAll();
  }

  setAlwaysOnTop(on: boolean): void {
    this.settings.ui.always_on_top = on;
    this.deps.host.setAlwaysOnTop(on);
    this.persistSoon();
    this.renderAll();
  }

  setShowBallast(on: boolean): void {
    this.settings.ui.show_ballast = on;
    this.persistSoon();
    this.renderAll();
  }

  setAutoHideExternal(on: boolean): void {
    this.settings.ui.auto_hide_external = on;
    this.persistSoon();
  }

  setShowAgl(on: boolean): void {
    this.settings.ui.show_agl = on;
    this.persistSoon();
    this.renderAll();
  }

  setShowAllFlapTransitions(on: boolean): void {
    this.settings.ui.show_all_flap_transitions = on;
    this.persistSoon();
    this.renderAll();
  }

  setGroupHiddenFlapLabels(on: boolean): void {
    this.settings.ui.group_hidden_flap_labels = on;
    if (this.deps.info.mainWindow && window.flapHappyBridge) {
      void window.flapHappyBridge.invoke('panel:setGroupHiddenFlapLabels', on)
        .catch(e => console.error('Could not save grouping preference', e));
    } else this.persistSoon();
    this.renderAll();
  }

  setSimpleFlap(on: boolean): void {
    this.settings.ui.simple_flap = on;
    this.persistSoon();
    this.renderAll();
  }

  setShowTransitions(on: boolean): void {
    this.settings.ui.show_transitions = on;
    this.persistSoon();
    this.renderAll();
  }

  setHighlightRecommended(on: boolean): void {
    this.settings.ui.highlight_recommended = on;
    this.persistSoon();
    this.renderAll();
  }

  /** Takes effect at the next launch: the catalogue is fetched only at startup. */
  setWsgDownloadOnStartup(on: boolean): void {
    this.settings.ui.wsg_download_on_startup = on;
    this.persistSoon();
  }

  setShowWind(on: boolean): void {
    this.settings.ui.show_wind = on;
    this.persistSoon();
    this.renderAll();
  }

  setShowTasExtension(on: boolean): void {
    this.settings.ui.show_tas_extension = on;
    this.persistSoon();
    this.renderAll();
  }

  setVneRibbonScale(scale: import('../core/types').VneRibbonScale): void {
    this.settings.ui.vne_ribbon_scale = scale === 'fixed' ? 'fixed' : 'dynamic';
    this.persistSoon();
    this.renderAll();
  }

  setBarShading(on: boolean): void {
    this.settings.ui.bar_shading = on;
    this.persistSoon();
    this.renderAll();
  }

  setAglEdge(key: 'bottom_m' | 'top_m' | 'low_m' | 'high_m', metres: number): void {
    if (!isFinite(metres)) return;
    this.settings.agl[key] = Math.max(0, Math.min(18288, Math.round(metres * 100) / 100));
    this.persistSoon();
    this.renderAll();
  }

  private applyHostSettings(): void {
    const u = this.settings.ui;
    if (this.deps.host.capabilities.alwaysOnTop && u.always_on_top) this.deps.host.setAlwaysOnTop(true);
    if (this.deps.host.capabilities.opacity && u.opacity < 1) this.deps.host.setOpacity(u.opacity);
  }

  // ---------------------------------------------------------------- Settings

  openSettings(): void {
    if (this.settingsView) return;
    this.settingsView = new SettingsView(this);
    clear(this.settingsHost);
    this.settingsHost.appendChild(this.settingsView.el);
    if (!this.deps.info.mainWindow) this.displayView.style.display = 'none';
    this.settingsHost.style.display = 'block';
    this.paintSaveVisibility();
    void this.settingsView.init();
  }

  closeSettings(): void {
    if (!this.settingsView) return;
    this.settingsView.dispose();
    this.settingsView = null;
    this.onModel = null;
    clear(this.settingsHost);
    this.settingsHost.style.display = 'none';
    this.displayView.style.display = 'block';
    this.paintSaveVisibility();
    if (this.deps.info.mainWindow) void window.flapHappyBridge?.invoke('store:flushSettings').catch(e => console.error('Could not save panel settings', e));
    else if (this.saveTimer) void this.persistNow().catch(e => console.error('Could not save settings', e));
    this.renderAll();
  }

  private paintSaveVisibility(): void {
    // The editor owns Save while open. The header still offers Save for a closed, retained draft.
    if (this.saveBtn) this.saveBtn.style.display = this.settingsOpen ? 'none' : '';
  }

  get settingsOpen(): boolean {
    return !!this.settingsView;
  }

  // -------------------------------------------------------------- Persisting

  persistSoon(): void {
    if (this.deps.info.mainWindow && window.flapHappyBridge) {
      // Publish display preferences now; only the main session debounces disk writes.
      // It can flush even when the renderer closes before the delay expires.
      void window.flapHappyBridge.invoke('store:setSettings', this.settings, false).catch(e => console.error('Could not save panel settings', e));
      return;
    }
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.persistNow(), SAVE_DEBOUNCE_MS);
  }

  async persistNow(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.deps.store.setSettings(this.settings);
  }

  // ---------------------------------------------------------------- Rendering

  buildModelFor(profile: Profile | null, validation: ValidationResult | null): DisplayModel {
    const now = Date.now();
    const link = deriveLink(this.lastSample, this.lastRx, now);
    const resolver = profile === this.profile ? this.resolver : new CurrentFlapResolver();
    const flap = profile
      ? resolver.resolve(profile, this.lastSample, now)
      : ({ status: 'unknown', rowIndex: null, label: null, handleIndex: null, via: null } as CurrentFlap);
    if (profile === this.profile) this.flap = flap;
    return buildDisplayModel({
      profile,
      validation,
      sample: this.lastSample,
      link,
      manualBallast: this.ballast.f,
      ias: this.smoothIas,
      tas: this.smoothTas,
      aglFt: this.smoothAgl,
      aglReadFt: this.avgAgl,
      flap,
      units: this.displayUnits.units,
      height: this.displayUnits.height,
      windUnit: this.displayUnits.wind_unit,
      agl: this.settings.agl,
      groupHiddenFlapLabels: this.settings.ui.group_hidden_flap_labels,
      showAllFlapTransitions: this.settings.ui.show_all_flap_transitions,
      vneRibbonScale: this.settings.ui.vne_ribbon_scale,
    });
  }

  renderAll(): void {
    if (!this.displayView) return;
    const model = this.pauseDisplay.render(this.lastSample, this.profile, this.buildModelFor(this.profile, this.validation));
    this.lastModel = model;
    this.slider?.render(this.profile, model.weight, this.ballast, this.displayUnits.weight_unit, model.frozen);
    this.strip?.render(model, { profile: this.profile, zoom: this.settings.ui.zoom, showBallast: this.settings.ui.show_ballast, showAgl: this.settings.ui.show_agl, simpleFlap: this.settings.ui.simple_flap, highlightRecommended: this.settings.ui.highlight_recommended, showTransitions: this.settings.ui.show_transitions, showWind: this.settings.ui.show_wind, showTas: this.settings.ui.show_tas_extension, barShading: this.settings.ui.bar_shading });
    setText(this.titleEl, this.profile ? profileLabel(this.profile.id) : 'Flap Happy');
    const bits: string[] = [];
    if (model.statusText) bits.push(model.statusText);
    else if (this.deps.info.mainWindow && model.link === 'live') bits.push('Connected');
    if (this.usingSim) bits.push('DEMO');
    if (model.mode === 'noflaps') bits.push('no flaps');
    setText(this.statusEl, bits.join('  |  '));
    if (this.mainAircraftEl) setText(this.mainAircraftEl, model.link === 'live' ? (this.lastSample?.aircraftTitle || 'Aircraft title unavailable') : 'Waiting for aircraft');
    if (this.mainAircraftEl && !this.profile) setText(this.titleEl, 'No active profile');
    toggleClass(this.statusEl, 'warn', model.link !== 'live');
    if (this.pinBtn) toggleClass(this.pinBtn, 'on', this.settings.ui.always_on_top);
    this.paintSaveButton();
    if (this.onModel) this.onModel();
  }

  private paintExternal(): void {
    if (!this.externalBtn) return;
    this.externalBtn.textContent = this.externalOpen ? 'Close external panel' : 'Show external panel';
    this.externalBtn.disabled = !this.deps.info.panelAvailable;
    this.externalBtn.classList.toggle('on', this.externalOpen);
    if (this.mainExternalState) setText(this.mainExternalState, !this.deps.info.panelAvailable ? 'Unavailable' : this.externalOpen ? 'Open' : 'Closed');
    this.externalBtn.setAttribute('aria-pressed', String(this.externalOpen));
  }

  private async toggleExternal(): Promise<void> {
    if (!this.externalBtn || !this.host.setExternalPanel) return;
    this.externalBtn.disabled = true;
    try { this.externalOpen = await this.host.setExternalPanel(!this.externalOpen); }
    catch (e) { console.error('Could not change external panel', e); }
    finally { this.paintExternal(); }
  }

  exportText(p: Profile): string {
    return exportProfileJson(p);
  }
}

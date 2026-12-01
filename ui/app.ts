import type { WsgCatalog } from '../core/wsg-catalog';
import type { DisplayPreferences, DisplayUnitOverrides, SpeedUnit, WindUnit } from '../core/units';
import type { DataSource, Host, HostInfo, ProfileStore, SimSample } from '../core/sim';
import type { ActiveSession } from '../core/cockpit';
import type { Profile, ProfileMeta, Settings, ValidationResult } from '../core/types';
import { validateProfile } from '../core/validate';
import { CurrentFlapResolver, type CurrentFlap } from '../core/flapmap';
import { STALE_MS, buildDisplayModel, deriveLink, type DisplayModel } from '../core/display-model';
import { canSaveWeightMode, interpolationFraction, liveWeight, profileForWeightMode, usesManualBallast, validWeightAnchors, weightModeForProfile, type WeightMode } from '../core/weight';
import { initialBallast, type BallastState } from '../core/ballast';
import { selectProfileId } from '../core/select';
import { AGL_AVERAGE_MS, RollingAverage, effectiveBoundaries, smoothStep } from '../core/scale';
import { clamp01, cloneProfile, exportProfileJson, parseProfileJson, profileLabel } from '../core/profile';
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
  mountDevPanel?: (container: HTMLElement, app: App) => void;
}

const SAVE_DEBOUNCE_MS = 500;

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
  private smoothIas: number | null = null;
  private smoothAgl: number | null = null;
  private readonly aglAverage = new RollingAverage(AGL_AVERAGE_MS);
  private avgAgl: number | null = null;
  private smoothAt = 0;
  private strip?: StripView;
  private slider?: WeightControl;
  private externalBtn: HTMLButtonElement | null = null;
  private settingsBtn: HTMLButtonElement | null = null;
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
  /** In-memory editor intent; only the anchors are persisted in a profile file. */
  unsavedWeightMode: WeightMode = 'manual';
  private lastTitle: string | null = null;
  private manualPick = false;
  private sessionRevision = -1;
  private sessionReady = false;
  private pendingImport: ImportDraft | null = null;
  private publishedCatalog:WsgCatalog|null=null;
  private profileControls?:HTMLElement;
  private profileSource?:ActiveSession['profileSource'];
  private profileMessage='';
  private profileControlsSignature='';
  onDemoProfileChanged?: (id:string,count:number,virtual:boolean)=>void;
  get wsgCatalog():WsgCatalog|null{return this.publishedCatalog;}
  wsgChoices(includeBundled=false):Array<{id:string;label:string}>{
    const fetched=new Set((this.publishedCatalog?.profiles??[]).map(p=>p.variantKey));
    const keys=new Set(fetched);
    if(includeBundled)for(const p of PRESETS)keys.add(p.label);
    for(const m of this.metas)if(m.wsgCustomization)keys.add(m.wsgCustomization);
    return Array.from(keys).sort().map(key=>({id:'WSG:'+key,label:key+
      (this.metas.some(m=>m.wsgCustomization===key)?' (Customized)':fetched.has(key)?' (WSG default)':' (Bundled default)')}));
  }
  async openWsgDraft(key:string,legacy=false,official=false):Promise<Profile|null>{return await window.flapHappyBridge?.invoke('panel:editWsgProfile',key,legacy,official) as Profile|null;}
  async saveWsgCustomization(draft:Profile,confirmedWeights:boolean,imported=false,replaceExisting=false):Promise<Profile>{
    if(!window.flapHappyBridge)throw Error('Published profile unavailable.');
    const p=await window.flapHappyBridge.invoke('panel:saveWsgCustomization',draft,confirmedWeights,imported,replaceExisting) as Profile;
    await this.refreshMetas();
    return p;
  }
  async resetWsgCustomization(key:string):Promise<void>{
    await window.flapHappyBridge?.invoke('panel:resetWsgCustomization',key);
    await this.refreshMetas();
  }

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
    this.buildUi();
    void this.refreshPanelUpdateIndicator();
    this.installDrop();

    const mainBridge = this.deps.info.mainWindow ? window.flapHappyBridge : undefined;
    if (mainBridge) {
      mainBridge.on('panel:session', value => this.receiveSession(value as ActiveSession));
      mainBridge.on('catalog:publishedWsg', value=>{this.publishedCatalog=value as WsgCatalog;this.paintProfileControls();this.settingsView?.catalogUpdated();});
      void mainBridge.invoke('catalog:getPublishedWsg').then(value=>{if(value){this.publishedCatalog=value as WsgCatalog;this.paintProfileControls();this.settingsView?.catalogUpdated();}}).catch(()=>{});
      this.receiveSession(await mainBridge.invoke('panel:getSession') as ActiveSession);
    } else {
      const id = selectProfileId(this.metas, this.settings, null);
      if (id) await this.activate(id, false);
      else this.renderAll();
    }

    this.usingSim = this.deps.info.source === 'simulated' || this.settings.ui.demo_mode || !this.deps.realSource;
    this.startSource();
    this.applyHostSettings();
    const bridge = window.flapHappyBridge;
    if (this.deps.info.mainWindow && bridge) {
      bridge.on('host:externalPanel', value => { this.externalOpen = value === true; this.paintExternal(); });
      this.externalOpen = await this.host.getExternalPanel?.() ?? false;
      this.paintExternal();
    }
    setInterval(() => this.renderAll(), 500);
    if (!this.profile && (!this.deps.info.mainWindow || this.sessionReady)) this.openSettings();
  }

  setPanelUpdateIndicator(status: import('../core/panel-install').PanelInstallStatus): void {
    const pending=status.installed&&status.action==='Update';
    for(const button of this.deps.root.querySelectorAll<HTMLElement>('.fh-cog,.fh-main-settings')){
      button.classList.toggle('fh-panel-update',pending);
      button.title=pending?'Settings — panel update available':'Settings';
    }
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
    this.saveBtn = h('button', { class: 'fh-btn fh-save', type: 'button', title: 'Save profile', disabled: true, onclick: () => void this.saveProfile().catch(e=>window.alert(String(e))) }, 'Save') as HTMLButtonElement;
    buttons.push(this.saveBtn);
    if (!this.deps.info.mainWindow) buttons.push(iconBtn('\u2699', 'Settings', () => this.openSettings(), 'fh-cog'));
    if (this.deps.compact && caps.compact) buttons.push(iconBtn('\u00d7', 'Close', () => this.deps.host.quit(), 'fh-close'));

    const header = h('div', { class: 'fh-header' }, h('div', { class: 'fh-head-text' }, this.titleEl, this.statusEl), h('div', { class: 'fh-head-btns' }, ...buttons));
    if (this.deps.info.mainWindow) {
      this.externalBtn = h('button', { class: 'fh-btn fh-external-toggle', type: 'button', onclick: () => void this.toggleExternal() }, 'Show external panel') as HTMLButtonElement;
      this.launchCheck = h('input', { class: 'fh-external-launch', type: 'checkbox', checked: this.settings.ui.external_panel_on_launch,
        onchange: (e: Event) => { this.settings.ui.external_panel_on_launch = (e.target as HTMLInputElement).checked; this.persistSoon(); } }) as HTMLInputElement;
      this.settingsBtn = h('button', { class: 'fh-btn fh-main-settings', type: 'button', 'aria-expanded': 'false', onclick: () => this.settingsOpen ? this.closeSettings() : this.openSettings() }, 'Settings and profiles') as HTMLButtonElement;
      this.profileControls=h('div',{class:'fh-profile-controls'});
      this.mainAircraftEl = h('div', { class: 'fh-main-value' }, 'Waiting for aircraft');
      this.mainExternalState = h('div', { class: 'fh-main-value' }, 'Closed');
      const card = (label: string, ...children: HTMLElement[]) => h('section', { class: 'fh-main-card', 'aria-label': label },
        h('h2', null, label), ...children);
      const controls = h('div', { class: 'fh-main-controls' },
        h('div', { class: 'fh-main-heading' }, h('h1', null, 'Flap Happy'), this.settingsBtn),
        h('div', { class: 'fh-main-grid' },
          card('Simulator connection', this.statusEl),
          card('Detected aircraft', this.mainAircraftEl),
          card('Active profile', this.titleEl, this.profileControls, this.saveBtn),
          card('External panel', this.mainExternalState, this.externalBtn,
            h('label', { class: 'fh-check fh-main-launch' }, this.launchCheck, ' Open the external panel on launch'))),
        h('p', { class: 'fh-hint' }, this.deps.info.panelAvailable ? 'Install the in-sim panel from Settings > Window and app. The feed remains available while Flap Happy runs.' : 'Panel feed unavailable. Check that another instance is not using the cockpit port.'));
      this.displayView = h('div', { class: 'fh-display fh-main-display' }, controls);
      this.paintExternal();
      this.paintProfileControls();
    } else {
      this.displayView = h('div', { class: 'fh-display' }, header, this.strip!.el);
    }
    this.settingsHost = h('div', { class: 'fh-settings-host' });
    root.appendChild(this.displayView);
    root.appendChild(this.settingsHost);
    if (this.deps.info.dev && this.deps.mountDevPanel) {
      const dev = h('div', { class: 'fh-dev' });
      root.appendChild(dev);
      this.deps.mountDevPanel(dev, this);
    }
  }

  private paintProfileControls():void{
    const root=this.profileControls;if(!root)return;
    const bridge=window.flapHappyBridge;if(!bridge)return;
    const state=this.settings.profile_selection;
    const signature=JSON.stringify([state,this.metas,this.publishedCatalog?.revision,this.settings.ui.demo_mode,this.deps.info.source]);
    if(signature===this.profileControlsSignature)return;
    this.profileControlsSignature=signature;clear(root);
    const demo=this.deps.info.source==='simulated'||this.settings.ui.demo_mode;
    const submit=async(mode:'auto'|'manual',manualId:string|null,fallbackId:string|null)=>{
      try{const session=await bridge.invoke('panel:chooseProfileSelection',mode,manualId,fallbackId) as ActiveSession;this.receiveSession(session);}catch(e){console.error(e);}
    };
    const mode=h('select',{class:'fh-in fh-profile-mode','aria-label':'Profile mode'},
      h('option',{value:'auto'},'Auto-detect'),h('option',{value:'manual'},'Manual')) as HTMLSelectElement;
    mode.value=state.mode;mode.onchange=()=>void submit(mode.value as 'auto'|'manual',state.manualId,state.fallbackId);
    root.appendChild(h('label',{class:'fh-profile-choice'},'Profile mode ',mode));
    const manual=state.mode==='manual';
    const selected=manual?state.manualId:state.fallbackId;
    const choices=h('select',{class:'fh-in fh-profile-choice-select','aria-label':manual?'Active profile':'Fallback profile'},
      h('option',{value:''},manual?'Choose a profile':'None')) as HTMLSelectElement;
    const group=(label:string,options:Array<{id:string;label:string}>)=>{
      if(options.length)choices.appendChild(h('optgroup',{label},...options.map(o=>h('option',{value:o.id},o.label))));
    };
    group('WSG.org profiles',this.wsgChoices(manual));
    group('Custom profiles',this.metas.filter(m=>!m.error&&!m.wsgCustomization).map(m=>({id:m.id,label:profileLabel(m.id)})));
    if(selected&&!Array.from(choices.options).some(o=>o.value===selected))choices.appendChild(h('option',{value:selected},selected+' (unavailable)'));
    choices.value=selected??'';
    choices.onchange=()=>void submit(state.mode,manual?choices.value||null:state.manualId,manual?state.fallbackId:choices.value||null);
    root.appendChild(h('label',{class:'fh-profile-choice'},manual?'Active profile ':'Fallback profile ',choices));
    if(demo)root.appendChild(h('p',{class:'fh-hint'},'Demo is simulated. Bundled defaults and custom profiles do not require WSG.org.'));
    if(!this.publishedCatalog)root.appendChild(h('p',{class:'fh-hint'},'WSG.org defaults loading or unavailable; bundled and custom profiles remain available.'));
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
    this.smoothIas = null;
    this.smoothAgl = this.avgAgl = null;
    this.aglAverage.reset();
    this.lastSample = null;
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
    this.paintProfileControls();
    this.usingSim = on || this.deps.info.source === 'simulated' || !this.deps.realSource;
    this.startSource();
    this.persistSoon();
    this.renderAll();
  }

  /** Keep the simulated L var and profile-aware Demo controls in sync; real telemetry is untouched. */
  syncSimToProfile(): void {
    const p = this.profile;
    const sim = this.deps.sim;
    if (!p) return;
    sim.setLvarName(p.current_flap.lvar_name);
    if(this.deps.info.mainWindow&&(this.usingSim||this.settings.ui.demo_mode||this.deps.info.source==='simulated')){
      if(this.onDemoProfileChanged)this.onDemoProfileChanged(p.id,p.flaps.length,!!(p.wsg||p.bundledDefault));
      else if(p.wsg||p.bundledDefault){sim.controls.flapCount=p.flaps.length;sim.controls.flapIndex=Math.max(0,Math.min(sim.controls.flapIndex,p.flaps.length-1));sim.tick(0);}
    }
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
    if (s.connected && this.profile) {
      const dt = this.smoothAt ? now - this.smoothAt : 0;
      const tau = this.profile.marker_smoothing_ms;
      if (s.iasKt !== null) this.smoothIas = smoothStep(this.smoothIas, s.iasKt, dt, tau);
      else this.smoothIas = null;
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
      this.smoothIas = null;
      this.smoothAgl = this.avgAgl = null;
      this.aglAverage.reset();
    }
    this.renderAll();
  }

  private async autoSelectForTitle(title: string): Promise<void> {
    if (this.settingsView) return;
    const id = selectProfileId(this.metas, this.settings, title);
    if (id && (!this.profile || this.profile.id !== id) && (!this.manualPick || this.settings.active_by_title[title])) {
      await this.activate(id, false);
    }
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
    this.sessionReady = session.ready;
    if(session.selection)this.settings.profile_selection={...session.selection};
    this.profileSource=session.profileSource;this.profileMessage=session.profileMessage??'';
    this.paintProfileControls();
    const changed = this.profile?.id !== session.profile?.id;
    this.profile = session.profile;
    this.validation = this.profile ? validateProfile(this.profile, { liveHandleCount: this.liveCount() }) : null;
    // Never dispose or replace a user's draft when the active aircraft changes.
    if (changed) {
      this.resolver.reset();
      this.smoothIas = this.smoothAgl = this.avgAgl = null;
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
    this.paintProfileControls();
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
  setUnsaved(p: Profile | null, weightMode = weightModeForProfile(p)): void {
    this.unsaved = p ? cloneProfile(p) : null;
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
    const d = profileForWeightMode(draft, weightMode);
    if(d.bundledDefault)throw Error('Bundled defaults are read-only.');
    if(d.wsg||d.wsgReference?.customized){
      if(d.wsg&&(d.weight_kg.light!==d.wsg.originalWeights[0]||d.weight_kg.heavy!==d.wsg.originalWeights[1])){
        this.openSettings(); // inline weight confirmation, never a save dialog
        return false;
      }
      const original=JSON.stringify(draft);
      const saved=await this.saveWsgCustomization(d,true);
      if(JSON.stringify(this.unsaved)===original)this.setUnsaved(null);
      return this.profile?.id===saved.id;
    }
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

  setGroupHiddenFlapLabels(on: boolean): void {
    this.settings.ui.group_hidden_flap_labels = on;
    this.persistSoon();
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

  setShowWind(on: boolean): void {
    this.settings.ui.show_wind = on;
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
    this.paintSettingsButton();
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
    this.paintSettingsButton();
    if (this.deps.info.mainWindow) void window.flapHappyBridge?.invoke('store:flushSettings').catch(e => console.error('Could not save panel settings', e));
    else if (this.saveTimer) void this.persistNow().catch(e => console.error('Could not save settings', e));
    this.renderAll();
  }

  private paintSettingsButton(): void {
    if (!this.settingsBtn) return;
    setText(this.settingsBtn, this.settingsOpen ? 'Close settings' : 'Settings and profiles');
    this.settingsBtn.setAttribute('aria-expanded', String(this.settingsOpen));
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
      aglFt: this.smoothAgl,
      aglReadFt: this.avgAgl,
      flap,
      units: this.displayUnits.units,
      height: this.displayUnits.height,
      windUnit: this.displayUnits.wind_unit,
      agl: this.settings.agl,
      groupHiddenFlapLabels: this.settings.ui.group_hidden_flap_labels,
    });
  }

  renderAll(): void {
    if (!this.displayView) return;
    const model = this.buildModelFor(this.profile, this.validation);
    this.lastModel = model;
    this.slider?.render(this.profile, model.weight, this.ballast, this.displayUnits.weight_unit);
    this.strip?.render(model, { profile: this.profile, zoom: this.settings.ui.zoom, showBallast: this.settings.ui.show_ballast, showAgl: this.settings.ui.show_agl, simpleFlap: this.settings.ui.simple_flap, highlightRecommended: this.settings.ui.highlight_recommended, showTransitions: this.settings.ui.show_transitions, showWind: this.settings.ui.show_wind, barShading: this.settings.ui.bar_shading });
    setText(this.titleEl, this.profile?.bundledDefault?'Bundled default · '+this.profile.id.slice(8):this.profile?.wsg?'WSG.org · '+this.profile.wsg.variantKey:this.profile?(this.profile.wsgReference?.customized?'Customized · '+this.profile.wsgReference.variantKey:(this.profile.wsgReference?'Custom · ':'')+profileLabel(this.profile.id)):this.deps.info.mainWindow?'No active profile':'Flap Happy');
    const bits: string[] = [];
    if (model.statusText) bits.push(model.statusText);
    if(this.profileMessage&&this.deps.info.mainWindow)bits.push(this.profileMessage);
    if(this.profile?.wsg&&this.settings.wsg_profile_overrides[this.profile.wsg.variantKey])bits.push('Previous WSG adjustments available in Settings');
    if(this.profileSource==='fallback')bits.push('Explicit fallback profile');
    else if (this.deps.info.mainWindow && model.link === 'live'&&!model.statusText) bits.push('Connected');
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

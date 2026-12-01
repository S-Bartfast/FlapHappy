import type { DisplayUnitOverrides } from '../core/units';
import { defaultSettings, normalizeSettings } from '../core/settings';
import type { ActiveSession, CockpitState } from '../core/cockpit';
import type { ProfileStore, SimSample } from '../core/sim';
import type { Profile, ProfileMeta, Settings } from '../core/types';
import { initialBallast } from '../core/ballast';
import { clamp01, cloneProfile, exportProfileJson, parseProfileJson, uniqueId } from '../core/profile';
import { selectProfileId } from '../core/select';
import { wsgFlightProfile, customFromWsgDraft } from '../core/wsg-flight';
import { wsgStallContext } from '../core/wsg-overrides';
import type { WsgAircraftMatch } from '../core/wsg-reference';
import { profileMatchesTitle } from '../core/profile';
import { validateProfile } from '../core/validate';
import { STALE_MS } from '../core/display-model';
import { PRESETS, bundledById, bundledForAircraft } from '../profiles';
import { usesManualBallast } from '../core/weight';

export interface PublishedProfileSource {
  aircraft(container:string|null,span:number|null):Promise<WsgAircraftMatch|null>;
  variant(key:string):Promise<WsgAircraftMatch|null>;
}

/** A resolved null is a genuine miss. A rejected request remains retryable. */
interface AircraftLookup {
  key: string;
  known: boolean;
  match: WsgAircraftMatch | null;
  failures: number;
  retryAt: number;
  pending: Promise<void> | null;
}
const MATCH_RETRY_MS = [2000, 5000, 15000, 30000, 60000];

/** Main-process session for both panels. It does not depend on a renderer. */
export class PanelRuntime {
  private state: CockpitState = { ready: false, profile: null, sample: null, receivedAt: 0, ballast: 0, units: 'kt', height:'ft', agl:defaultSettings().agl, zoom: 1, showBallast:true,showAgl:true,showTransitions:false,showWind:true,barShading:true };
  private title: string | null = null;
  private identityKey='';
  private sourceKind='simulated';
  private strictReplay=false;
  private lookup: AircraftLookup | null = null;
  private retryDispatch: AircraftLookup | null = null;
  private lookupsStopped = false;
  private generation = 0;
  private sessionRevision = 0;
  private ballastByProfile: Record<string, number> = {};
  private writes: Promise<void> = Promise.resolve();
  private preferences: Settings = defaultSettings();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(
    private store: ProfileStore,
    private setLvar: (name: string | null) => void,
    private notifySession: (session: ActiveSession) => void,
    private published?:PublishedProfileSource,
    initialSource='simulated',
    private launchUnits: DisplayUnitOverrides = {},
  ) {this.sourceKind=initialSource;}

  getState = (): CockpitState => this.state;

  getSession = (): ActiveSession => ({
    revision: this.sessionRevision, launchUnits: { ...this.launchUnits }, ready: this.state.ready, profile: this.state.profile, ballast: this.state.ballast,
    selection:{...this.preferences.profile_selection},profileSource:this.state.profileSource,profileMessage:this.state.profileMessage,
  });

  private publishSession(): void {
    this.sessionRevision++;
    this.notifySession(this.getSession());
  }

  async initialize(): Promise<void> {
    const metas = await this.store.list();
    // Match the desktop first-run library behavior without touching existing profiles.
    let added = false;
    for (const preset of this.published ? [] : PRESETS) {
      if (metas.some(m => m.id === preset.id)) continue;
      await this.store.save({ ...preset.profile, source: 'user' });
      added = true;
    }
    const settings = await this.store.getSettings();
    // Upstream 1.1.0 renamed its bundled examples. Only migrate virtual
    // Demo choices; real user profile IDs and aircraft assignments stay intact.
    if (this.published) {
      const renamed: Record<string, string> = {
        'as33-18m': 'as33-18-gf',
        'as33-15m': 'as33-15-gf',
        'js3': 'js3-18-bc',
      };
      const migrate = (id: string | null) => {
        const managed=metas.find(m=>m.id===id)?.wsgCustomization;
        if(managed)return 'WSG:'+managed;
        const old=id?.startsWith('Demo:')?id.slice(5):id?.startsWith('Bundled:')?id.slice(8):null;
        if(!old)return id;
        const preset=PRESETS.find(p=>p.id===(renamed[old]??old));
        return preset?'WSG:'+preset.label:id;
      };
      const last = migrate(settings.last_profile_id);
      const manual = migrate(settings.profile_selection.manualId);
      const fallback = migrate(settings.profile_selection.fallbackId);
      if (last !== settings.last_profile_id || manual !== settings.profile_selection.manualId || fallback !== settings.profile_selection.fallbackId) {
        settings.last_profile_id = last;
        settings.profile_selection.manualId = manual;
        settings.profile_selection.fallbackId = fallback;
        await this.store.setSettings(settings);
      }
    }
    this.ballastByProfile = { ...settings.ballast_by_profile };
    if (!settings.last_profile_id && added) {
      settings.last_profile_id = 'as33-18-gf';
      await this.store.setSettings(settings);
    }
    this.preferences = settings;
    this.applyDisplayPreferences();
    const remoteSelection=this.published&&[settings.profile_selection.manualId,settings.profile_selection.fallbackId,settings.last_profile_id].some(id=>id?.startsWith('WSG:'));
    if(remoteSelection)void this.refresh().catch(()=>{});
    else await this.refresh();
  }

  async settings(): Promise<Settings> {
    // Native window bounds can change outside this session; get the latest
    // main-owned values (FileProfileStore serves its cached copy).
    const { window, main_window } = await this.store.getSettings();
    return normalizeSettings({ ...this.preferences, window, main_window, ballast_by_profile: this.ballastByProfile });
  }

  private write(job: () => Promise<void>): Promise<void> {
    const next = this.writes.then(job);
    this.writes = next.catch(() => { /* callers handle failures; allow subsequent writes */ });
    return next;
  }

  private schedulePersist(): void {
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.flush().catch(e => console.error('Could not save panel settings', e));
    }, 500);
  }

  async flush(): Promise<void> {
    // A newer update can arrive during an in-flight write (including on close).
    // Keep draining until there is no pending state or queued write.
    for (;;) {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = null;
      if (this.dirty) {
        const snapshot = normalizeSettings({ ...this.preferences, ballast_by_profile: this.ballastByProfile });
        this.dirty = false;
        await this.write(() => this.store.setSettings(snapshot)).catch(e => {
          this.dirty = true; // retry on the next change or explicit flush
          throw e;
        });
      }
      const tail = this.writes;
      await tail;
      if (!this.dirty && tail === this.writes) return;
    }
  }

  setLaunchUnits(units: DisplayUnitOverrides): void {
    if (!Object.keys(units).length) return;
    this.launchUnits = { ...this.launchUnits, ...units };
    this.applyDisplayPreferences();
    this.publishSession();
  }

  private applyDisplayPreferences(): void {
    const s = { ...this.preferences, ...this.launchUnits };
    this.state = { ...this.state, units: s.units, weightUnit: s.weight_unit, height: s.height, windUnit: s.wind_unit, agl: s.agl, zoom: s.ui.zoom,
      showBallast: s.ui.show_ballast, showAgl: s.ui.show_agl, simpleFlap: s.ui.simple_flap, groupHiddenFlapLabels: s.ui.group_hidden_flap_labels, highlightRecommended: s.ui.highlight_recommended, autoHideExternal: s.ui.auto_hide_external, showTransitions: s.ui.show_transitions,
      showWind: s.ui.show_wind, barShading: s.ui.bar_shading };
  }

  async updateSettings(incoming: Settings, immediate = true): Promise<void> {
    const previous = this.preferences;
    // Settings requests from the renderer are display-only. Selection is
    // an explicit command, never an older renderer snapshot.
    const settings = normalizeSettings({
      ...previous, units: incoming.units, height: incoming.height, weight_unit: incoming.weight_unit, wind_unit: incoming.wind_unit, agl: incoming.agl, ui: incoming.ui,
      panel_destination: incoming.panel_destination,
    });
    settings.ballast_by_profile = previous.ballast_by_profile;
    settings.window = previous.window;
    settings.main_window = previous.main_window;
    if (JSON.stringify(settings) !== JSON.stringify(previous)) {
      this.preferences = settings;
      this.applyDisplayPreferences();
      this.schedulePersist();
    }
    if (immediate) await this.flush();
  }

  private binding():string|null{
    const sample=this.state.sample;
    return this.title&&sample?.aircraftContainer&&sample.wingSpanM?JSON.stringify([this.title,sample.aircraftContainer,Math.round(sample.wingSpanM*100)/100]):this.title;
  }
  private strictSelection():boolean {return !!this.published&&(this.sourceKind==='simconnect'||(this.sourceKind==='replay'&&this.strictReplay));}
  private aircraftMatchKey(sample: SimSample | null): string | null {
    return sample?.connected && sample.aircraftContainer && sample.wingSpanM
      ? JSON.stringify([sample.aircraftContainer, Math.round(sample.wingSpanM * 100) / 100]) : null;
  }

  private async lookupAircraft(sample: SimSample): Promise<AircraftLookup | null> {
    const key = this.aircraftMatchKey(sample);
    if (!this.published || !key || this.lookupsStopped) return null;
    let lookup = this.lookup;
    if (!lookup || lookup.key !== key) {
      lookup = { key, known: false, match: null, failures: 0, retryAt: 0, pending: null };
      this.lookup = lookup;
    }
    if (lookup.known || (!lookup.pending && (Date.now() < lookup.retryAt ||
        (lookup.failures > 0 && Date.now() - this.state.receivedAt > STALE_MS)))) return lookup;
    // Concurrent refreshes share one logical request for the same aircraft.
    if (!lookup.pending) {
      const current = lookup;
      const request = (async () => {
        try {
          const found = await this.published!.aircraft(sample.aircraftContainer!, sample.wingSpanM!);
          if (this.lookup !== current || this.lookupsStopped) return;
          current.match = found;
          current.known = true;
          current.failures = 0;
          current.retryAt = 0;
        } catch {
          if (this.lookup !== current || this.lookupsStopped) return;
          current.match = null;
          current.known = false;
          const delay = MATCH_RETRY_MS[Math.min(current.failures, MATCH_RETRY_MS.length - 1)];
          current.failures++;
          current.retryAt = Date.now() + delay;
        }
      })();
      current.pending = request;
      void request.finally(() => { if (current.pending === request) current.pending = null; });
    }
    await lookup.pending;
    return this.lookup === lookup && !this.lookupsStopped ? lookup : null;
  }

  /** Retry only on fresh samples of the same connected Auto-detect aircraft.
   * The capped backoff is not a timer: offline/stale/Demo/Manual cannot poll,
   * and teardown has no retry callback to cancel. */
  private retryAircraftIfDue(sample: SimSample, receivedAt: number): void {
    const lookup = this.lookup;
    const now = Date.now();
    if (this.lookupsStopped || !this.strictSelection() || this.preferences.profile_selection.mode !== 'auto' ||
        !lookup || lookup.known || lookup.pending || lookup.failures === 0 || this.retryDispatch === lookup ||
        lookup.key !== this.aircraftMatchKey(sample) || !isFinite(receivedAt) || now - receivedAt > STALE_MS ||
        now < lookup.retryAt) return;
    this.retryDispatch = lookup;
    void this.refresh().catch(() => {}).finally(() => {
      if (this.retryDispatch === lookup) this.retryDispatch = null;
    });
  }

  stopProfileLookups(): void {
    this.lookupsStopped = true;
    this.lookup = null;
    this.retryDispatch = null;
    this.generation++;
  }
  private customWrites:Promise<unknown>=Promise.resolve();

  private async customization(key:string,metas?:ProfileMeta[]):Promise<Profile|null>{
    const matches=(metas??await this.store.list()).filter(m=>m.wsgCustomization===key);
    if(matches.length!==1||matches[0].error)return null;
    try{return await this.store.load(matches[0].id);}catch{return null;}
  }

  private rememberVariant(key:string):void{
    const aircraft=this.aircraftMatchKey(this.state.sample);
    if(!aircraft||this.preferences.wsg_custom_aircraft[aircraft]===key)return;
    this.preferences={...this.preferences,wsg_custom_aircraft:{...this.preferences.wsg_custom_aircraft,[aircraft]:key}};
    this.schedulePersist();
  }

  private async loadChoice(id:string):Promise<Profile|null>{
    if(this.published&&id.startsWith('WSG:')){
      const custom=await this.customization(id.slice(4));
      if(custom)return custom;
      try{const match=await this.published.variant(id.slice(4));const live=match?wsgFlightProfile(match,{}):null;if(live&&validateProfile(live).ok)return live;}catch{/* current service unavailable */}
      return bundledById(id.slice(4));
    }
    if(this.published&&id.startsWith('Bundled:'))return bundledById(id.slice(8));
    try{return await this.store.load(id);}catch{return null;}
  }
  async selectProfile(id: string, manual: boolean): Promise<ActiveSession> {
    if(!await this.loadChoice(id))return this.getSession();
    const activeByTitle = { ...this.preferences.active_by_title };
    const selection={...this.preferences.profile_selection};
    if(selection.mode==='manual')selection.manualId=id;
    else if (manual && this.binding()&&!id.startsWith('WSG:')&&!id.startsWith('Demo:')&&!id.startsWith('Bundled:')) activeByTitle[this.binding()!] = id;
    this.preferences = { ...this.preferences, profile_selection:selection, last_profile_id: id, active_by_title: activeByTitle };
    this.schedulePersist();
    await this.refresh();
    await this.flush();
    return this.getSession();
  }
  async chooseProfileSelection(mode:'auto'|'manual',manualId:string|null,fallbackId:string|null):Promise<ActiveSession>{
    if(mode!=='auto'&&mode!=='manual')return this.getSession();
    const current=this.preferences.profile_selection;
    const clean=(v:unknown)=>typeof v==='string'&&v.length<=200&&v.trim()?v:null;
    const selected={mode,manualId:clean(manualId),fallbackId:clean(fallbackId)};
    if(JSON.stringify(current)!==JSON.stringify(selected)){
      if(current.mode!==selected.mode)this.lookup=null;
      this.preferences={...this.preferences,profile_selection:selected};this.schedulePersist();
      await this.refresh();await this.flush();
    }
    return this.getSession();
  }
  async removeLocalProfile(id:string):Promise<void>{
    if(id.startsWith('WSG:')||id.startsWith('Demo:')||id.startsWith('Bundled:'))return;
    const meta=(await this.store.list()).find(m=>m.id===id);
    if(!meta)return;
    const logical=meta.wsgCustomization?'WSG:'+meta.wsgCustomization:null;
    await this.store.remove(id);
    delete this.ballastByProfile[id];
    const assigned=Object.fromEntries(Object.entries(this.preferences.active_by_title).filter(([,value])=>value!==id));
    const selection={...this.preferences.profile_selection};
    if(selection.manualId===id)selection.manualId=logical;
    if(selection.fallbackId===id)selection.fallbackId=logical;
    this.preferences={...this.preferences,active_by_title:assigned,profile_selection:selection,last_profile_id:this.preferences.last_profile_id===id?logical:this.preferences.last_profile_id};
    this.schedulePersist();await this.refresh();await this.flush();
  }
  async editWsgProfile(key:string,legacy=false,official=false):Promise<Profile|null>{
    if(!this.published)return null;
    if(!legacy&&!official){const custom=await this.customization(key);if(custom)return custom;}
    const match=await this.published.variant(key);
    if(!match)return null;
    const previous=this.preferences.wsg_profile_overrides;
    if(legacy){
      const record=previous[key];
      if(!record||!match.profile)return null;
      // A legacy stall adjustment with a different weight/detent context
      // cannot be silently dropped while reconstructing the old draft.
      if((record.lightStallIasKph!==undefined||record.heavyStallIasKph!==undefined)&&
         record.stallContext!==wsgStallContext(match.profile,record))return null;
    }
    const profile=wsgFlightProfile(match,legacy?previous:{});
    if(legacy&&profile?.wsg)profile.wsg.legacyPreview=true;
    return profile;
  }
  saveWsgCustomization(draft:Profile,confirmedWeights:boolean,imported=false,replaceExisting=false):Promise<Profile>{
    const job=this.customWrites.then(()=>this.writeCustomization(draft,confirmedWeights,imported,replaceExisting));
    this.customWrites=job.catch(()=>{});
    return job;
  }

  private async writeCustomization(draft:Profile,confirmedWeights:boolean,imported:boolean,replaceExisting:boolean):Promise<Profile>{
    const key=draft.wsg?.variantKey??(draft.wsgReference?.customized?draft.wsgReference.variantKey:null);
    if(draft.bundledDefault||!key||!this.published||!/^[A-Za-z0-9_-]{1,100}$/.test(key))throw Error('Published profile unavailable.');
    const metas=await this.store.list(),matches=metas.filter(m=>m.wsgCustomization===key);
    if(matches.length>1||matches.some(m=>m.error))throw Error('Multiple or unreadable customizations exist. Preserve and resolve those files first.');
    const existing=matches[0]?await this.store.load(matches[0].id):null;
    if(existing&&draft.wsg)throw Error('A customization already exists. Open it to edit or reset it explicitly.');
    if(existing&&imported&&!replaceExisting)throw Error('A customization already exists. Confirm replacement before importing.');
    if(existing&&!draft.wsg&&!imported&&draft.id!==existing.id)throw Error('A customization already exists. Open it before saving.');
    const id=existing?.id??uniqueId('wsg-'+key+'-custom',metas.map(m=>m.id.toLowerCase()));
    let custom:Profile;
    if(draft.wsg){
      const match=await this.published.variant(key);
      if(!match)throw Error('Published profile unavailable.');
      custom=customFromWsgDraft(match,draft,id,confirmedWeights,this.preferences.wsg_profile_overrides);
      if(draft.wsg.legacyPreview&&usesManualBallast(custom))custom.ballast.default_fraction=this.ballastByProfile['WSG:'+key]??custom.ballast.default_fraction;
    }else{
      custom=cloneProfile(draft);
      custom.id=id;custom.source='user';
      const reference=existing??bundledById(key);
      if(reference&&(reference.flaps.length!==custom.flaps.length||reference.flaps.some((f,i)=>f.label!==custom.flaps[i].label)))throw Error('The customization must retain its exact physical flap mapping.');
      if(!existing&&!imported)throw Error('Import the customization explicitly before saving it.');
    }
    custom.wsgReference={...custom.wsgReference!,customized:true};
    custom.match={title_contains:[]};
    const saved=parseProfileJson(exportProfileJson(custom)).profile;
    if(!saved||!validateProfile(saved).ok)throw Error('The customized profile is invalid.');
    await this.store.save(saved,{createOnly:!existing});
    // Only a verified current aircraft identity may be remembered, never
    // the identity of an unrelated draft selected in Settings.
    const current=this.state.sample,identity=this.aircraftMatchKey(current);
    const bundled=current?.connected?bundledForAircraft(current.aircraftContainer??null,current.wingSpanM??null,current.flapCount):null;
    const verifiedKey=this.lookup?.known&&this.lookup.key===identity
      ?this.lookup.match?.variantKey:null;
    const known=verifiedKey??(identity?this.preferences.wsg_custom_aircraft[identity]:null)??bundled?.wsgReference?.variantKey;
    if(known===key)this.rememberVariant(key);
    else if(!known&&current?.connected&&identity&&this.strictSelection()&&this.preferences.profile_selection.mode==='auto'){
      const verified=await this.lookupAircraft(current);
      if(verified?.match?.variantKey===key&&identity===this.aircraftMatchKey(this.state.sample))this.rememberVariant(key);
    }
    await this.refresh();
    await this.flush();
    return saved;
  }

  async resetWsgCustomization(key:string):Promise<void>{
    const job=this.customWrites.then(async()=>{
      const custom=await this.customization(key);
      if(!custom)return;
      // FileProfileStore archives rather than permanently deleting.
      await this.removeLocalProfile(custom.id);
    });
    this.customWrites=job.catch(()=>{});
    await job;
  }
  async setSourceKind(kind:string):Promise<void>{
    if(this.sourceKind===kind)return;
    this.sourceKind=kind;this.strictReplay=false;this.resetSample();
    this.state={...this.state,ready:false,profile:null,ballast:0,profileSource:'none',profileMessage:'Waiting for aircraft profile'};
    this.publishSession();await this.refresh();
  }
  private catalogAvailable=false;
  catalogUpdated():void {
    if(this.lookupsStopped)return;
    this.catalogAvailable=true;
    this.lookup=null;
    if(this.strictSelection()||this.preferences.profile_selection.mode==='manual'||this.sourceKind==='simulated')
      void this.refresh().catch(()=>{});
  }
  async setBallast(f: number, profileId: string | null = this.state.profile?.id ?? null): Promise<boolean> {
    if (!profileId || !this.state.ready || this.state.profile?.id !== profileId || !usesManualBallast(this.state.profile) || typeof f !== 'number' || !isFinite(f)) return false;
    const fraction = clamp01(f);
    this.ballastByProfile[profileId] = fraction;
    this.state = { ...this.state, ballast: fraction };
    this.publishSession();
    this.schedulePersist();
    return true;
  }

  async refresh(): Promise<void> {
    if(this.lookupsStopped)return;
    const g=++this.generation, settings=this.preferences;
    const metas=await this.store.list();
    if(g!==this.generation||this.lookupsStopped)return;
    const strict=this.strictSelection(), selection=settings.profile_selection;
    const demo=!!this.published&&this.sourceKind==='simulated';
    let profile:Profile|null=null, profileSource:CockpitState['profileSource']='none';
    let message='';
    const sample=this.state.sample;
    const liveHandleCount=sample?.connected&&sample.flapCount!==null&&sample.flapCount>0?sample.flapCount:null;
    const options={liveHandleCount};
    const apply=async(id:string|null,source:CockpitState['profileSource'])=>{
      if(!id)return false;
      const p=await this.loadChoice(id);
      if((p?.wsg||p?.bundledDefault)&&strict&&liveHandleCount!=null&&!validateProfile(p,options).ok){
        message=validateProfile(p,options).errors[0]?.message??'Published profile is incomplete';return false;
      }
      if(!p)return false;
      profile=p;profileSource=source==='fallback'?'fallback':p.bundledDefault?'bundled':p.wsg?'wsg':p.wsgReference?.customized?'local':source;return true;
    };
    if(this.published&&selection.mode==='manual'){
      if(selection.manualId?.startsWith('WSG:')&&this.state.profile?.id!==selection.manualId&&
        !metas.some(m=>m.wsgCustomization===selection.manualId!.slice(4))){
        const provisional=bundledById(selection.manualId.slice(4));
        const available=provisional&&(!strict||liveHandleCount===null||validateProfile(provisional,options).ok)?provisional:null;
        this.publishProfile(available,available?'bundled':'none','Checking WSG profile...',strict,options);
      }
      await apply(selection.manualId,'local');
      if(!profile&&!message)message='Choose an available manual profile.';
    }else if(strict){
      const title=this.title;
      const aircraftKey=this.aircraftMatchKey(sample);
      const bundledMatch=sample?.connected?bundledForAircraft(sample.aircraftContainer??null,sample.wingSpanM??null,liveHandleCount):null;
      const knownVariant=(aircraftKey?settings.wsg_custom_aircraft[aircraftKey]:null)??bundledMatch?.wsgReference?.variantKey;
      if(knownVariant){
        const custom=await this.customization(knownVariant,metas);
        if(custom&&liveHandleCount!==null&&validateProfile(custom,options).ok){profile=custom;profileSource='local';}
      }
      const assigned=this.binding()?settings.active_by_title[this.binding()!]??(title?settings.active_by_title[title]:null):null;
      if(!profile&&assigned&&metas.some(m=>m.id===assigned&&!m.error&&!m.incomplete))await apply(assigned,'local');
      if(g!==this.generation||this.lookupsStopped)return;
      // An explicit aircraft-specific local assignment takes precedence and
      // cancels further automatic requests for this aircraft.
      if(profile)this.lookup=null;
      let bundled:Profile|null=null;
      if(!profile&&sample?.connected&&sample.aircraftContainer&&sample.wingSpanM&&this.published){
        bundled=bundledForAircraft(sample.aircraftContainer,sample.wingSpanM,liveHandleCount);
        // Do not wait for service timeouts before displaying an exact bundled
        // default. A fresh WSG match may replace it; no disk download may.
        if(bundled&&this.state.profile?.wsg?.variantKey!==bundled.wsgReference?.variantKey)
          this.publishProfile(bundled,'bundled','Checking WSG profile...',strict,options);
        const lookup=await this.lookupAircraft(sample);
        if(g!==this.generation||this.lookupsStopped)return;
        const matched=lookup?.match??null;
        const custom=matched?await this.customization(matched.variantKey,metas):null;
        if(g!==this.generation||this.lookupsStopped)return;
        if(custom&&liveHandleCount!==null&&validateProfile(custom,options).ok){
          profile=custom;profileSource='local';
          this.rememberVariant(matched!.variantKey);
        }
        const p=!profile&&matched?wsgFlightProfile(matched,{}):null;
        if(p){
          const validation=validateProfile(p,options);
          if(liveHandleCount!==null&&validation.ok){profile=p;profileSource='wsg';this.rememberVariant(matched!.variantKey);}
          else message=validation.errors.find(e=>e.code==='wsg-live-count')?.message??'Waiting for flap mapping.';
        }else if(matched)message='Published profile or flap mapping is unavailable.';
        else if(lookup&&!lookup.known&&lookup.failures>0)message='WSG profile temporarily unavailable. Retrying while connected.';
        if(matched&&bundled&&matched.variantKey!==bundled.wsgReference?.variantKey)bundled=null;
      }
      if(!profile&&bundled){profile=bundled;profileSource='bundled';}
      if(!profile&&title){
        const matches=metas.filter(m=>!m.error&&!m.incomplete&&!m.wsgCustomization&&profileMatchesTitle(m.match,title));
        if(matches.length===1)await apply(matches[0].id,'local');
      }
      if(!profile)await apply(selection.fallbackId,'fallback');
      if(!profile&&!message)message=title?'No matching profile. Choose a custom profile or fallback.':'Waiting for MSFS aircraft.';
    }else{
      const id=selectProfileId(metas,settings,this.title);
      if(demo&&settings.last_profile_id?.startsWith('Bundled:'))await apply(settings.last_profile_id,'bundled');
      if(demo&&settings.last_profile_id?.startsWith('WSG:')){
        const key=settings.last_profile_id.slice(4);
        const provisional=!metas.some(m=>m.wsgCustomization===key)?bundledById(key):null;
        if(provisional&&this.state.profile?.id!==settings.last_profile_id)this.publishProfile(provisional,'bundled','Checking WSG profile...',strict,options);
        await apply(settings.last_profile_id,'wsg');
      }
      if(!profile&&id)await apply(id,'local');
      if(!profile&&demo)await apply(this.catalogAvailable?'WSG:'+PRESETS[0].label:'Bundled:'+PRESETS[0].id,'bundled');
    }
    if(g!==this.generation)return;
    // Async assignments above can have changed profile; never reuse a different aircraft's state.
    this.publishProfile(profile,profileSource,message,strict,options);
  }

  private publishProfile(next:Profile|null,profileSource:CockpitState['profileSource'],message:string,strict:boolean,options:{liveHandleCount:number|null}):void {
    const prior=this.state.profile;
    let result=next;
    if(result&&!result.wsg&&prior?.id===result.id&&validateProfile(prior,options).ok&&!validateProfile(result,options).ok)result=prior;
    const ballast=result?initialBallast(result,this.ballastByProfile[result.id]).f:0;
    const oldLvar=prior?.current_flap.lvar_name;
    this.state={...this.state,ready:true,profile:result,ballast,profileSource,profileMessage:result?'':message};
    if(oldLvar!==result?.current_flap.lvar_name)this.setLvar(result?.current_flap.lvar_name??null);
    this.publishSession();
    if(result&&!strict&&!result.wsg&&!result.bundledDefault){
      const last=result.wsgReference?.customized?'WSG:'+result.wsgReference.variantKey:result.id;
      if(this.preferences.last_profile_id!==last){this.preferences={...this.preferences,last_profile_id:last};this.schedulePersist();}
    }
  }
  resetSample(): void {
    this.state = { ...this.state, sample: null, receivedAt: 0 };
    this.title=null;this.identityKey='';this.lookup=null;this.generation++;
  }

  sample(sample: SimSample, receivedAt: number): void {
    if(this.lookupsStopped)return;
    this.state={...this.state,sample,receivedAt};
    if(this.sourceKind==='replay'&&(sample.aircraftContainer!==undefined||sample.wingSpanM!==undefined))this.strictReplay=true;
    const strict=this.strictSelection();
    const title=sample.connected?sample.aircraftTitle:null;
    const key=strict?JSON.stringify([title,sample.connected?sample.aircraftContainer:null,sample.connected&&sample.wingSpanM?Math.round(sample.wingSpanM*100)/100:null,sample.connected?sample.flapCount:null]):title??'';
    if((strict&&key!==this.identityKey)||(!strict&&title&&title!==this.title)){
      this.identityKey=key;this.title=title;
      if(!sample.connected || (this.lookup && this.lookup.key!==this.aircraftMatchKey(sample)))this.lookup=null;
      this.state={...this.state,profile:null,ready:false,ballast:0,profileSource:'none',profileMessage:title?'Detecting aircraft profile.':'Waiting for MSFS aircraft.'};
      this.setLvar(null);this.publishSession();
      void this.refresh().catch(()=>{});
    }else this.retryAircraftIfDue(sample,receivedAt);
  }
}
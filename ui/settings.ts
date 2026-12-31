import type { Profile, ValidationResult } from '../core/types';
import { ABOUT } from '../core/about-text';
import {
  addRow,
  cloneProfile,
  deleteRow,
  exportProfileJson,
  handleIndexOf,
  moveLabel,
  profileLabel,
  rebaseNativeSpeeds,
  rowForHandle,
  sanitizeId,
  transitionName,
  uniqueId,
} from '../core/profile';
import type { WsgDifference, WsgValue } from '../core/wsg';
import { knotsToUnit, msToKnots, formatSpeedField, heightToMetres, heightUnitLabel, metresToHeight, unitLabel, unitToKnots, type SpeedUnit, type WeightUnit, type WindUnit, formatWeightField, weightToKilograms, kilogramsToWeight } from '../core/units';
import { MAX_LABEL_CHARS, validateProfile } from '../core/validate';
import { deriveLink } from '../core/display-model';
import { canSaveWeightMode, liveWeight, profileForWeightMode, weightModeForProfile, type WeightMode } from '../core/weight';
import { clear, fmtNum, h, numberOrNull, setText, toggleClass } from './dom';
import type { App } from './app';
import type { PanelInstallStatus,PanelInstallResult,PanelDestination } from '../core/panel-install';

export interface ImportDraft {
  name: string;
  profile: Profile | null;
  errors: string[];
  validation: ValidationResult | null;
}

type Field = HTMLInputElement | HTMLSelectElement;

const WSG_UPDATE_TOOLTIP =
  'Updating replaces the flap names, transition speeds, hidden transitions, weights and Vne and stall speeds with the WeSimGlide values. The current version will be kept in the profiles folder as a copy named like as33-18-gf.json.20261205-090807.bak (the date and time are added); it is not shown in the profile list.';

export class SettingsView {
  readonly el: HTMLElement;
  private draft: Profile | null = null;
  private baseline: Profile | null = null;
  private transitionsAligned = true;
  private weightMode: WeightMode = 'manual';
  private previousWeights: Profile['weight_kg'] | null = null;
  private saveAsBtn: HTMLButtonElement | null = null;
  private validation: ValidationResult | null = null;
  private prefilled: number[] = [];
  private undo: { profile: Profile; what: string } | null = null;
  private fields: Record<string, Field> = {};
  private transNames: HTMLElement[] = [];
  private rowEls: HTMLElement[] = [];
  private saveBtn: HTMLButtonElement;
  private saveState: HTMLElement;
  private dirty = false;
  private disposed = false;
  private liveValidationContext = '';

  private profileBar: HTMLElement;
  private optionsBody: HTMLElement;
  private profileBody: HTMLElement;
  private profileRow: HTMLElement;
  private titlesRow: HTMLElement;
  private titlesOpen = false;
  private saveBar: HTMLElement;
  private profileStatus: HTMLElement;
  private profileTitleName: HTMLElement;
  private profileHint: HTMLElement;
  private banner: HTMLElement;
  private wsgBox: HTMLElement;
  /** Which offered profiles have their list of differences open, and which differences the pilot has unticked. */
  private wsgOpen: Record<string, boolean> = {};
  private wsgSkipped: Record<string, string[]> = {};
  private table: HTMLElement;
  private tools: HTMLElement;
  private panel: HTMLElement;
  private liveLine: HTMLElement;
  private validBox: HTMLElement;
  private advanced: HTMLElement;
  private appBox: HTMLElement;
  private topBox: HTMLElement;
  private dragStop: (() => void) | null = null;
  private aglInputs: HTMLInputElement[] = [];
  private aglUnits: HTMLElement[] = [];

  constructor(private app: App) {
    this.saveBtn = h('button', { class: 'fh-btn fh-save', type: 'button', disabled: true, onclick: () => void this.saveNow() }, 'Save') as HTMLButtonElement;
    this.saveState = h('span', { class: 'fh-savestate' });
    // Created once, so re-rendering their contents never collapses an open section.
    this.optionsBody = h('div', { class: 'fh-section-body' });
    this.profileRow = h('div', { class: 'fh-profilerow' });
    this.titlesRow = h('div', { class: 'fh-titlesbox' });
    // Shown in the title only while the section is collapsed (see styles.css).
    this.profileStatus = h('span', { class: 'fh-profile-status' });
    // The open profile's name, between "Profile" and its status, so it can be read with the section collapsed.
    this.profileTitleName = h('span', { class: 'fh-profile-title-name' });
    this.table = h('div', { class: 'fh-table' });
    this.tools = h('div', { class: 'fh-tools' });
    this.panel = h('div', { class: 'fh-subpanel' });
    // The profile row, flap table and its tools are persistent children, each refilled on its own.
    this.validBox = h('div', { class: 'fh-validbox' });
    // Save and its status: in the main window they sit in the Profile section's title, open or collapsed, so
    // they are always visible. The harness keeps them in its title bar.
    this.saveBar = h('span', { class: 'fh-savebar' }, this.saveState, this.saveBtn);
    this.profileBody = h('div', { class: 'fh-section-body' }, this.profileRow, this.titlesRow, this.table, this.tools, this.panel, this.validBox);
    this.profileHint = h('div', { class: 'fh-pbar-hint' });
    const profileTitle = h('summary', null, 'Profile', this.profileTitleName, this.profileStatus, app.info.mainWindow ? this.saveBar : null);
    const profileDetails = h('details', { class: 'fh-details fh-profile-details', open: app.settings.ui.profile_section_open }, profileTitle, this.profileBody) as HTMLDetailsElement;
    const optionsDetails = h('details', { class: 'fh-details fh-options-details', open: app.settings.ui.settings_section_open }, h('summary', null, 'Settings'), this.optionsBody) as HTMLDetailsElement;
    for (const [details, key] of [[optionsDetails, 'settings_section_open'], [profileDetails, 'profile_section_open']] as const) {
      const remember = () => {
        if (this.disposed || app.settings.ui[key] === details.open) return;
        app.settings.ui[key] = details.open;
        app.persistSoon();
      };
      // Publish the preference in the activation itself: the native toggle
      // event is queued and an immediate window close could otherwise lose it.
      details.querySelector('summary')!.addEventListener('click', event => {
        if (event.defaultPrevented || (event.target as Element).closest('button, a, input, select, textarea')) return;
        event.preventDefault();
        details.open = !details.open;
        remember();
      });
      details.addEventListener('toggle', remember);
    }
    this.profileBar = h(
      'div',
      { class: 'fh-pbar' },
      optionsDetails,
      profileDetails,
      this.profileHint,
    );
    this.banner = h('div', { class: 'fh-banner' });
    this.wsgBox = h('div', { class: 'fh-wsgoffer' });
    this.liveLine = h('div', { class: 'fh-liveline' });
    this.advanced = h('div', { class: 'fh-advanced' });
    this.appBox = h('div', { class: 'fh-appbox' });
    this.topBox = h('div', { class: 'fh-topbox' });

    const back = app.info.mainWindow ? null : h('button', { class: 'fh-btn fh-back', type: 'button', onclick: () => this.close() }, '← Back to display');

    this.el = h(
      'div',
      { class: 'fh-settings' },
      app.info.mainWindow ? null : h('div', { class: 'fh-sethead' }, back, h('div', { class: 'fh-settitle' }, 'Settings'), this.saveBar),
      this.topBox,
      this.liveLine,
      this.wsgBox,
      this.profileBar,
      this.banner,
      this.advanced,
      this.appBox,
      this.aboutSection(),
    );
  }

  /** Closes the titles list when the pilot clicks anywhere else. */
  private closeTitlesOnClickAway = (e: Event): void => {
    if (this.titlesOpen && !this.titlesRow.contains(e.target as Node)) this.setTitlesOpen(false);
  };

  private setTitlesOpen(open: boolean): void {
    this.titlesOpen = open;
    const box = this.titlesRow.querySelector('.fh-titlebox');
    if (box) toggleClass(box as HTMLElement, 'open', open);
    this.titlesRow.querySelector('.fh-titlebtn')?.setAttribute('aria-expanded', String(open));
  }

  async init(): Promise<void> {
    document.addEventListener('pointerdown', this.closeTitlesOnClickAway, true);
    await this.app.refreshMetas();
    if (this.disposed) return;
    const imp = this.app.consumeImport();
    if (this.app.unsaved) this.draft = cloneProfile(this.app.unsaved);
    else if (this.app.profile) this.draft = cloneProfile(this.app.profile);
    this.baseline = this.app.unsavedOrigin ? cloneProfile(this.app.unsavedOrigin.profile) : this.draft ? cloneProfile(this.draft) : null;
    this.transitionsAligned = this.app.unsavedOrigin?.transitionsAligned ?? true;
    this.weightMode = this.app.unsaved ? this.app.unsavedWeightMode : weightModeForProfile(this.draft);
    this.dirty = !!this.app.unsaved;
    this.revalidate();
    this.renderAll();
    this.renderWsgOffer();
    if (imp) this.setImport(imp);
    if (this.dirty) {
      toggleClass(this.saveState, 'dirty', true);
      setText(this.saveState, 'Unsaved');
    }
    this.paintSaveState();
    this.app.onModel = () => this.updateLive();
    this.updateLive();
  }

  dispose(): void {
    this.disposed = true;
    document.removeEventListener('pointerdown', this.closeTitlesOnClickAway, true);
    this.endDrag();
    if (this.dirty && this.draft) this.rememberDraft();
  }

  private close(): void {
    this.app.closeSettings();
  }

  // ------------------------------------------------------------------ Drafts

  private revalidate(): void {
    const activeDraft = !this.app.info.mainWindow || this.draft?.id === this.app.profile?.id;
    this.validation = this.draft ? validateProfile(this.draft, { liveHandleCount: activeDraft ? this.app.liveCount() : null, requireWeightAnchors: this.weightMode === 'live', speedUnit: this.app.displayUnits.units }) : null;
  }

  /** After any edit: re-validate and refresh field states. The file is written only from Save. */
  private edited(structural: boolean): void {
    this.revalidate();
    if (structural) this.renderTable();
    this.updateFieldStates();
    this.renderValidation();
    this.updateLive();
    this.dirty = !!this.draft && (!this.baseline || this.weightMode !== weightModeForProfile(this.baseline) ||
      exportProfileJson(this.draft) !== exportProfileJson(this.baseline));
    if (!this.dirty) this.transitionsAligned = true;
    this.rememberDraft();
    toggleClass(this.saveState, 'dirty', this.dirty);
    setText(this.saveState, this.dirty ? 'Unsaved' : '');
    this.paintSaveState();
  }

  private rememberDraft(): void {
    this.app.setUnsaved(this.dirty ? this.draft : null, this.weightMode,
      this.baseline ? { profile: this.baseline, transitionsAligned: this.transitionsAligned } : null);
  }

  async saveNow(): Promise<void> {
    const draft = this.draft;
    if (!draft || !canSaveWeightMode(draft, this.weightMode)) return;
    const d = profileForWeightMode(draft, this.weightMode);
    this.draft = d;
    const applied = !!(this.validation && this.validation.ok);
    const did = await this.app.saveProfile(d, this.weightMode);
    rebaseNativeSpeeds(d);
    this.baseline = cloneProfile(d);
    this.transitionsAligned = true;
    this.dirty = false;
    toggleClass(this.saveState, 'dirty', false);
    setText(this.saveState, applied && did ? 'Saved and applied' : applied ? 'Saved' : 'Saved as incomplete. Not applied: fix errors');
    this.paintSaveState();
    this.updateLive();
  }

  private paintSaveState(): void {
    const canSave = canSaveWeightMode(this.draft, this.weightMode);
    this.saveBtn.disabled = !this.dirty || !canSave;
    if (this.saveAsBtn) this.saveAsBtn.disabled = !canSave;
    toggleClass(this.saveBtn, 'dirty', this.dirty);
  }

  private setDraft(p: Profile | null): void {
    this.draft = p;
    this.baseline = p ? cloneProfile(p) : null;
    this.transitionsAligned = true;
    this.weightMode = weightModeForProfile(p);
    this.previousWeights = null;
    this.dirty = false;
    this.app.setUnsaved(null);
    this.prefilled = [];
    this.undo = null;
    clear(this.panel);
    this.revalidate();
    this.renderAll();
    this.paintSaveState();
  }

  private mutate(next: Profile, what?: string, prefilled?: number | null): void {
    if (!this.draft) return;
    if (what) this.undo = { profile: cloneProfile(this.draft), what };
    if (next.transitions.length !== this.draft.transitions.length) this.transitionsAligned = false;
    this.draft = next;
    this.prefilled = this.prefilled.filter(() => false);
    if (prefilled !== undefined && prefilled !== null) this.prefilled.push(prefilled);
    this.edited(true);
  }

  // --------------------------------------------------------------- Rendering

  private setUnits(unit: SpeedUnit): void {
    this.app.setSpeedUnit(unit);
    this.revalidate();
    this.renderValidation();
    this.renderProfileBar();
    this.renderTable();
    this.updateFieldStates();
  }

  private setHeight(unit: 'ft' | 'm'): void {
    this.app.setHeightUnit(unit);
    this.renderProfileBar();
    this.syncAglFields();
  }

  private syncAglFields(): void {
    const unit = this.app.displayUnits.height;
    const keys: Array<'bottom_m' | 'top_m' | 'low_m' | 'high_m'> = ['bottom_m', 'top_m', 'low_m', 'high_m'];
    for (let i = 0; i < this.aglInputs.length; i++) this.aglInputs[i].value = String(metresToHeight(this.app.settings.agl[keys[i]], unit));
    for (let i = 0; i < this.aglUnits.length; i++) setText(this.aglUnits[i], heightUnitLabel(unit));
  }

  launchUnitsChanged(): void {
    this.revalidate();
    this.renderValidation();
    this.renderProfileBar();
    this.renderTable();
    this.updateFieldStates();
    this.syncAglFields();
    this.updateLive();
  }

  private renderAll(): void {
    this.renderProfileBar();
    this.renderTitles();
    this.renderTable();
    this.renderTools();
    this.renderValidation();
    this.renderAdvanced();
    this.renderAppBox();
    this.updateFieldStates();
    this.updateLive();
  }

  private renderProfileBar(): void {
    const app = this.app;
    clear(this.optionsBody);
    clear(this.profileRow);
    clear(this.profileHint);
    const files = app.host.capabilities.files;
    const unit = app.displayUnits.units;
    const height = app.displayUnits.height;
    const unitBtn = (id: SpeedUnit, label: string) =>
      h('button', { class: 'fh-btn fh-unitbtn' + (unit === id ? ' on' : ''), type: 'button', disabled: app.launchUnits.units !== undefined, onclick: () => this.setUnits(id) }, label);
    const heightBtn = (id: 'ft' | 'm', label: string) =>
      h('button', { class: 'fh-btn fh-unitbtn' + (height === id ? ' on' : ''), type: 'button', disabled: app.launchUnits.height !== undefined, onclick: () => this.setHeight(id) }, label);
    const weight = app.displayUnits.weight_unit;
    const weightBtn = (id: WeightUnit) => h('button', { class: 'fh-btn fh-unitbtn' + (weight === id ? ' on' : ''), type: 'button', 'data-weight-unit': id, disabled: app.launchUnits.weight_unit !== undefined, onclick: () => { app.setWeightUnit(id); this.renderProfileBar(); this.renderTable(); this.updateFieldStates(); this.updateLive(); } }, id);
    const windBtn = (id: WindUnit, label: string) => h('button', { class: 'fh-btn fh-unitbtn' + (app.displayUnits.wind_unit === id ? ' on' : ''), type: 'button', disabled: app.launchUnits.wind_unit !== undefined, onclick: () => { app.setWindUnit(id); this.renderProfileBar(); } }, label);
    const shown = this.profileChooser();
    setText(this.profileTitleName, this.draft ? profileLabel(this.draft.id) : '');
    const u = app.settings.ui;
    const sw = (cls: string, on: boolean, label: string, set: (v: boolean) => void, enabled = true) =>
      h('label', { class: 'fh-slide' + (enabled ? '' : ' off') }, h('input', { type: 'checkbox', class: cls, 'aria-label': label, checked: on, disabled: !enabled, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', { class: 'fh-slidetrack' }, h('span', { class: 'fh-slideknob' })));
    const row = (label: string, control: HTMLElement, enabled = true) => h('div', { class: 'fh-optrow' }, h('span', { class: 'fh-unitlab' + (enabled ? '' : ' off') }, label), control);
    const toggles = h('div', { class: 'fh-toggles' }, h('div', { class: 'fh-optrow' }, h('span', { class: 'fh-unitlab' }, 'Speed'), h('span', { class: 'fh-units' }, unitBtn('kt', 'kt'), unitBtn('kmh', 'km/h'), unitBtn('mph', 'mph'))), h('div', { class: 'fh-optrow' }, h('span', { class: 'fh-unitlab' }, 'Altitude'), h('span', { class: 'fh-units fh-height' }, heightBtn('ft', 'ft'), heightBtn('m', 'm'))), row('Weight', h('span', { class: 'fh-units' }, weightBtn('kg'), weightBtn('lb'))), row('Wind units', h('span', { class: 'fh-units' }, windBtn('auto', 'Follow airspeed'), windBtn('kt', 'kt'), windBtn('mps', 'm/s'))), row('VNE ribbon scale', h('span', { class: 'fh-vne-row' }, h('select', { class: 'fh-in fh-vne-scale', 'aria-label': 'VNE ribbon scale', onchange: (e: Event) => { app.setVneRibbonScale((e.target as HTMLSelectElement).value === 'fixed' ? 'fixed' : 'dynamic'); this.renderProfileBar(); } }, h('option', { value: 'dynamic', selected: u.vne_ribbon_scale !== 'fixed' }, 'Dynamic IAS limit'), h('option', { value: 'fixed', selected: u.vne_ribbon_scale === 'fixed' }, 'Fixed scale')), h('span', { class: 'fh-unitlab fh-beside' + (u.vne_ribbon_scale === 'fixed' ? '' : ' off') }, 'Show TAS marker'), sw('fh-show-tas', u.show_tas_extension, 'Show TAS marker', (v) => app.setShowTasExtension(v), u.vne_ribbon_scale === 'fixed'))), row('Show all flap transitions', sw('fh-show-all-transitions', u.show_all_flap_transitions, 'Show all flap transitions (where valid speeds exist)', (v) => { const focused = document.activeElement?.classList.contains('fh-show-all-transitions'); app.setShowAllFlapTransitions(v); this.renderProfileBar(); if (focused) this.profileBar.querySelector<HTMLInputElement>('.fh-show-all-transitions')?.focus(); })), row('Group hidden flap labels', sw('fh-group-hidden-labels', u.group_hidden_flap_labels, 'Group hidden flap labels', (v) => app.setGroupHiddenFlapLabels(v), !u.show_all_flap_transitions), !u.show_all_flap_transitions), row('Simple flap indicator', sw('fh-simple-flap', u.simple_flap, 'Simple flap indicator', (v) => { const focused = document.activeElement?.classList.contains('fh-simple-flap'); app.setSimpleFlap(v); this.renderProfileBar(); if (focused) this.profileBar.querySelector<HTMLInputElement>('.fh-simple-flap')?.focus(); })), row('Flap transitions', sw('fh-show-transitions', u.show_transitions, 'Flap transitions', (v) => app.setShowTransitions(v), !u.simple_flap), !u.simple_flap), row('Highlight suggested flap', sw('fh-highlight-recommended', u.highlight_recommended, 'Highlight suggested flap', (v)=>app.setHighlightRecommended(v))), row('Weight / ballast bar', sw('fh-show-ballast', u.show_ballast, 'Weight / ballast bar', (v) => app.setShowBallast(v))), h('div', { class: 'fh-optrow' }, h('span', { class: 'fh-unitlab' }, 'AGL bar'), sw('fh-show-agl', u.show_agl, 'AGL bar', (v) => { app.setShowAgl(v); this.renderProfileBar(); }), h('span', { class: 'fh-unitlab fh-beside' + (u.show_agl ? '' : ' off') }, 'Wind speed'), sw('fh-show-wind', u.show_wind, 'Wind speed', (v) => app.setShowWind(v), u.show_agl)),
      // Only the desktop app fetches profiles, and only at startup.
      app.info.mainWindow ? this.wsgStartupRow(row, sw) : null);
    this.saveAsBtn = files ? h('button', { class: 'fh-btn fh-saveas', type: 'button', disabled: !canSaveWeightMode(this.draft, this.weightMode), onclick: () => void this.saveAs() }, 'Save As...') as HTMLButtonElement : null;
    const profile = h('div', { class: 'fh-prow' }, h('label', null, 'Profile'), shown, this.saveAsBtn, app.host.capabilities.openFolder ? h('button', { class: 'fh-btn', type: 'button', onclick: () => app.host.openProfilesFolder() }, 'Open profiles folder') : null);
    this.optionsBody.appendChild(toggles);
    if (Object.keys(app.launchUnits).length) this.optionsBody.appendChild(h('div', { class: 'fh-hint' }, 'Launch-supplied units are locked for this session. Your standalone preferences are retained.'));
    this.profileRow.appendChild(profile);
    // Outside the sections, so the instruction stays visible while they are collapsed.
    if (!this.draft) {
      this.profileHint.appendChild(h('div', { class: 'fh-hint' }, 'No profile yet. Drag a profile file onto this window to start.'));
    }
  }

  /**
   * The simulator aircraft titles that select this profile, as a dropdown list. Each title has an x at its left to remove
   * it, and the last row of the list adds one. Both buttons sit at the left of their rows. A title matches when the simulator's aircraft title contains it,
   * ignoring case, so "AS 33" covers every AS 33 livery.
   */
  private renderTitles(): void {
    clear(this.titlesRow);
    const d = this.draft;
    if (!d) return;
    const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' });
    const titles = d.match.title_contains.slice().sort(byName);
    const input = h('input', { class: 'fh-in fh-title-input', type: 'text', placeholder: 'Add aircraft to apply this profile to, e.g. AS 33', 'aria-label': 'New aircraft title' }) as HTMLInputElement;
    const refocus = (): void => { this.titlesRow.querySelector<HTMLElement>('.fh-title-input')?.focus(); };
    const add = (): void => {
      const v = input.value.trim();
      if (!v) return;
      if (!titles.some((t) => t.toLowerCase() === v.toLowerCase())) { d.match.title_contains = [...titles, v].sort(byName); this.edited(false); }
      this.renderTitles();
      refocus();
    };
    input.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    const remove = (title: string): void => {
      d.match.title_contains = titles.filter((t) => t !== title);
      this.edited(false);
      this.renderTitles();
      refocus();
    };
    const items = titles.map((t) => h('li', { class: 'fh-title-item' },
      h('button', { class: 'fh-title-remove', type: 'button', title: 'Remove', 'aria-label': 'Remove ' + t, onclick: () => remove(t) }, '\u00d7'),
      h('span', null, t)));
    const list = h('ul', { class: 'fh-titlelist' }, ...items,
      h('li', { class: 'fh-title-addrow' }, h('button', { class: 'fh-btn fh-title-add', type: 'button', onclick: add }, 'Add'), input));
    // A button, not a details/summary: this sits inside the Profile section's own details.
    const shown = h('button', { class: 'fh-titlebtn', type: 'button', 'aria-label': 'Aircraft titles', 'aria-expanded': String(this.titlesOpen) },
      titles.length ? titles.join(', ') : 'None');
    const box = h('div', { class: 'fh-titlebox' + (this.titlesOpen ? ' open' : '') }, shown, list);
    shown.onclick = () => this.setTitlesOpen(!this.titlesOpen);
    box.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Escape' && this.titlesOpen) { this.setTitlesOpen(false); shown.focus(); } };
    const label = h('label', { title: 'Simulator aircraft titles that select this profile. A title matches when the aircraft\'s title contains it, ignoring case.' }, 'Matches aircraft');
    this.titlesRow.appendChild(h('div', { class: 'fh-prow fh-titlesrow' }, label, box));
  }

  /** Dropdown of the stored profiles, like the Demo's. Null when there is nothing to choose and nothing open. */
  private profileChooser(): HTMLElement | null {
    const ids: string[] = [];
    for (const m of this.app.metas) ids.push(m.id);
    const current = this.draft ? this.draft.id : '';
    // An open profile that is not saved in the folder yet still has to be shown.
    if (current && ids.indexOf(current) < 0) ids.push(current);
    if (!ids.length) return null;
    const sel = h('select', { class: 'fh-select fh-profilename', 'aria-label': 'Profile', onchange: () => this.chooseProfile(sel.value) },
      ...(current ? [] : [h('option', { value: '' }, 'No Profile')]),
      ...ids.map((id) => h('option', { value: id }, profileLabel(id)))) as HTMLSelectElement;
    sel.value = current;
    return sel;
  }

  /** Switch to a stored profile. Unsaved edits are only dropped after the pilot agrees. */
  private chooseProfile(id: string): void {
    if (!id || (this.draft && id === this.draft.id)) return;
    const open = async (): Promise<void> => {
      this.closeImport();
      await this.app.activate(id, true);
      if (this.app.profile && this.app.profile.id === id) this.setDraft(cloneProfile(this.app.profile));
      else this.renderProfileBar();
    };
    this.openUnlessUnsaved(id, open);
  }

  /** Runs `open` at once, or after the pilot agrees to lose edits that have not been saved. */
  private openUnlessUnsaved(id: string, open: () => Promise<void>): void {
    if (!this.dirty && !this.app.unsaved) { void open(); return; }
    this.closeImport();
    toggleClass(this.banner, 'on', true);
    this.banner.appendChild(
      h('div', { class: 'fh-importbox' },
        h('div', { class: 'fh-importtitle' }, 'Discard unsaved changes?'),
        h('div', { class: 'fh-importmsg' }, 'Opening "' + profileLabel(id) + '" will lose the changes you have not saved.'),
        h('div', { class: 'fh-importbtns' },
          h('button', { class: 'fh-btn fh-discard', type: 'button', onclick: () => { this.closeImport(); this.renderProfileBar(); } }, 'Keep editing'),
          h('button', { class: 'fh-btn fh-accept', type: 'button', onclick: () => void open() }, 'Discard changes'))));
  }

  private fieldInput(path: string, value: string, opts: { cls?: string; placeholder?: string; type?: string; step?: string; onInput: (text: string) => boolean | void; label?: string }): HTMLInputElement {
    const inp = h('input', {
      class: 'fh-in ' + (opts.cls ?? ''),
      type: opts.type ?? 'number',
      step: opts.step ?? '0.1',
      value,
      placeholder: opts.placeholder ?? '',
      'aria-label': opts.label ?? path,
      'data-path': path,
      oninput: (e: Event) => {
        const el = e.target as HTMLInputElement;
        if (opts.onInput(el.value) === false) return;
        const idx = this.prefilled.indexOf(parseTransitionIndex(path));
        if (idx >= 0 && path.indexOf('transitions[') === 0) this.prefilled.splice(idx, 1);
        this.edited(false);
      },
    }) as HTMLInputElement;
    this.fields[path] = inp;
    return inp;
  }

  /** Compare display-domain values before converting. Restoring the original
   * displayed value restores the exact original working value, not a new
   * round trip through a rounded display unit. */
  private numericEdit(text: string, current: number | null, original: number | null | undefined,
    format: (value: number | null) => string, convert: (value: number) => number, set: (value: number | null) => void,
    roundInput: (value: number) => number = value => value): boolean {
    const parsed = numberOrNull(text);
    const typed = parsed === null ? null : roundInput(parsed);
    if (typed === numberOrNull(format(current))) return false;
    const next = original !== undefined && typed === numberOrNull(format(original))
      ? original : typed === null ? null : convert(typed);
    if (next === current) return false;
    set(next);
    return true;
  }

  private renderTable(): void {
    clear(this.table);
    this.fields = {};
    this.transNames = [];
    this.rowEls = [];
    const d = this.draft;
    if (!d) return;
    const n = d.flaps.length;

    const unit = this.app.displayUnits.units;
    const fieldSpeed=(value:number|null)=>value===null?'':String(Math.round(knotsToUnit(value,unit)*10)/10);
    const roundSpeed = (value: number) => Math.round(value*10)/10;
    const savedSpeed = (path: string) => path === 'vs_min' ? this.baseline?.vs_min :
      this.transitionsAligned ? this.baseline?.transitions[parseTransitionIndex(path)] : undefined;
    const editSpeed = (s: Profile['vs_min'], path: string, end: 'no_ballast_kt'|'max_ballast_kt', text: string) => {
      const saved = savedSpeed(path);
      const native = s.native_ms?.[end];
      // Structural inserts/deletes can change indices. Native provenance
      // stays with the individual speed object, never with an old row index.
      const original = saved ? saved[end] : native !== undefined ? msToKnots(native) : undefined;
      return this.numericEdit(text, s[end], original, fieldSpeed, value=>unitToKnots(value,unit), value=>{s[end]=value;}, roundSpeed);
    };
    // Focus changes presentation only. Never route the rounded idle value
    // through the input/change handler, and read the current draft on blur.
    const speedInput = (path: string, get: () => Profile['vs_min'], end: 'no_ballast_kt'|'max_ballast_kt', label: string, placeholder = '') => {
      const idle = () => formatSpeedField(get()[end], unit);
      const inp = this.fieldInput(path + '.' + end, idle(), {
        cls: 'fh-speed', step: '0.1', placeholder, label,
        onInput: t => editSpeed(get(), path, end, t),
      });
      inp.addEventListener('focus', () => { inp.value = fieldSpeed(get()[end]); });
      inp.addEventListener('blur', () => { inp.value = idle(); });
      return inp;
    };
    const weightUnit = this.app.displayUnits.weight_unit;
    const editWeight = (end: 'light'|'heavy', text: string) => this.numericEdit(text, d.weight_kg[end], this.baseline?.weight_kg[end],
      value=>formatWeightField(value,weightUnit), value=>weightToKilograms(value,weightUnit), value=>{d.weight_kg[end]=value;});
    const withUnit = (inp: HTMLInputElement, text = unitLabel(unit), cls = '') => h('span', { class: 'fh-speedbox' + cls }, inp, h('span', { class: 'fh-insuffix', 'aria-hidden': 'true' }, h('span', {}, text)));
    const [lightName, heavyName] = this.weightMode === 'live' ? ['Min weight', 'Max weight'] : ['No ballast', 'Max ballast'];
    const speedRow = (title: string, cls: string, nameEl: HTMLElement | null, get: () => { no_ballast_kt: number | null; max_ballast_kt: number | null }, path: string, isEnd: boolean) => {
      return h(
        'div',
        { class: 'fh-erow fh-speedrow ' + cls },
        nameEl ?? h('div', { class: 'fh-rowname' }, title),
        h('label', { class: 'fh-sub' }, lightName),
        withUnit(speedInput(path, get, 'no_ballast_kt', title + ' ' + lightName)),
        h('label', { class: 'fh-sub' }, heavyName),
        withUnit(speedInput(path, get, 'max_ballast_kt', title + ' ' + heavyName, isEnd ? 'same' : '')),
      );
    };

    const mode = h('select', { class: 'fh-in fh-weight-mode', 'aria-label': 'Flying weight mode', onchange: (e: Event) => this.selectWeightMode((e.target as HTMLSelectElement).value as WeightMode) },
      h('option', { value: 'manual' }, 'Manual ballast slider'), h('option', { value: 'live' }, 'Live flying weight')) as HTMLSelectElement;
    // The DOM helper sets value before appending options; select explicitly afterwards.
    mode.value = this.weightMode;
    const modeRow = h('div', { class: 'fh-erow fh-moderow' }, h('label', { class: 'fh-rowname fh-fieldlab' }, 'Weight mode'), mode);
    this.table.appendChild(modeRow);
    if (this.weightMode === 'live') modeRow.append(
      h('label', { class: 'fh-sub fh-weightlab' }, 'Light'),
      withUnit(this.fieldInput('weight_kg.light', formatWeightField(d.weight_kg.light, this.app.displayUnits.weight_unit), { cls: 'fh-speed', step: '1', label: 'Light flying weight (' + this.app.displayUnits.weight_unit + ')', onInput: (t) => editWeight('light', t) }), this.app.displayUnits.weight_unit, ' fh-weightbox'),
      h('label', { class: 'fh-sub' }, 'Heavy'),
      withUnit(this.fieldInput('weight_kg.heavy', formatWeightField(d.weight_kg.heavy, this.app.displayUnits.weight_unit), { cls: 'fh-speed', step: '1', label: 'Heavy flying weight (' + this.app.displayUnits.weight_unit + ')', onInput: (t) => editWeight('heavy', t) }), this.app.displayUnits.weight_unit, ' fh-weightbox'));
    this.table.appendChild(h('div', { class: 'fh-hint fh-weighthint' }, this.weightMode === 'live' ? 'Enter both positive loaded weights (Light below Heavy) before saving. The display uses live MSFS aircraft weight.' : 'No flying weights are required. The display uses the saved manual slider position with the No ballast and Max ballast speeds.'));
    // Built slowest first (the profile's order), then shown fastest at the top.
    const rows: HTMLElement[] = [speedRow('Min (stall)', 'fh-minrow', null, () => d.vs_min, 'vs_min', true)];

    d.flaps.forEach((row, i) => {
      const labelIn = this.fieldInput(`flaps[${i}].label`, row.label, {
        cls: 'fh-lbl',
        type: 'text',
        label: 'Flap ' + (i + 1) + ' label',
        onInput: (t) => {
          row.label = t;
          this.transNames.forEach((el, k) => setText(el, 'Transition ' + transitionName(d, k)));
        },
      });
      labelIn.setAttribute('maxlength', String(MAX_LABEL_CHARS));
      const frow = h(
        'div',
        { class: 'fh-erow fh-frow', 'data-handle': String(handleIndexOf(d, i)), title: 'Drag to reorder' },
        h('span', { class: 'fh-grip', 'aria-hidden': 'true' }, '\u2630'),
        h('label', { class: 'fh-sub' }, 'Label'),
        labelIn,
        h('span', { class: 'fh-sub fh-simidx' }, 'Sim index: ' + handleIndexOf(d, i)),
        h('span', { class: 'fh-rowbtns' },
          h('button', { class: 'fh-btn fh-remove', type: 'button', title: 'Remove this flap row', 'aria-label': 'Remove row', onclick: () => this.mutate(deleteRow(d, i), 'Deleted row "' + row.label + '"') }, '\u00d7'),
        ),
      );
      this.armRowDrag(frow, i);
      this.rowEls.push(frow);
      rows.push(frow);
      if (i < n - 1) {
        const nameEl = h('div', { class: 'fh-rowname fh-transname' }, 'Transition ' + transitionName(d, i));
        this.transNames.push(nameEl);
        const trow = speedRow('T' + (i + 1), 'fh-trow', nameEl, () => d.transitions[i], `transitions[${i}]`, false);
        if (this.prefilled.indexOf(i) >= 0) trow.classList.add('prefilled');
        // Keep the field nodes and draft values intact while a divider is hidden.
        const speedFields = Array.from(trow.children).slice(1) as HTMLElement[];
        const paint = (shown: boolean) => {
          toggleClass(trow, 'fh-transition-hidden', !shown);
          for (const field of speedFields) {
            field.hidden = !shown;
            const input = field.querySelector('input');
            if (input) input.disabled = !shown;
          }
        };
        nameEl.id = `fh-transition-name-${i}`;
        const labelId = `fh-transition-show-${i}`;
        const shown = d.transitions[i].exclude_from_display !== true;
        const check = h('input', { type: 'checkbox', role: 'switch', class: 'fh-show-divider', checked: shown,
          'aria-labelledby': labelId + ' ' + nameEl.id, onchange: (e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            d.transitions[i].exclude_from_display = !on;
            paint(on);
            this.edited(false);
          } });
        const control = h('label', { class: 'fh-transition-toggle', title: 'Turn off to merge adjacent flap bands without deleting transition speeds' },
          h('span', { id: labelId, hidden: true }, 'Show divider'),
          h('span', { class: 'fh-slide' }, check, h('span', { class: 'fh-slidetrack', 'aria-hidden': 'true' }, h('span', { class: 'fh-slideknob' }))));
        trow.insertBefore(control, trow.firstChild);
        paint(shown);
        rows.push(h('div', { class: 'fh-twrap' }, trow));
      }
    });
    if (n > 0) {
      rows.push(h(
        'div',
        { class: 'fh-erow fh-speedrow fh-maxrow' },
        h('div', { class: 'fh-rowname' }, 'Max (Vne TAS)'),
        h('div', { class: 'fh-vneval' },
          withUnit(this.fieldInput('vne', formatSpeedField(d.vne, unit), {
            cls: 'fh-speed',
            step: '1',
            label: 'Max (Vne)',
            onInput: (t) => this.numericEdit(t,d.vne,this.baseline?.vne,value=>formatSpeedField(value,unit),
              value=>unitToKnots(value,unit),value=>{d.vne=value;}),
          })),
        ),
      ));
      for (let k = rows.length - 1; k >= 0; k--) this.table.appendChild(rows[k]);
    } else {
      this.table.appendChild(rows[0]);
      this.table.appendChild(h('div', { class: 'fh-hint' }, 'No flap rows: the display shows "no flaps". Add a row to start.'));
    }
  }

  private selectWeightMode(mode: WeightMode): void {
    if (!this.draft || mode === this.weightMode || (mode !== 'manual' && mode !== 'live')) return;
    if (mode === 'manual') {
      this.previousWeights = { ...this.draft.weight_kg };
      this.draft.weight_kg = { light: null, heavy: null };
    } else if (this.previousWeights) {
      this.draft.weight_kg = { ...this.previousWeights };
    }
    this.weightMode = mode;
    this.edited(true);
    this.table.querySelector<HTMLElement>('.fh-weight-mode')?.focus();
  }

  /** Drag a row (anywhere but its text field or buttons) to move its label. Mouse and touch only. */
  private armRowDrag(row: HTMLElement, from: number): void {
    const start = (clientX: number, clientY: number, target: EventTarget | null) => {
      if (this.dragStop || overControl(target)) return;
      let moved = false;
      let drop = from;
      let ghost: HTMLElement | null = null;
      let slots: number[] | null = null;
      let gap = 0;
      const move = (x: number, y: number) => {
        if (!moved && Math.abs(y - clientY) < 4) return;
        if (!slots) {
          const rect = row.getBoundingClientRect();
          gap = Math.round(rect.height + 6);
          slots = this.rowEls.map((el) => {
            const r = el.getBoundingClientRect();
            return r.top + r.height / 2;
          });
        }
        moved = true;
        drop = nearestSlot(slots, y);
        toggleClass(row, 'fh-dragging', true);
        // Rows are shown fastest first, so a faster target (higher index) opens above, a slower one below.
        this.rowEls.forEach((el, k) => {
          const open = k === drop && k !== from;
          toggleClass(el, 'fh-drop', open);
          el.style.marginTop = open && k > from ? gap + 'px' : '';
          el.style.marginBottom = open && k < from ? gap + 'px' : '';
        });
        ghost = placeGhost(row, ghost, x, y);
      };
      const finish = () => {
        this.dragStop = null;
        window.removeEventListener('mousemove', onMouse);
        window.removeEventListener('mouseup', finish);
        row.removeEventListener('touchmove', onTouch);
        row.removeEventListener('touchend', finish);
        if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
        if (moved && drop !== from && this.draft) this.mutate(moveLabel(this.draft, from, drop));
        else {
          toggleClass(row, 'fh-dragging', false);
          this.rowEls.forEach((el) => {
            toggleClass(el, 'fh-drop', false);
            el.style.marginTop = '';
            el.style.marginBottom = '';
          });
        }
      };
      const onMouse = (e: MouseEvent) => move(e.clientX, e.clientY);
      const onTouch = (e: TouchEvent) => {
        if (e.touches[0]) move(e.touches[0].clientX, e.touches[0].clientY);
        e.preventDefault();
      };
      this.dragStop = finish;
      window.addEventListener('mousemove', onMouse);
      window.addEventListener('mouseup', finish);
      // On the row, not the window: a window touch listener cannot cancel scrolling.
      row.addEventListener('touchmove', onTouch);
      row.addEventListener('touchend', finish);
    };
    row.addEventListener('mousedown', (e) => {
      if (overControl(e.target)) return;
      e.preventDefault();
      start(e.clientX, e.clientY, e.target);
    });
    row.addEventListener('touchstart', (e) => {
      if (overControl(e.target) || !e.touches[0]) return;
      e.preventDefault();
      start(e.touches[0].clientX, e.touches[0].clientY, e.target);
    });
  }

  private endDrag(): void {
    if (this.dragStop) this.dragStop();
  }


  private renderTools(): void {
    clear(this.tools);
    const d = this.draft;
    if (!d) return;
    const btn = (text: string, cls: string, fn: () => void) => h('button', { class: 'fh-btn ' + cls, type: 'button', onclick: fn }, text);
    this.tools.appendChild(btn('+ Add flap row', 'fh-addrow', () => { const r = addRow(d); this.mutate(r.profile, undefined, r.prefilled); }));
    if (this.undo) this.tools.appendChild(btn('Undo: ' + this.undo.what, 'fh-undo', () => this.doUndo()));
  }

  private doUndo(): void {
    if (!this.undo) return;
    this.draft = this.undo.profile;
    this.undo = null;
    this.prefilled = [];
    this.edited(true);
    this.renderTitles();
    this.renderTools();
  }

  private renderValidation(): void {
    clear(this.validBox);
    this.renderTools();
    const v = this.validation;
    clear(this.profileStatus);
    this.profileStatus.className = 'fh-profile-status';
    if (!v || !this.draft) return;
    const head = v.errors.length
      ? `Not applied: fix ${v.errors.length} error${v.errors.length === 1 ? '' : 's'}` + (v.warnings.length ? `, ${v.warnings.length} warning${v.warnings.length === 1 ? '' : 's'}` : '')
      : v.warnings.length
        ? `Valid, ${v.warnings.length} warning${v.warnings.length === 1 ? '' : 's'}`
        : 'Valid';
    this.profileStatus.className = 'fh-profile-status ' + (v.errors.length ? 'err' : v.warnings.length ? 'warn' : 'ok');
    setText(this.profileStatus, head);
    this.validBox.appendChild(h('div', { class: 'fh-validhead ' + (v.errors.length ? 'err' : v.warnings.length ? 'warn' : 'ok') }, 'Validation: ' + head));
    const list = h('ul', { class: 'fh-issues' });
    v.issues.forEach((i) => list.appendChild(h('li', { class: i.level }, i.message)));
    this.validBox.appendChild(list);
  }

  private updateFieldStates(): void {
    const v = this.validation;
    for (const path of Object.keys(this.fields)) {
      const el = this.fields[path];
      const issues = v ? v.issues.filter((i) => i.path === path) : [];
      const err = issues.some((i) => i.level === 'error');
      const warn = !err && issues.length > 0;
      toggleClass(el, 'err', err);
      toggleClass(el, 'warn', warn);
      el.title = issues.map((i) => i.message).join('\n');
    }
  }

  /** Cheap per-sample update: the live line. */
  updateLive(): void {
    const app = this.app;
    const d = this.draft;
    const s = app.lastSample;
    const editingOther = app.info.mainWindow && !!d && d.id !== app.profile?.id;
    if (app.info.mainWindow) {
      const context = (d?.id ?? '') + ':' + (editingOther ? 'inactive' : app.liveCount());
      if (context !== this.liveValidationContext) {
        this.liveValidationContext = context;
        this.revalidate();
        this.updateFieldStates();
        this.renderValidation();
      }
    }
    let live = 'Live: no sim data';
    let liveIdx: number | null = null;
    if (s && s.connected && s.flapIndex !== null) {
      liveIdx = Math.round(s.flapIndex);
      const row = !editingOther && d ? d.flaps[rowForHandle(d, liveIdx)] : undefined;
      live = `Live: handle index ${liveIdx}` + (s.flapCount !== null ? ` of ${s.flapCount}` : '') + (row ? ` [flap "${row.label}"]` : '');
    }
    const kg = liveWeight(null, s, deriveLink(s, app.lastRx, Date.now()) === 'live').kg;
    const weight = kg === null ? 'unavailable' : `${Math.round(kilogramsToWeight(kg, app.displayUnits.weight_unit))} ${app.displayUnits.weight_unit}`;
    setText(this.liveLine, `${live} · Aircraft weight: ${weight}`);
    if (editingOther) this.liveLine.textContent += ' | Active flight profile: ' + (app.profile ? profileLabel(app.profile.id) : 'waiting') + ' (editing a separate draft)';
    this.rowEls.forEach((r) => toggleClass(r, 'live', !editingOther && liveIdx !== null && r.getAttribute('data-handle') === String(liveIdx)));
  }

  // ------------------------------------------------------------ Advanced page

  private renderAdvanced(): void {
    clear(this.advanced);
    const d = this.draft;
    if (!d) return;
    const num = (label: string, get: () => number | null, set: (v: number | null) => void, step = '1', ph = '') =>
      h('div', { class: 'fh-arow' }, h('label', null, label), h('input', { class: 'fh-in', type: 'number', step, value: fmtNum(get()), placeholder: ph, oninput: (e: Event) => { set(numberOrNull((e.target as HTMLInputElement).value)); this.edited(false); } }));
    const text = (label: string, get: () => string, set: (v: string) => void, ph = '') =>
      h('div', { class: 'fh-arow' }, h('label', null, label), h('input', { class: 'fh-in fh-wide', type: 'text', value: get(), placeholder: ph, oninput: (e: Event) => { set((e.target as HTMLInputElement).value); this.edited(false); } }));

    const height = this.app.displayUnits.height;
    this.aglInputs = [];
    this.aglUnits = [];
    const aglField = (label: string, key: 'bottom_m' | 'top_m' | 'low_m' | 'high_m') => {
      const input = h('input', { class: 'fh-in', type: 'number', min: '0', step: '1', value: String(metresToHeight(this.app.settings.agl[key], height)), oninput: (e: Event) => { const v = numberOrNull((e.target as HTMLInputElement).value); if (v === null || v < 0) return; this.app.setAglEdge(key, heightToMetres(v, this.app.displayUnits.height)); } }) as HTMLInputElement;
      const unitEl = h('span', { class: 'fh-pct' }, heightUnitLabel(height));
      this.aglInputs.push(input);
      this.aglUnits.push(unitEl);
      return h('span', { class: 'fh-aglfield' }, h('label', null, label), input, unitEl);
    };
    const body = h('div', { class: 'fh-advbody' },
      h('div', { class: 'fh-subtitle' }, 'Display'),
      num('Marker smoothing (ms, 0 = off)', () => d.marker_smoothing_ms, (v) => { d.marker_smoothing_ms = Math.max(0, v ?? 0); }, '50'),
      h('div', { class: 'fh-arow' }, h('label', null, 'Bar shading'), h('label', { class: 'fh-slide' }, h('input', { type: 'checkbox', class: 'fh-bar-shading', 'aria-label': 'Bar shading', checked: this.app.settings.ui.bar_shading, onchange: (e: Event) => this.app.setBarShading((e.target as HTMLInputElement).checked) }), h('span', { class: 'fh-slidetrack' }, h('span', { class: 'fh-slideknob' })))),
      h('div', { class: 'fh-subtitle' }, 'AGL bar'),
      h('div', { class: 'fh-sub' }, 'The bar runs from Bottom to Top and turns green from Low to High.'),
      h('div', { class: 'fh-arow' }, aglField('Bottom', 'bottom_m'), aglField('Top', 'top_m')),
      h('div', { class: 'fh-arow' }, aglField('Low', 'low_m'), aglField('High', 'high_m')),
      h('div', { class: 'fh-subtitle' }, 'Manual ballast fallback (profiles without both flying weights)'),
      h('div', { class: 'fh-arow' }, h('label', null, 'Default ballast'), h('input', { class: 'fh-in', type: 'number', min: '0', max: '100', step: '5', value: String(Math.round(d.ballast.default_fraction * 100)), oninput: (e: Event) => { const v = numberOrNull((e.target as HTMLInputElement).value); d.ballast.default_fraction = Math.max(0, Math.min(100, v ?? 0)) / 100; this.edited(false); } }), h('span', { class: 'fh-pct' }, '%')),
      h('div', { class: 'fh-arow' }, h('label', null, 'Drag snap'), h('input', { class: 'fh-in', type: 'number', min: '0', max: '100', step: '1', value: String(Math.round(d.ballast.drag_snap * 100)), oninput: (e: Event) => { const v = numberOrNull((e.target as HTMLInputElement).value); d.ballast.drag_snap = Math.max(0, Math.min(100, v ?? 0)) / 100; this.edited(false); } }), h('span', { class: 'fh-pct' }, '%')),
      h('div', { class: 'fh-subtitle' }, 'Aircraft'),
      text('Notes', () => d.notes, (v) => { d.notes = v; }),
    );
    const details = h('details', { class: 'fh-details' }, h('summary', null, 'Advanced'), body);
    this.advanced.appendChild(details);
  }

  /** The startup switch, with a Check now button (and its result) that works whatever the switch says. */
  private wsgStartupRow(
    row: (label: string, control: HTMLElement) => HTMLElement,
    sw: (cls: string, on: boolean, label: string, set: (v: boolean) => void) => HTMLElement,
  ): HTMLElement {
    const app = this.app;
    const result = h('span', { class: 'fh-wsg-result', role: 'status' });
    const check = h('button', { class: 'fh-btn fh-wsg-check', type: 'button', onclick: async () => {
      check.disabled = true;
      setText(result, 'Checking…');
      const r = await app.checkWsgNow();
      check.disabled = false;
      setText(result, r.error ?? (r.missing + r.changed ? '' : 'Everything is up to date'));
    } }) as HTMLButtonElement;
    check.textContent = 'Check now';
    const tools = h('span', { class: 'fh-wsg-tools' }, check, result);
    const label = 'Download new profiles from WeSimGlide at startup';
    return row(label, h('span', { class: 'fh-wsg-control' },
      sw('fh-wsg-startup', app.settings.ui.wsg_download_on_startup, label, (v) => app.setWsgDownloadOnStartup(v)), tools));
  }

  private renderAppBox(): void {
    clear(this.appBox);
    const app = this.app;
    const caps = app.host.capabilities;
    const u = app.settings.ui;
    const rows: HTMLElement[] = [];
    if (caps.opacity) {
      const pct = h('span', { class: 'fh-pct fh-opacity-pct' }, Math.round(u.opacity * 100) + '%');
      rows.push(h('div', { class: 'fh-arow' }, h('label', null, 'Panel opacity'), h('input', { type: 'range', min: '0.1', max: '1', step: '0.05', value: String(u.opacity), oninput: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); pct.textContent = Math.round(v * 100) + '%'; app.setOpacity(v); } }), pct));
    }
    if (caps.files) {
      const bgBtn = (dark: boolean, label: string) => h('button', { class: 'fh-btn fh-segbtn fh-panel-bg-' + (dark ? 'dark' : 'clear') + (u.panel_background === dark ? ' on' : ''), type: 'button', 'aria-pressed': String(u.panel_background === dark), onclick: () => {
        app.setPanelBackground(dark);
        for (const b of Array.from(bgGroup.children) as HTMLElement[]) { const on = b.classList.contains('fh-panel-bg-dark') === dark; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
      } }, label);
      const bgGroup = h('span', { class: 'fh-units' }, bgBtn(true, 'Dark'), bgBtn(false, 'Transparent'));
      rows.push(h('div', { class: 'fh-arow' }, h('label', null, 'In-sim panel background'), bgGroup));
    }
    if (caps.alwaysOnTop) rows.push(h('div', { class: 'fh-arow' }, h('label', { class: 'fh-check' }, h('input', { type: 'checkbox', class: 'fh-aot', checked: u.always_on_top, onchange: (e: Event) => app.setAlwaysOnTop((e.target as HTMLInputElement).checked) }), ' Keep the external panel on top of the sim')));
    rows.push(h('div', { class: 'fh-arow' }, h('label', { class: 'fh-check' }, h('input', { type: 'checkbox', class: 'fh-demo', checked: u.demo_mode, onchange: (e: Event) => app.setDemoMode((e.target as HTMLInputElement).checked) }), ' Demo mode: use simulated data instead of the sim')));
    if (caps.files) {
      rows.push(h('div',{class:'fh-arow'},h('label',{class:'fh-check'},h('input',{type:'checkbox',class:'fh-auto-hide-external',checked:u.auto_hide_external,onchange:(e:Event)=>app.setAutoHideExternal((e.target as HTMLInputElement).checked)}),' Auto-hide from external views (in-sim panel only)')));
    }
    const slot = app.panelToggleHost ?? this.topBox;
    clear(slot);
    if (app.host.panelStatus) { const p = this.panelInstallBox(); if (app.panelToggleHost) slot.appendChild(p.update); slot.appendChild(app.panelToggleHost ? p.button : p.top); rows.push(p.box); }
    rows.push(h('div', { class: 'fh-hint' }, 'Data source: ' + (app.usingSim ? 'simulated' : app.info.source)));
    const appSummary = h('summary', null, 'Window and app');
    this.appBox.appendChild(h('details', { class: 'fh-details' }, appSummary, ...rows));
  }

  private aboutSection(): HTMLElement {
    const app = this.app;
    const copyState = h('span', { class: 'fh-about-copy', 'aria-live': 'polite' });
    const open = (target: 'project' | 'issues' | 'wsg') => () => app.host.openLink?.(target);
    const wsg = h('button', { type: 'button', class: 'fh-linkbtn', onclick: open('wsg') }, ABOUT.profilesLink);
    const copy = async () => {
      if (!app.host.copyText) return;
      const source = app.usingSim ? 'simulated' : app.info.source;
      const text = `Flap Happy ${app.info.version}\nPlatform: ${app.info.platform}\nData source: ${source}`;
      const ok = await app.host.copyText(text);
      setText(copyState, ok ? 'Copied' : 'Could not copy');
      if (ok) window.setTimeout(() => setText(copyState, ''), 2000);
    };
    return h('details', { class: 'fh-details fh-about-details' }, h('summary', null, 'About'),
      h('section', { class: 'fh-about', 'aria-label': 'About Flap Happy' },
        h('img', { class: 'fh-about-logo', src: 'logo.png', alt: '' }),
        h('div', { class: 'fh-about-text' },
          h('h2', null, ABOUT.name),
          h('div', { class: 'fh-about-ver' }, 'Version ' + app.info.version),
          h('p', null, ABOUT.tagline),
          h('p', null, ABOUT.authors),
          h('p', { class: 'fh-about-muted' }, ABOUT.licence),
          h('p', { class: 'fh-about-muted' }, ABOUT.profilesPrefix, wsg, '.'),
          h('div', { class: 'fh-about-btns' },
            h('button', { class: 'fh-btn', type: 'button', onclick: open('project') }, 'Project page'),
            h('button', { class: 'fh-btn', type: 'button', onclick: open('issues') }, 'Report a problem'),
            h('button', { class: 'fh-btn', type: 'button', onclick: () => void copy() }, 'Copy version info'),
            copyState))));
  }

  private panelInstallBox(): { box: HTMLElement; top: HTMLElement; button: HTMLButtonElement; update: HTMLButtonElement } {
    const app=this.app, host=app.host;
    let busy=false, status:PanelInstallStatus|null=null, generation=0;
    const choice=()=>app.settings.panel_destination;
    const selector=h('select',{'aria-label':'Panel destination'},h('option',{value:'community'},'Default Community'),h('option',{value:'custom'},'Custom folder')) as HTMLSelectElement;
    const target=h('input',{type:'text',readonly:true,'aria-label':'Custom package parent',class:'fh-panel-path'}) as HTMLInputElement;
    const browse=h('button',{type:'button',class:'fh-btn'},'Browse') as HTMLButtonElement;
    const custom=h('div',{class:'fh-arow'},target,browse);
    const enabled=h('button',{type:'button',class:'fh-btn fh-panel-toggle'},'Enable in-sim panel') as HTMLButtonElement;
    const version=h('div',{class:'fh-hint'});
    const location=h('div',{class:'fh-hint'});
    const note=h('div',{class:'fh-hint',role:'status'});
    const update=h('button',{type:'button',class:'fh-btn fh-panel-update-btn'},'Update') as HTMLButtonElement;
    function paint(message?:string){
      selector.value=choice().kind;selector.disabled=busy;custom.hidden=choice().kind!=='custom';
      custom.style.display=custom.hidden?'none':'';
      target.value=choice().customParent??'';browse.disabled=busy;
      const on=status?.installed??false;
      enabled.setAttribute('aria-pressed',String(on));toggleClass(enabled,'on',on);
      setText(enabled,on?'Disable in-sim panel':'Enable in-sim panel');
      if(app.panelStateEl)setText(app.panelStateEl,!status?'Checking…':on?'Installed'+(status.installedVersion?' (version '+status.installedVersion+')':''):'Not installed');
      enabled.disabled=busy||!status||!(status.installed?status.canRemove:status.action==='Install');
      update.hidden=status?.action!=='Update'||!status.installed;setText(update,'Update to '+(status?.bundledVersion??'latest version'));update.disabled=busy;
      location.hidden=choice().kind!=='community';setText(location,status?.community?'Community: '+status.community:'Community not detected');
      setText(version,status?.installedVersion?'Installed version: '+status.installedVersion:'Installed version: —');
      setText(note,message??status?.message??'Checking installation…');
    }
    function apply(next:PanelInstallStatus){
      status=next;
      if(JSON.stringify(choice())!==JSON.stringify(next.destination)){app.settings.panel_destination=next.destination;app.persistSoon();}
      app.setPanelUpdateIndicator(next);
    }
    async function refresh(next?:PanelDestination){
      const id=++generation;
      if(next){app.settings.panel_destination=next;app.persistSoon();}
      busy=true;status=null;paint();
      try{const result=await host.panelStatus!(choice());if(id===generation)apply(result);}
      catch(e){if(id===generation){busy=false;paint(String(e));return;}}
      if(id===generation){busy=false;paint();}
    }
    async function mutate(action:()=>Promise<PanelInstallResult>){
      if(busy)return;busy=true;paint();
      try{const result=await action();apply(result.status);busy=false;paint(result.ok?undefined:result.message);}
      catch(e){busy=false;paint(String(e));}
    }
    selector.onchange=()=>void refresh({...choice(),kind:selector.value==='custom'?'custom':'community'});
    browse.onclick=async()=>{if(busy)return;busy=true;paint();try{const selected=await host.browsePanelParent!();busy=false;if(selected)await refresh({kind:'custom',customParent:selected});else paint();}catch(e){busy=false;paint(String(e));}};
    enabled.onclick=()=>{const value=!(status?.installed??false);void mutate(()=>host.setPanelInstalled!(choice(),value));};
    update.onclick=()=>void mutate(()=>host.updatePanel!(choice()));
    const box=h('div',{class:'fh-panel-install'},h('strong',null,'In-sim panel'),h('div',{class:'fh-arow'},h('label',null,'Install destination'),selector),custom,location,version,h('div',{class:'fh-arow'},update,note));
    void refresh();
    return {box,button:enabled,update,top:h('section',{class:'fh-top-panel','aria-label':'Flap Happy'},h('h2',null,'Flap Happy'),enabled)};
  }

  // ------------------------------------------------------------- File actions

  private async saveAs(): Promise<void> {
    if (!this.draft || !canSaveWeightMode(this.draft, this.weightMode)) return;
    const p = profileForWeightMode(this.draft, this.weightMode);
    const ok = await this.app.host.saveJson(p.id + '.flaphappy.json', exportProfileJson(p));
    setText(this.saveState, ok ? 'Exported' : 'Export cancelled');
  }

  /** Asks before adding profiles WeSimGlide publishes that the folder lacks, or updating ones that differ. */
  renderWsgOffer(): void {
    clear(this.wsgBox);
    const { missing, changed } = this.app.wsgOffer;
    const total = missing.length + changed.length;
    toggleClass(this.wsgBox, 'on', total > 0);
    if (!total) return;
    const app = this.app;
    const decline = h('button', { class: 'fh-btn fh-wsg-decline', type: 'button', onclick: () => void app.declineWsgOffer() }, 'Not now');
    const wsgUpdateTipIcon = () =>
      h('button', {
        type: 'button',
        class: 'fh-tip-icon',
        title: WSG_UPDATE_TOOLTIP,
        'aria-label': WSG_UPDATE_TOOLTIP,
        onclick: (e: Event) => e.stopPropagation(),
      }, 'i');
    const wsgUpdateBtn = (label: string, cls: string, ids?: string[], accepted?: Record<string, string[]>, disabled = false) =>
      h('button', {
        class: 'fh-btn ' + cls,
        type: 'button',
        disabled,
        onclick: () => void app.updateFromWsg(ids, accepted),
      }, label);
    // For "Update all": every profile with a list of differences passes the ones that are ticked.
    const allPicks = (): Record<string, string[]> | undefined => {
      const picks: Record<string, string[]> = {};
      let any = false;
      for (const c of changed) if (c.items && c.items.length) { picks[c.id] = ticked(c); any = true; }
      return any ? picks : undefined;
    };
    // Forget choices for profiles that are no longer offered.
    for (const id of Object.keys(this.wsgSkipped)) if (!changed.some(c => c.id === id)) delete this.wsgSkipped[id];
    for (const id of Object.keys(this.wsgOpen)) if (!changed.some(c => c.id === id)) delete this.wsgOpen[id];
    const ticked = (c: { id: string; items?: WsgDifference[] }): string[] => {
      const skipped = this.wsgSkipped[c.id] ?? [];
      const keys: string[] = [];
      for (const i of c.items ?? []) if (skipped.indexOf(i.key) < 0) keys.push(i.key);
      return keys;
    };
    const nothingTicked = changed.every(c => !!(c.items && c.items.length) && !ticked(c).length);
    const wsgChangedMsg = (c: { id: string; differences: string[]; items?: WsgDifference[] }) =>
      h('div', { class: 'fh-importmsg' },
        h('strong', null, profileLabel(c.id)),
        ' differs from the WeSimGlide version (' + c.differences.join(', ') + '). ',
        wsgUpdateTipIcon());
    // One profile: the row, then (when opened) each difference with a tick to take it or leave it.
    const wsgChangedBlock = (c: { id: string; differences: string[]; items?: WsgDifference[] }) => {
      const items = c.items ?? [];
      const keys = ticked(c);
      const update = wsgUpdateBtn(
        items.length && keys.length < items.length ? 'Update selected' : 'Update', 'fh-wsg-update-one', [c.id],
        items.length ? { [c.id]: keys } : undefined, items.length > 0 && !keys.length);
      // "Show details" is a button beside Update, only for a profile that has a list of differences.
      const toggle = items.length
        ? h('button', {
          type: 'button', class: 'fh-btn fh-wsg-toggle', 'aria-expanded': this.wsgOpen[c.id] ? 'true' : 'false',
          onclick: () => { this.wsgOpen[c.id] = !this.wsgOpen[c.id]; this.renderWsgOffer(); },
        }, this.wsgOpen[c.id] ? 'Hide details' : 'Show details')
        : null;
      const row = h('div', { class: 'fh-wsgrow' }, wsgChangedMsg(c), toggle, update);
      // An update that would break the profile is not applied; say which selections to change.
      const problems = app.wsgProblems[c.id] ?? [];
      const problem = problems.length
        ? h('div', { class: 'fh-wsg-problem', role: 'alert' },
          'Not updated: these selections do not work together. Change them and try again. ' + problems.join('; ') + '.')
        : null;
      if (!items.length || !this.wsgOpen[c.id]) return h('div', { class: 'fh-wsgitem' }, row, problem);
      // Open: the line down the left covers the profile row as well as its differences.
      return h('div', { class: 'fh-wsgitem open' }, row, problem,
        h('div', { class: 'fh-wsg-details' }, ...items.map(item => this.wsgDifferenceBlock(c.id, item))));
    };
    if (total === 1 && missing.length === 1) {
      this.wsgBox.appendChild(h('div', { class: 'fh-importbox' },
        h('div', { class: 'fh-importtitle' }, 'New profile available from WeSimGlide'),
        h('div', { class: 'fh-importmsg' }, h('strong', null, profileLabel(missing[0])), ' is not in your profile folder.'),
        h('div', { class: 'fh-importbtns' }, decline,
          h('button', { class: 'fh-btn fh-wsg-add', type: 'button', onclick: () => void app.acceptWsgOffer() }, 'Add'))));
      return;
    }
    const title = !changed.length ? total + ' new profiles available from WeSimGlide'
      : !missing.length ? (total === 1 ? 'A profile differs from WeSimGlide' : total + ' profiles differ from WeSimGlide')
        : 'WeSimGlide has new and different profiles';
    // One row each, with a button for just that one, and "all" buttons at the bottom when there are several.
    this.wsgBox.appendChild(h('div', { class: 'fh-importbox' },
      h('div', { class: 'fh-importtitle' }, title),
      ...missing.map(id => h('div', { class: 'fh-wsgrow' },
        h('div', { class: 'fh-importmsg' }, h('strong', null, profileLabel(id)), ' is not in your profile folder.'),
        h('button', { class: 'fh-btn fh-wsg-add-one', type: 'button', onclick: () => void app.acceptWsgOffer([id]) }, 'Add'))),
      ...changed.map(c => wsgChangedBlock(c)),
      h('div', { class: 'fh-importbtns' }, decline,
        missing.length > 1 ? h('button', { class: 'fh-btn fh-wsg-add', type: 'button', onclick: () => void app.acceptWsgOffer() }, 'Add all') : null,
        changed.length > 1 ? wsgUpdateBtn('Update all', 'fh-wsg-update', undefined, allPicks(), nothingTicked) : null)));
  }

  /** One difference: a tick to take it, what it is, and your value beside the WeSimGlide one. */
  private wsgDifferenceBlock(id: string, item: WsgDifference): HTMLElement {
    const on = (this.wsgSkipped[id] ?? []).indexOf(item.key) < 0;
    const box = h('input', {
      type: 'checkbox', class: 'fh-wsg-pick', 'data-wsg': id + '|' + item.key, checked: on, 'aria-label': item.title,
      onchange: (e: Event) => {
        const skipped = (this.wsgSkipped[id] ?? []).filter(k => k !== item.key);
        if (!(e.target as HTMLInputElement).checked) skipped.push(item.key);
        this.wsgSkipped[id] = skipped;
        this.renderWsgOffer();
        this.wsgBox.querySelector<HTMLInputElement>('input[data-wsg="' + id + '|' + item.key + '"]')?.focus();
      },
    });
    // Everything on one line: the switch, what it is, then each value as yours -> WeSimGlide's.
    return h('div', { class: 'fh-wsg-diff' },
      h('label', { class: 'fh-slide' }, box, h('span', { class: 'fh-slidetrack' }, h('span', { class: 'fh-slideknob' }))),
      h('span', { class: 'fh-wsg-difftitle' }, item.title),
      ...item.rows.map(r => h('span', { class: 'fh-wsg-diffrow' },
        h('span', { class: 'fh-wsg-rowname' }, r.name),
        h('span', { class: 'fh-wsg-yours' }, this.wsgValue(r.yours)),
        h('span', { class: 'fh-wsg-arrow', 'aria-hidden': 'true' }, '\u2192'),
        h('span', { class: 'fh-wsg-theirs' }, this.wsgValue(r.wsg)))));
  }

  /** A difference value in the pilot's own speed and weight units. */
  private wsgValue(v: WsgValue): string {
    if (v.v === null) return 'none';
    if (typeof v.v !== 'number') return String(v.v);
    const two = (n: number) => String(Math.round(n * 100) / 100);
    if (v.t === 'kt') { const u = this.app.displayUnits.units; return two(knotsToUnit(v.v, u)) + ' ' + unitLabel(u); }
    if (v.t === 'kg') { const u = this.app.displayUnits.weight_unit; return two(kilogramsToWeight(v.v, u)) + ' ' + u; }
    return String(v.v);
  }

  /** The profile folder changed outside the editor: refresh the profile picker. */
  profilesChanged(): void {
    // An update may have rewritten the profile being shown; unless it has unsaved edits, show the new data.
    if (!this.dirty && !this.app.unsaved && this.app.profile) this.setDraft(cloneProfile(this.app.profile));
    else this.renderProfileBar();
  }

  setImport(imp: ImportDraft | null): void {
    this.closeImport();
    if (!imp) return;
    toggleClass(this.banner, 'on', true);
    if (!imp.profile) {
      this.banner.appendChild(h('div', { class: 'fh-importbox bad' },
        h('div', { class: 'fh-importtitle' }, 'Cannot open this file'),
        h('div', { class: 'fh-importmsg' }, imp.name + ': ' + imp.errors.join('; ')),
        h('div', { class: 'fh-importbtns' }, h('button', { class: 'fh-btn', type: 'button', onclick: () => this.closeImport() }, 'Dismiss'))));
      return;
    }
    // A readable file opens straight away, with no "Open X?" question. Only unsaved edits ask first.
    const p = imp.profile;
    const taken: string[] = [];
    for (const m of this.app.metas) taken.push(m.id);
    // A file must never silently stand in for a profile that is already in the folder.
    if (taken.indexOf(p.id) >= 0) { this.askNewName(p, imp.name, taken); return; }
    this.closeImport();
    this.openUnlessUnsaved(p.id, () => this.openImported(p));
  }

  /** Saves a profile that is not in the folder yet and makes it the one being edited. */
  private async openImported(p: Profile): Promise<void> {
    await this.app.store.save(p);
    await this.app.refreshMetas();
    await this.app.activate(p.id, true);
    this.closeImport();
    if (this.app.profile) this.setDraft(cloneProfile(this.app.profile));
  }

  /** The file's profile name is already in the folder: say so and suggest another. */
  private askNewName(p: Profile, fileName: string, taken: string[]): void {
    this.closeImport();
    toggleClass(this.banner, 'on', true);
    const input = h('input', { class: 'fh-in fh-rename', type: 'text', value: uniqueId(p.id, taken), 'aria-label': 'New profile name' }) as HTMLInputElement;
    const problem = h('div', { class: 'fh-importmsg fh-rename-problem' });
    const go = (): void => {
      const id = sanitizeId(input.value);
      if (!id) { setText(problem, 'Enter a name for the profile.'); return; }
      if (taken.indexOf(id) >= 0) { setText(problem, 'A profile named "' + id + '" already exists too. Try another name.'); return; }
      this.openUnlessUnsaved(id, () => this.openImported({ ...p, id }));
    };
    input.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter') go(); };
    this.banner.appendChild(
      h('div', { class: 'fh-importbox' },
        h('div', { class: 'fh-importtitle' }, 'A profile for "' + profileLabel(p.id) + '" already exists'),
        h('div', { class: 'fh-importmsg' }, 'Your profiles folder already has "' + profileLabel(p.id) + '". To open ' + fileName + ' as well, give it a different name:'),
        input,
        problem,
        h('div', { class: 'fh-importbtns' },
          h('button', { class: 'fh-btn fh-discard', type: 'button', onclick: () => this.closeImport() }, 'Cancel'),
          h('button', { class: 'fh-btn fh-accept fh-rename-go', type: 'button', onclick: go }, 'Open with this name'))));
    input.focus();
    input.select();
  }

  private closeImport(): void {
    clear(this.banner);
    toggleClass(this.banner, 'on', false);
  }
}

/** A see-through copy of the row, kept under the pointer. The grab point stays where the drag began. */
function placeGhost(row: HTMLElement, ghost: HTMLElement | null, x: number, y: number): HTMLElement {
  if (!ghost) {
    const rect = row.getBoundingClientRect();
    ghost = row.cloneNode(true) as HTMLElement;
    ghost.className = 'fh-erow fh-frow fh-dragghost';
    ghost.style.width = rect.width + 'px';
    const live = row.querySelectorAll('input');
    const copy = ghost.querySelectorAll('input');
    for (let i = 0; i < live.length && i < copy.length; i++) (copy[i] as HTMLInputElement).value = (live[i] as HTMLInputElement).value;
    document.body.appendChild(ghost);
    ghost.setAttribute('data-off-x', String(x - rect.left));
    ghost.setAttribute('data-off-y', String(y - rect.top));
  }
  const offX = Number(ghost.getAttribute('data-off-x'));
  const offY = Number(ghost.getAttribute('data-off-y'));
  ghost.style.left = (x - offX + window.scrollX) + 'px';
  ghost.style.top = (y - offY + window.scrollY) + 'px';
  return ghost;
}

function nearestSlot(slots: number[], y: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const dist = Math.abs(y - slots[i]);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function overControl(target: EventTarget | null): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el) {
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'LABEL') return true;
    if (el.classList.contains('fh-frow')) return false;
    el = el.parentElement;
  }
  return false;
}

function parseTransitionIndex(path: string): number {
  const m = /^transitions\[(\d+)\]/.exec(path);
  return m ? Number(m[1]) : -1;
}

import { h, setText } from '../../ui/dom';
import type { ProfileStore } from '../../core/sim';
import type { Profile } from '../../core/types';
import { effectiveBoundaries } from '../../core/scale';
import { validWeightAnchors } from '../../core/weight';
import { FAULTS, defaultControls, DEMO_MSL_FT, DEMO_DENSITY_KG_M3, demoAirData, demoMslFt, demoDensityOverride, type Fault, type SimControls, type SimulatedSource } from './simulated-source';
import { demoFlapPositions, primeDemoFlaps, primeDemoWeight } from './demo-profile';
import { ScenarioPlayer, type Scenario } from './scenario';
import { handleIndexOf, profileLabel } from '../../core/profile';
import iasSweep from './scenarios/ias-sweep.json';
import lever from './scenarios/lever-sequence.json';
import ballastSweep from './scenarios/ballast-sweep.json';
import connect from './scenarios/connect-cycle.json';
import faults from './scenarios/faults-tour.json';
import soak from './scenarios/combined-soak.json';

export const SCENARIOS: Scenario[] = [iasSweep, lever, ballastSweep, connect, faults, soak] as unknown as Scenario[];

/**
 * Demo control panel for the simulated source (hidden in normal use).
 * Its optional profile is independently loaded from the saved profile library.
 */
export function mountDevPanel(container: HTMLElement, sim: SimulatedSource, profiles: ProfileStore, storage?: DevPanelStorage): () => void {
  const c = sim.controls;
  restoreControls(c, storage);
  const raw = storage?.load() as { demoProfileId?: unknown; weightUnavailable?: unknown } | null;
  let demoProfile: Profile | null = null;
  const rememberedId = typeof raw?.demoProfileId === 'string' ? raw.demoProfileId : null;
  let weightUnavailable = raw?.weightUnavailable === true;
  let loadVersion = 0;
  const save = () => saveControls(c, storage, demoProfile?.id ?? null, weightUnavailable);
  const readouts: Record<string, HTMLElement> = {};
  const row = (...kids: Array<HTMLElement | null>) => h('div', { class: 'fh-devrow' }, ...kids);
  const lab = (t: string) => h('label', { class: 'fh-devlab' }, t);

  const iasRange = h('input', { type: 'range', min: '0', max: '220', step: '0.5', value: String(c.iasKt), class: 'fh-dev-ias', 'aria-label': 'Simulated IAS', oninput: (e: Event) => setIas(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  const iasNum = h('input', { type: 'number', step: 'any', value: String(c.iasKt), class: 'fh-in fh-dev-iasnum', 'aria-label': 'Simulated IAS number', oninput: (e: Event) => setIas(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  function setIas(v: number, emit = true): void {
    if (!isFinite(v)) return;
    c.iasKt = v;
    iasRange.value = String(v);
    if (document.activeElement !== iasNum) iasNum.value = String(v);
    paintAirData();
    if (emit) { save(); sim.tick(0); }
  }

  const weightNum = h('input', { type: 'number', min: '0', step: '1', class: 'fh-in', 'aria-label': 'Simulated weight (kg)', value: c.totalWeightKg === null ? '' : String(c.totalWeightKg), oninput: (e: Event) => {
    const value = (e.target as HTMLInputElement).value;
    c.totalWeightKg = value === '' ? null : Number(value);
    weightUnavailable = c.totalWeightKg === null || c.totalWeightKg <= 0;
    save(); sim.tick(0);
  } }) as HTMLInputElement;
  function paintWeight(): void {
    if (document.activeElement !== weightNum) weightNum.value = c.totalWeightKg === null ? '' : String(c.totalWeightKg);
  }

  const aglRange = h('input', { type: 'range', min: '0', max: '2000', step: '10', value: String(c.aglFt), class: 'fh-dev-aglrange', 'aria-label': 'Simulated AGL', oninput: (e: Event) => setAgl(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  const aglNum = h('input', { type: 'number', min: '0', max: '20000', step: '10', value: String(c.aglFt), class: 'fh-in fh-dev-agl', 'aria-label': 'Simulated height above ground', oninput: (e: Event) => setAgl(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  function setAgl(v: number): void {
    if (!isFinite(v)) return;
    c.aglFt = v;
    aglRange.value = String(v);
    if (document.activeElement !== aglNum) aglNum.value = String(v);
    save();
    sim.tick(0);
  }

  const airReadout = h('output', { class: 'fh-devstate fh-dev-airdata', 'aria-label': 'Synthetic density and true airspeed' });
  function paintAirData(): void {
    const air = demoAirData(c);
    const tas = air.tasKt === null ? 'unavailable' : air.tasKt.toFixed(2) + ' kt';
    setText(airReadout, (air.manual ? 'Manual' : 'ISA') + ' density ' + air.density.toFixed(3) + ' kg/m³ | TAS ' + tas);
  }

  const mslRange = h('input', {
    type: 'range', min: String(DEMO_MSL_FT.min), max: String(DEMO_MSL_FT.max), step: '1',
    class: 'fh-dev-mslrange', value: String(c.mslFt), 'aria-label': 'Demo MSL altitude slider (ft)',
    oninput: (e: Event) => setMsl((e.target as HTMLInputElement).valueAsNumber, true),
  }) as HTMLInputElement;
  const mslNum = h('input', {
    type: 'number', min: String(DEMO_MSL_FT.min), max: String(DEMO_MSL_FT.max), step: '1',
    class: 'fh-in fh-dev-msl', value: String(c.mslFt), 'aria-label': 'Demo MSL altitude (ft)',
    oninput: (e: Event) => setMsl((e.target as HTMLInputElement).valueAsNumber, false),
    onchange: () => { mslNum.value = String(c.mslFt); },
  }) as HTMLInputElement;
  function setMsl(value: number, fromSlider: boolean): void {
    if (!isFinite(value)) return;
    c.mslFt = demoMslFt(value);
    mslRange.value = String(c.mslFt);
    if (fromSlider) mslNum.value = String(c.mslFt);
    paintAirData();
    save();
    sim.tick(0);
  }

  const densityNum = h('input', {
    type: 'number', min: String(DEMO_DENSITY_KG_M3.min), max: String(DEMO_DENSITY_KG_M3.max), step: 'any',
    class: 'fh-in fh-dev-density', value: c.densityOverrideKgM3 === null ? '' : String(c.densityOverrideKgM3),
    placeholder: 'ISA', 'aria-label': 'Demo density override (kg/m³)', title: 'Leave blank for ISA density from MSL altitude',
    oninput: () => {
      const value = demoDensityOverride(densityNum.valueAsNumber);
      if (densityNum.value !== '' && value === null) return;
      c.densityOverrideKgM3 = value;
      paintAirData();
      save();
      sim.tick(0);
    },
    onchange: () => { densityNum.value = c.densityOverrideKgM3 === null ? '' : String(c.densityOverrideKgM3); },
  }) as HTMLInputElement;
  paintAirData();

  const windRange = h('input', { type: 'range', min: '0', max: '40', step: '1', value: String(c.windKt), class: 'fh-dev-aglrange', 'aria-label': 'Simulated wind', oninput: (e: Event) => setWind(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  const windNum = h('input', { type: 'number', min: '0', max: '200', step: '1', value: String(c.windKt), class: 'fh-in fh-dev-agl', 'aria-label': 'Simulated wind speed', oninput: (e: Event) => setWind(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  function setWind(v: number): void {
    if (!isFinite(v)) return;
    c.windKt = Math.max(0, v);
    windRange.value = String(c.windKt);
    if (document.activeElement !== windNum) windNum.value = String(c.windKt);
    save();
    sim.tick(0);
  }

  const maxFlap = () => Math.max(c.flapCount - 1, 0);
  const flapBox = h('input', { type: 'number', min: '0', max: String(maxFlap()), value: String(c.flapIndex), class: 'fh-in fh-dev-flap', 'aria-label': 'Simulated flap handle index',
    oninput: (e: Event) => { const t = (e.target as HTMLInputElement).value; if (t !== '' && isFinite(Number(t))) setFlap(Math.round(Number(t))); },
    onchange: () => showFlap() }) as HTMLInputElement;
  function showFlap(): void {
    if (flapBox.value !== String(c.flapIndex)) flapBox.value = String(c.flapIndex);
    flapBox.max = String(maxFlap());
    named.value = String(c.flapIndex);
    const indices = demoFlapPositions(demoProfile).map(p => p.index).sort((a, b) => a - b);
    leftDetent.disabled = !indices.some(i => i > c.flapIndex);
    rightDetent.disabled = !indices.some(i => i < c.flapIndex);
  }
  function setFlap(v: number): void {
    c.flapIndex = Math.max(0, Math.min(maxFlap(), v));
    primeDemoFlaps(c, demoProfile);
    showFlap();
    save();
    sim.tick(0);
  }
  const count = h('input', { type: 'number', min: '0', max: '16', value: String(c.flapCount), class: 'fh-in fh-dev-count', 'aria-label': 'Simulated flap count', oninput: (e: Event) => { c.flapCount = Math.max(0, Math.round(Number((e.target as HTMLInputElement).value) || 0)); clampFlapIndex(c); showFlap(); save(); sim.tick(0); } }) as HTMLInputElement;
  const named = h('select', { class: 'fh-select fh-dev-position', 'aria-label': 'Simulated flap position',
    onchange: (e: Event) => setFlap(Number((e.target as HTMLSelectElement).value)) }) as HTMLSelectElement;
  function stepDetent(direction: 'left' | 'right'): void {
    const indices = demoFlapPositions(demoProfile).map(p => p.index).sort((a, b) => a - b);
    const i = indices.indexOf(c.flapIndex);
    // The ribbon runs slow-to-fast from left to right, opposite to the physical handle indices.
    const step = direction === 'left' ? 1 : -1;
    if (indices[i + step] !== undefined) setFlap(indices[i + step]);
  }
  const leftDetent = h('button', { class: 'fh-btn', type: 'button', 'aria-label': 'Move flap left', title: 'Move flap left', onclick: () => stepDetent('left') }, '<') as HTMLButtonElement;
  const rightDetent = h('button', { class: 'fh-btn', type: 'button', 'aria-label': 'Move flap right', title: 'Move flap right', onclick: () => stepDetent('right') }, '>') as HTMLButtonElement;
  const namedRow = row(lab('Flap position'), leftDetent, named, rightDetent);
  const rawRow = row(lab('Flap handle index'), flapBox, lab('count'), count);
  namedRow.hidden = true;
  const chooser = h('select', { class: 'fh-select fh-dev-profile', 'aria-label': 'Demo profile', disabled: true,
    onchange: () => { void loadProfile(chooser.value || null, true); } },
    h('option', { value: '' }, 'No Profile')) as HTMLSelectElement;
  const profileStatus = h('span', { class: 'fh-devstate', 'aria-live': 'polite' }, '');

  let listVersion = 0;
  async function refreshProfiles(preferred = chooser.value, initial = false): Promise<void> {
    const version = ++listVersion;
    const oldChoice = chooser.value;
    try {
      const items = await profiles.list();
      if (version !== listVersion) return;
      // Preserve user selection if it changed while the list was loading.
      if (chooser.value !== oldChoice) preferred = chooser.value;
      chooser.replaceChildren(h('option', { value: '' }, 'No Profile'),
        ...items.map(item => h('option', { value: item.id }, profileLabel(item.id))));
      chooser.value = preferred;
      if (!chooser.value) {
        chooser.value = '';
        if (preferred && !initial) {
          void loadProfile(null, true, 'Demo profile unavailable: ' + preferred);
        }
      }
    } catch {
      if (version === listVersion) setText(profileStatus, 'Could not list saved profiles');
    }
  }

  async function loadProfile(id: string | null, explicit: boolean, errorMessage = ''): Promise<void> {
    const version = ++loadVersion;
    let selected: Profile | null = null;
    if (id) {
      try {
        selected = await profiles.load(id);
        if (!demoFlapPositions(selected).length) throw new Error('No named flap detents');
      } catch {
        if (version !== loadVersion) return;
        // A failed selection must not leave the dropdown and feed disagreeing.
        selected = null;
        errorMessage = 'Could not load Demo profile: ' + id;
      }
    }
    if (version !== loadVersion) return;
    stop();
    if (explicit && selected && selected.id !== demoProfile?.id) weightUnavailable = false;
    demoProfile = selected;
    chooser.value = selected?.id ?? '';
    const positions = demoFlapPositions(selected).sort((a, b) => a.index - b.index);
    named.replaceChildren(...positions.map(p => h('option', { value: String(p.index) }, p.label)));
    namedRow.hidden = !positions.length;
    rawRow.hidden = !!positions.length;
    primeDemoFlaps(c, selected);
    if (!weightUnavailable && primeDemoWeight(c, selected)) weightNum.value = String(c.totalWeightKg);
    count.value = String(c.flapCount);
    showFlap();
    paintWeight();
    setText(profileStatus, errorMessage);
    save(); sim.tick(0);
  }

  const toggle = (label: string, key: 'connected' | 'inFlight' | 'onGround', cls: string) =>
    h('label', { class: 'fh-check' }, h('input', { type: 'checkbox', class: cls, checked: c[key], onchange: (e: Event) => { c[key] = (e.target as HTMLInputElement).checked; save(); sim.tick(0); } }), ' ' + label);

  const faultBtns = FAULTS.map((f: Fault) => h('button', { class: 'fh-btn fh-fault', type: 'button', 'data-fault': f, onclick: () => { c.fault = f; setText(readouts.fault, 'fault: ' + f); sim.tick(0); } }, f));
  readouts.fault = h('span', { class: 'fh-devstate' }, 'fault: none');

  const title = h('input', { type: 'text', class: 'fh-in fh-dev-title', value: c.title, 'aria-label': 'Simulated aircraft title', oninput: (e: Event) => { c.title = (e.target as HTMLInputElement).value; save(); } });

  // Scenario runner (fixed 100 ms steps, driven by wall clock).
  let player: ScenarioPlayer | null = null;
  let startedAt = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const scenSel = h('select', { class: 'fh-select fh-dev-scen', 'aria-label': 'Scenario' }, ...SCENARIOS.map((s, i) => h('option', { value: String(i) }, s.name))) as HTMLSelectElement;
  const scenState = h('span', { class: 'fh-devstate' }, 'idle');
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    player = null;
    setText(scenState, 'idle');
  };
  const play = () => {
    stop();
    const sc = SCENARIOS[Number(scenSel.value)];
    const p = demoProfile;
    if (sc === SCENARIOS[2] && !validWeightAnchors(p)) {
      setText(scenState, 'Load a profile with valid weight anchors for the ballast sweep');
      return;
    }
    const b = demoBoundaries();
    player = new ScenarioPlayer(sc, {
      vs: b ? b[0] : null,
      vne: b ? b[b.length - 1] : null,
      rowHandles: p ? p.flaps.map((_, i) => handleIndexOf(p, i)) : Array.from({ length: Math.min(c.flapCount, 16) }, (_, i) => c.flapCount - 1 - i),
    });
    startedAt = Date.now();
    setText(scenState, 'running: ' + sc.name);
    timer = setInterval(() => {
      if (!player) return;
      const b2 = demoBoundaries();
      player.ctx.vs = b2 ? b2[0] : player.ctx.vs;
      player.ctx.vne = b2 ? b2[b2.length - 1] : player.ctx.vne;
      const out = player.at((Date.now() - startedAt) / 1000);
      if (out.connected !== undefined) c.connected = out.connected;
      if (out.inFlight !== undefined) c.inFlight = out.inFlight;
      if (out.onGround !== undefined) c.onGround = out.onGround;
      if (out.iasKt !== undefined) setIas(out.iasKt, false);
      if (out.flapIndex !== undefined) { c.flapIndex = out.flapIndex; clampFlapIndex(c); primeDemoFlaps(c, demoProfile); }
      if (out.fault !== undefined) c.fault = out.fault;
      if (out.ballast !== undefined && demoProfile && validWeightAnchors(demoProfile)) {
        c.totalWeightKg = demoProfile.weight_kg.light! + out.ballast * (demoProfile.weight_kg.heavy! - demoProfile.weight_kg.light!);
        weightUnavailable = false;
        paintWeight();
      }
      showFlap(); save(); sim.tick(0);
    }, 100);
  };

  function demoBoundaries(): number[] | null {
    if (!demoProfile) return null;
    const p = demoProfile;
    const fraction = validWeightAnchors(p) && c.totalWeightKg !== null
      ? Math.max(0, Math.min(1, (c.totalWeightKg - p.weight_kg.light!) / (p.weight_kg.heavy! - p.weight_kg.light!)))
      : p.ballast.default_fraction;
    return effectiveBoundaries(p, fraction);
  }

  const ballastSweepBtn = h('button', { class: 'fh-btn', type: 'button', onclick: () => { scenSel.value = '2'; play(); } }, 'Ballast sweep');

  let currentStop: () => void = stop;
  const reset = () => {
    stop();
    ++loadVersion;
    demoProfile = null;
    weightUnavailable = false;
    Object.assign(c, defaultControls());
    save();
    container.removeChild(panel);
    currentStop = mountDevPanel(container, sim, profiles, storage);
  };

  const panel = container.appendChild(
    h('div', { class: 'fh-devpanel' },
      h('div', { class: 'fh-devtitle' },
        h('span', {}, 'DEV: simulated source'),
        h('button', { class: 'fh-btn fh-dev-reset', type: 'button', onclick: reset }, 'Reset Demo controls')),
      row(lab('Demo profile'), chooser, profileStatus),
      row(lab('IAS'), iasRange, iasNum, lab('kt')),
      row(lab('Simulated weight (kg)'), weightNum),
      row(lab('AGL'), aglRange, aglNum, lab('ft')),
      row(lab('MSL altitude'), mslRange, mslNum, lab('ft')),
      row(lab('Density override (kg/m³)'), densityNum, airReadout),
      row(lab('Wind'), windRange, windNum, lab('kt')),
      namedRow, rawRow, row(lab('title'), title),
      row(toggle('connected', 'connected', 'fh-dev-connected'), toggle('in flight (not paused)', 'inFlight', 'fh-dev-inflight'), toggle('on ground', 'onGround', 'fh-dev-ground')),
      row(lab('Inject fault'), ...faultBtns, readouts.fault),
      row(lab('Scenario'), scenSel, h('button', { class: 'fh-btn fh-dev-play', type: 'button', onclick: play }, 'Play'), h('button', { class: 'fh-btn fh-dev-stop', type: 'button', onclick: stop }, 'Stop'), ballastSweepBtn, scenState),
    ),
  );
  showFlap();
  chooser.addEventListener('focus', () => { void refreshProfiles(); });
  window.addEventListener('fh-catalog-changed', () => {
    // Update the open Demo list. Re-prime the controls only if the selected
    // profile's effective data actually changed; do not stop unrelated scenarios.
    const selected = demoProfile;
    void refreshProfiles().then(async () => {
      if (!selected || demoProfile !== selected) return;
      try {
        const current = await profiles.load(selected.id);
        if (demoProfile === selected && JSON.stringify(current) !== JSON.stringify(selected))
          await loadProfile(selected.id, false);
      } catch { /* keep existing control state */ }
    });
  });
  void refreshProfiles(rememberedId ?? '', true).then(async () => {
    if (loadVersion === 0 && rememberedId) {
      if (chooser.value === rememberedId) await loadProfile(rememberedId, false);
      else await loadProfile(null, false, 'Demo profile unavailable: ' + rememberedId);
    }
    chooser.disabled = false;
  });
  sim.tick(0);
  return () => currentStop();
}

type SavedControls = Pick<SimControls, 'iasKt' | 'totalWeightKg' | 'aglFt' | 'mslFt' | 'densityOverrideKgM3' | 'windKt' | 'flapIndex' | 'flapCount' | 'title' | 'connected' | 'inFlight' | 'onGround'> & { demoProfileId: string | null; weightUnavailable: boolean };

/** Where the panel keeps its control values between sessions. `load` may return anything; it is validated here. */
export interface DevPanelStorage {
  load(): unknown;
  save(data: SavedControls): void;
}

function saveControls(c: SimControls, storage: DevPanelStorage | undefined, demoProfileId: string | null, weightUnavailable: boolean): void {
  if (!storage) return;
  storage.save({ demoProfileId, weightUnavailable, iasKt: c.iasKt, totalWeightKg: c.totalWeightKg, aglFt: c.aglFt, mslFt: c.mslFt, densityOverrideKgM3: c.densityOverrideKgM3, windKt: c.windKt, flapIndex: c.flapIndex, flapCount: c.flapCount, title: c.title, connected: c.connected, inFlight: c.inFlight, onGround: c.onGround });
}

function restoreControls(c: SimControls, storage: DevPanelStorage | undefined): void {
  const raw = storage ? storage.load() : null;
  if (!raw || typeof raw !== 'object') return;
  const r = raw as Record<string, unknown>;
  const num = (k: 'iasKt' | 'aglFt' | 'windKt' | 'flapIndex' | 'flapCount') => {
    const v = r[k];
    if (typeof v === 'number' && isFinite(v) && v >= 0) c[k] = v;
  };
  num('iasKt'); num('aglFt'); num('windKt'); num('flapIndex'); num('flapCount');
  c.mslFt = demoMslFt(r.mslFt);
  c.densityOverrideKgM3 = demoDensityOverride(r.densityOverrideKgM3);
  if (r.totalWeightKg === null || (typeof r.totalWeightKg === 'number' && isFinite(r.totalWeightKg))) c.totalWeightKg = r.totalWeightKg as number | null;
  if (typeof r.title === 'string') c.title = r.title;
  for (const k of ['connected', 'inFlight', 'onGround'] as const) if (typeof r[k] === 'boolean') c[k] = r[k] as boolean;
  c.flapCount = Math.round(c.flapCount);
  clampFlapIndex(c);
}

/** Keeps the handle index a whole number inside 0..count-1. */
function clampFlapIndex(c: SimControls): void {
  c.flapIndex = Math.max(0, Math.min(Math.max(c.flapCount - 1, 0), Math.round(c.flapIndex)));
}

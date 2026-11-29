import { h, setText } from '../../ui/dom';
import type { App } from '../../ui/app';
import { FAULTS, defaultControls, primeDemoWeight, demoFlapPositions, primeDemoFlaps, type Fault, type SimControls } from './simulated-source';
import { ScenarioPlayer, type Scenario } from './scenario';
import { handleIndexOf } from '../../core/profile';
import iasSweep from './scenarios/ias-sweep.json';
import lever from './scenarios/lever-sequence.json';
import ballastSweep from './scenarios/ballast-sweep.json';
import connect from './scenarios/connect-cycle.json';
import faults from './scenarios/faults-tour.json';
import soak from './scenarios/combined-soak.json';

export const SCENARIOS: Scenario[] = [iasSweep, lever, ballastSweep, connect, faults, soak] as unknown as Scenario[];

/**
 * Dev-only control panel for the simulated source (hidden in normal use; shown with --source=simulated,
 * --dev, or on the browser harness page). Everything here drives `SimulatedSource.controls`.
 */
export function mountDevPanel(container: HTMLElement, app: App, storage?: DevPanelStorage): void {
  const sim = app.sim;
  const c = sim.controls;
  restoreControls(c, storage);
  const saved=storage?.load() as {profileId?:unknown;weightUnavailable?:unknown}|null;
  let profileId=typeof saved?.profileId==='string'?saved.profileId:null;
  let weightUnavailable=saved?.weightUnavailable===true;
  const save = () => saveControls(c, storage,profileId,weightUnavailable);
  const readouts: Record<string, HTMLElement> = {};
  const row = (...kids: Array<HTMLElement | null>) => h('div', { class: 'fh-devrow' }, ...kids);
  const lab = (t: string) => h('label', { class: 'fh-devlab' }, t);

  const iasRange = h('input', { type: 'range', min: '0', max: '220', step: '0.5', value: String(c.iasKt), class: 'fh-dev-ias', 'aria-label': 'Simulated IAS', oninput: (e: Event) => setIas(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  const iasNum = h('input', { type: 'number', step: '0.5', value: String(c.iasKt), class: 'fh-in fh-dev-iasnum', 'aria-label': 'Simulated IAS number', oninput: (e: Event) => setIas(Number((e.target as HTMLInputElement).value)) }) as HTMLInputElement;
  function setIas(v: number): void {
    if (!isFinite(v)) return;
    c.iasKt = v;
    iasRange.value = String(v);
    if (document.activeElement !== iasNum) iasNum.value = String(v);
    save();
    sim.tick(0);
  }

  const weightNum = h('input',{type:'number',min:'0',step:'1',class:'fh-in','aria-label':'Simulated weight (kg)',value:c.totalWeightKg===null?'':String(c.totalWeightKg),oninput:(e:Event)=>{
    const v=(e.target as HTMLInputElement).value;c.totalWeightKg=v===''?null:Number(v);weightUnavailable=c.totalWeightKg===null||c.totalWeightKg<=0;save();sim.tick(0);
  }}) as HTMLInputElement;
  function paintWeight():void { if(document.activeElement!==weightNum)weightNum.value=c.totalWeightKg===null?'':String(c.totalWeightKg); }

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
    named.value=String(c.flapIndex);
  }
  function setFlap(v: number): void {
    c.flapIndex = Math.max(0, Math.min(maxFlap(), v));
    showFlap();
    save();
    sim.tick(0);
  }
  const count = h('input', { type: 'number', min: '0', max: '16', value: String(c.flapCount), class: 'fh-in fh-dev-count', 'aria-label': 'Simulated flap count', oninput: (e: Event) => { c.flapCount = Math.max(0, Math.round(Number((e.target as HTMLInputElement).value) || 0)); clampFlapIndex(c); showFlap(); save(); sim.tick(0); } }) as HTMLInputElement;
  const named = h('select', {class:'fh-select fh-dev-position','aria-label':'Simulated flap position',onchange:(e:Event)=>setFlap(Number((e.target as HTMLSelectElement).value))}) as HTMLSelectElement;
  const namedRow=row(lab('Flap position'),named);
  const rawRow=row(lab('Flap handle index'),flapBox,lab('count'),count);
  function updateFlaps():boolean {
    const positions=demoFlapPositions(app.profile);
    const key=JSON.stringify(positions);
    if(named.dataset.mapping!==key){stop();named.replaceChildren(...positions.map(p=>h('option',{value:String(p.index)},p.label)));named.dataset.mapping=key;}
    namedRow.hidden=!positions.length;rawRow.hidden=!!positions.length;
    const changed=primeDemoFlaps(c,app.profile);
    named.value=String(c.flapIndex);count.value=String(c.flapCount);showFlap();return changed;
  }
  app.onDemoProfileChanged=()=>{
    const id=app.profile?.id??null;
    const flapChanged=updateFlaps();
    const changed=id!==profileId;
    if(changed){weightUnavailable=false;stop();}
    const primed=!weightUnavailable&&primeDemoWeight(c,app.profile);
    if(primed)weightNum.value=String(c.totalWeightKg);
    profileId=id;
    paintWeight();if(changed||primed||flapChanged){save();sim.tick(0);}
  };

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
    const b = app.currentBoundaries();
    const p = app.profile;
    player = new ScenarioPlayer(sc, {
      vs: b ? b[0] : null,
      vne: b ? b[b.length - 1] : null,
      rowHandles: p ? p.flaps.map((_, i) => handleIndexOf(p, i)) : [],
    });
    startedAt = Date.now();
    setText(scenState, 'running: ' + sc.name);
    timer = setInterval(() => {
      if (!player) return;
      const b2 = app.currentBoundaries();
      player.ctx.vs = b2 ? b2[0] : player.ctx.vs;
      player.ctx.vne = b2 ? b2[b2.length - 1] : player.ctx.vne;
      const out = player.at((Date.now() - startedAt) / 1000);
      if (out.connected !== undefined) c.connected = out.connected;
      if (out.inFlight !== undefined) c.inFlight = out.inFlight;
      if (out.onGround !== undefined) c.onGround = out.onGround;
      if (out.iasKt !== undefined) setIas(out.iasKt);
      if (out.flapIndex !== undefined) { c.flapIndex = out.flapIndex; primeDemoFlaps(c,app.profile); }
      if (out.fault !== undefined) c.fault = out.fault;
      if (out.ballast !== undefined) app.setBallast(out.ballast, true);
      showFlap();
    }, 100);
  };

  const ballastSweepBtn = h('button', { class: 'fh-btn', type: 'button', onclick: () => { scenSel.value = '2'; play(); } }, 'Ballast sweep');

  const reset = () => {
    stop();
    Object.assign(c, defaultControls());
    weightUnavailable=false;primeDemoWeight(c,app.profile);
    primeDemoFlaps(c,app.profile);
    save();
    container.removeChild(panel);
    mountDevPanel(container, app, storage);
  };

  const panel = container.appendChild(
    h('div', { class: 'fh-devpanel' },
      h('div', { class: 'fh-devtitle' },
        h('span', {}, 'DEV: simulated source'),
        h('button', { class: 'fh-btn fh-dev-reset', type: 'button', onclick: reset }, 'Reset Demo controls')),
      row(lab('IAS'), iasRange, iasNum, lab('kt')),
      row(lab('Simulated weight (kg)'),weightNum),
      row(lab('AGL'), aglRange, aglNum, lab('ft')),
      row(lab('Wind'), windRange, windNum, lab('kt')),
      namedRow, rawRow, row(lab('title'),title),
      row(toggle('connected', 'connected', 'fh-dev-connected'), toggle('in flight (not paused)', 'inFlight', 'fh-dev-inflight'), toggle('on ground', 'onGround', 'fh-dev-ground')),
      row(lab('Inject fault'), ...faultBtns, readouts.fault),
      row(lab('Scenario'), scenSel, h('button', { class: 'fh-btn fh-dev-play', type: 'button', onclick: play }, 'Play'), h('button', { class: 'fh-btn fh-dev-stop', type: 'button', onclick: stop }, 'Stop'), ballastSweepBtn, scenState),
    ),
  );
  if(app.profile)app.onDemoProfileChanged();else updateFlaps();
  sim.tick(0);
}

type SavedControls = Pick<SimControls, 'iasKt' | 'totalWeightKg' | 'aglFt' | 'windKt' | 'flapIndex' | 'flapCount' | 'title' | 'connected' | 'inFlight' | 'onGround'> & {profileId?:string|null;weightUnavailable?:boolean};

/** Where the panel keeps its control values between sessions. `load` may return anything; it is validated here. */
export interface DevPanelStorage {
  load(): unknown;
  save(data: SavedControls): void;
}

function saveControls(c: SimControls, storage: DevPanelStorage | undefined,profileId:string|null,weightUnavailable:boolean): void {
  if (!storage) return;
  storage.save({ profileId, weightUnavailable, iasKt: c.iasKt, totalWeightKg: c.totalWeightKg, aglFt: c.aglFt, windKt: c.windKt, flapIndex: c.flapIndex, flapCount: c.flapCount, title: c.title, connected: c.connected, inFlight: c.inFlight, onGround: c.onGround });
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

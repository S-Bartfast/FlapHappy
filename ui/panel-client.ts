import type { CockpitState } from '../core/cockpit';
import type { Profile } from '../core/types';
import type { SimSample } from '../core/sim';
import { usesManualBallast } from '../core/weight';
import { validateProfile } from '../core/validate';
import { CurrentFlapResolver } from '../core/flapmap';
import { buildDisplayModel, deriveLink, PauseDisplay } from '../core/display-model';
import { AGL_AVERAGE_MS, RollingAverage, smoothStep } from '../core/scale';
import { speedUnit, windUnit, type AglScale } from '../core/units';
import { h, setText } from './dom';
import { StripView } from './strip';
import { WeightControl } from './slider';

/**
 * Display shown inside the sim. It reads the desktop app over localhost and does not keep its own profile.
 * XMLHttpRequest only: the in-sim browser has no fetch.
 */
const POLL_MS = 100;
const root = document.getElementById('app') as HTMLElement;
const note = h('div', { class: 'fh-hint' }, 'Waiting for Flap Happy.');
const slider = new WeightControl((f) => postBallast(f));
const strip = new StripView({ weightRow: slider.el });
root.appendChild(note);
root.appendChild(strip.el);

let profileId = '';
let aircraftTitle: string | null = null;
let manualMode = false;
let holdUntil = 0;
let shownBallast = 0;
const resolver = new CurrentFlapResolver();
const pauseDisplay = new PauseDisplay();
let smoothIas: number | null = null;
let smoothTas: number | null = null;
let smoothAgl: number | null = null;
let avgAgl: number | null = null;
let smoothAt = 0;
const aglAverage = new RollingAverage(AGL_AVERAGE_MS);
let aglSampleT: number | null = null;

function resetSmoothing(): void {
  smoothIas = smoothTas = smoothAgl = avgAgl = null;
  smoothAt = 0;
  aglAverage.reset();
  aglSampleT = null;
}

function averageAgl(sample: SimSample, now: number): number | null {
  const agl = sample.aglFt;
  if (agl === null || !isFinite(agl)) {
    aglAverage.reset();
    aglSampleT = null;
    return null;
  }
  if (sample.t !== aglSampleT) {
    aglSampleT = sample.t;
    aglAverage.add(now, agl);
  }
  return aglAverage.value(now);
}

function smoothValue(previous: number | null, value: number | null, dt: number, tau: number): number | null {
  return value !== null && isFinite(value) ? smoothStep(previous, value, dt, tau) : null;
}

function xhr(method: string, path: string, body: string | null, done: (status: number, text: string) => void): void {
  const req = new XMLHttpRequest();
  req.open(method, path, true);
  req.timeout = 1500;
  let completed = false;
  const finish = () => {
    if (completed) return;
    completed = true;
    done(req.status, req.responseText || '');
  };
  req.onreadystatechange = () => { if (req.readyState === 4) finish(); };
  req.onerror = req.ontimeout = finish;
  if (body !== null) req.setRequestHeader('Content-Type', 'application/json');
  req.send(body);
}

function postBallast(f: number): void {
  if (!profileId || !manualMode) return;
  const id = profileId;
  shownBallast = f;
  holdUntil = Date.now() + 800;
  xhr('POST', '/api/ballast', JSON.stringify({ profileId: id, f }), (status) => {
    if (status !== 200 && profileId === id) holdUntil = 0;
  });
}

function paint(state: CockpitState): void {
  if (!state.ready || !state.profile) {
    unavailable();
    return;
  }
  note.style.display = 'none';
  strip.el.style.display = '';
  const profile = state.profile as Profile;
  const changedProfile = profile.id !== profileId;
  const nextTitle = state.sample?.aircraftTitle ?? null;
  if (changedProfile || aircraftTitle !== nextTitle) {
    aircraftTitle = nextTitle;
    profileId = profile.id;
    shownBallast = -1;
    holdUntil = 0;
    resolver.reset();
    pauseDisplay.reset();
    resetSmoothing();
  }
  const now = Date.now();
  const nextManual = usesManualBallast(profile);
  if (manualMode !== nextManual || changedProfile) holdUntil = 0;
  manualMode = nextManual;
  const f = manualMode && now < holdUntil ? shownBallast : state.ballast;
  const count = state.sample?.connected && state.sample.flapCount !== null && state.sample.flapCount > 0 ? state.sample.flapCount : null;
  const validation = validateProfile(profile, { liveHandleCount: count });
  const link = deriveLink(state.sample, state.receivedAt, now);
  if (link === 'live' && state.sample) {
    const dt = smoothAt ? now - smoothAt : 0;
    const tau = profile.marker_smoothing_ms;
    smoothIas = smoothValue(smoothIas, state.sample.iasKt, dt, tau);
    smoothTas = smoothValue(smoothTas, state.sample.tasKt ?? null, dt, tau);
    avgAgl = averageAgl(state.sample, now);
    smoothAgl = smoothValue(smoothAgl, avgAgl, dt, tau);
    smoothAt = now;
  } else resetSmoothing();
  const model = pauseDisplay.render(state.sample, profile, buildDisplayModel({
    profile,
    validation,
    sample: state.sample,
    link,
    manualBallast: f,
    ias: smoothIas,
    tas: smoothTas,
    aglFt: smoothAgl,
    aglReadFt: avgAgl,
    flap: resolver.resolve(profile, state.sample, now),
    units: speedUnit(state.units),
    windUnit: windUnit(state.windUnit),
    height: state.height === 'm' ? 'm' : 'ft',
    agl: aglFromState(state),
    groupHiddenFlapLabels: state.groupHiddenFlapLabels === true,
    showAllFlapTransitions: state.showAllFlapTransitions === true,
    vneRibbonScale: state.vneRibbonScale,
  }));
  slider.render(profile, model.weight, { f: typeof f === 'number' && isFinite(f) ? Math.max(0, Math.min(1, f)) : profile.ballast.default_fraction, unconfirmed: false, restored: false }, state.weightUnit === 'lb' ? 'lb' : 'kg', model.frozen);
  strip.render(model, { profile, showBallast: state.showBallast !== false, showAgl: state.showAgl !== false, simpleFlap: state.simpleFlap === true, highlightRecommended: state.highlightRecommended === true, showTransitions: state.showTransitions === true, showWind: state.showWind !== false, showTas: state.showTasExtension === true, barShading: state.barShading !== false });
}

function aglFromState(state: CockpitState): AglScale | undefined {
  const agl = state.agl;
  if (!agl) return undefined;
  if (typeof agl.bottom_m !== 'number' || typeof agl.top_m !== 'number' || typeof agl.low_m !== 'number' || typeof agl.high_m !== 'number') return undefined;
  return agl;
}

let latest: CockpitState | null = null;

/**
 * In the sim (?sim=1) the page is always transparent. With the background setting off the card and
 * bar tracks are transparent too: MSFS blurs the scene behind any translucent pixel, so a faded dark
 * card looks frosted.
 */
const inSim = /[?&]sim=1(&|$)/.test(location.search);
const bgStyle = document.createElement('style');
let simBackground: boolean | null = null;
function applySimBackground(on: boolean): void {
  if (!inSim || on === simBackground) return;
  simBackground = on;
  if (!bgStyle.parentNode) document.getElementsByTagName('head')[0].appendChild(bgStyle);
  bgStyle.textContent = on ? 'html,body{background:transparent !important;}'
    : 'html,body,.fh-panel,.fh-track,.fh-agltrack,.fh-cells{background:transparent !important;}';
}
applySimBackground(true);

function poll(): void {
  xhr('GET', '/api/state', null, (status, text) => {
    let next: CockpitState | null = null;
    if (status === 200) {
      try {
        next = JSON.parse(text) as CockpitState;
      } catch {
        next = null;
      }
    }
    if (next) { latest = next; applySimBackground(next.panelBackground !== false); }
    else if (latest) {
      latest = null;
      unavailable();
    }
    setTimeout(poll, POLL_MS);
  });
}

/** Redraws between polls so the smoothed markers glide instead of stepping at the poll rate. */
function frame(): void {
  if (latest) paint(latest);
  nextFrame(frame);
}

function nextFrame(fn: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
  else setTimeout(fn, 33);
}

function unavailable(): void {
  setText(note, 'Waiting for Flap Happy.');
  profileId = '';
  aircraftTitle = null;
  shownBallast = -1;
  manualMode = false;
  holdUntil = 0;
  resolver.reset();
  pauseDisplay.reset();
  resetSmoothing();
  note.style.display = 'block';
  strip.el.style.display = 'none';
  slider.render(null, { kg: null, fraction: null, anchorsValid: false, overweight: false }, { f: 0, unconfirmed: false, restored: false });
}
unavailable();
poll();
nextFrame(frame);

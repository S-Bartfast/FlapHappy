import { describe, expect, it } from 'vitest';
import { buildDisplayModel, deriveLink, PauseDisplay, STALE_MS } from '../../core/display-model';
import { CurrentFlapResolver } from '../../core/flapmap';
import { validateProfile } from '../../core/validate';
import { createBlankProfile } from '../../core/profile';
import { effectiveBoundaries } from '../../core/scale';
import { initialBallast, ballastReadout, snapFraction } from '../../core/ballast';
import { defaultSettings, normalizeSettings } from '../../core/settings';
import { heightToMetres, metresToHeight } from '../../core/units';
import { selectProfileId } from '../../core/select';
import { makeProfile, sample } from './helpers';
import type { SimSample } from '../../core/sim';
import { SETTINGS_SCHEMA, type Profile, type ProfileMeta } from '../../core/types';

function model(p: Profile | null, s: SimSample | null, f = 0, link = 'live' as 'live' | 'waiting' | 'nodata' | 'paused', ias?: number | null) {
  const v = p ? validateProfile(p) : null;
  const flap = p ? new CurrentFlapResolver().resolve(p, s, 1000) : ({ status: 'unknown', rowIndex: null, label: null, handleIndex: null, via: null } as const);
  return buildDisplayModel({ profile: p, validation: v, sample: s ? { ...s, totalWeightKg: 400 + f * 200 } : null, link, ias: ias ?? null, flap });
}

describe('display model', () => {
  it('holds the complete visual model only for a confirmed pause and suppresses active alerts', () => {
    const p = makeProfile(6);
    const held = sample({ inFlight: false, iasKt: 86, pauseSnapshot: true, flapCount: 6, flapIndex: 2, aglFt: 900, windKt: 17 });
    expect(deriveLink(held, 1000, 1000 + STALE_MS + 1)).toBe('paused');
    const shown = model(p, held, 0, 'paused');
    expect(shown.iasText).toBe('86 kt');
    expect(shown.statusText).toBe('Paused');
    const live = model(p, { ...held, inFlight: true, pauseSnapshot: undefined });
    expect(shown).toEqual({ ...live, link: 'paused', statusText: 'Paused', frozen: true, frozenAlert: live.alert, alert: null });
    const cache = new PauseDisplay();
    const smooth = model(p, { ...held, inFlight: true, pauseSnapshot: undefined }, 0, 'live', 75);
    cache.render(held, p, smooth);
    expect(cache.render(held, p, shown)).toEqual({ ...smooth, link: 'paused', statusText: 'Paused', frozen: true, frozenAlert: smooth.alert, alert: null });
    cache.reset();
    expect(cache.render(held, p, shown)).toEqual(shown);
    // The cockpit polls at its own cadence and may miss the final frame.
    const earlier = { ...held, t: held.t - 100, flightEpoch: 1, inFlight: true, pauseSnapshot: undefined };
    cache.render(earlier, p, smooth);
    expect(cache.render({ ...held, flightEpoch: 1 }, p, shown).marker).toEqual(smooth.marker);
    expect(cache.render({ ...held, flightEpoch: 2 }, p, shown)).toEqual(shown);
    cache.render(earlier, p, smooth);
    cache.render({ ...earlier, connected: false }, p, model(p, earlier, 0, 'waiting'));
    expect(cache.render({ ...held, flightEpoch: 1 }, p, shown)).toEqual(shown);
    expect(model(p, sample({ inFlight: false, iasKt: 86 }), 0, 'paused').iasText).toBe('--- kt');
    expect(deriveLink({ ...held, connected: false }, 1000, 5000)).toBe('waiting');
    expect(model(p, held, 0, 'waiting').iasText).toBe('--- kt');
  });

  it('simple guidance recommends by profile order, not flap label or handle index', () => {
    const p = makeProfile(6);
    ['L', '6', '5', 'N', '4-3', '1'].forEach((label, i) => { p.flaps[i].label = label; });
    const at = (iasKt: number) => model(p, sample({ flapIndex: 2, flapCount: 6, iasKt })).simple;
    expect(at(70)).toEqual({ current: 'N', suggestion: { label: '5', direction: 'slower' } });
    expect(at(94)).toEqual({ current: 'N', suggestion: { label: '4-3', direction: 'faster' } });
    expect(at(82)).toEqual({ current: 'N', suggestion: null });
    expect(at(88).suggestion).toEqual({ label: '4-3', direction: 'faster' });
    for(const ias of [25,24.5,19,0])expect(at(ias).suggestion).toEqual({label:'L',direction:'slower'});
    expect(at(-1).suggestion).toBeNull();
    expect(at(200).suggestion).toEqual({ label: '1', direction: 'faster' });
  });

  it('simple guidance clears invalid recommendations and uses raw IAS consistently in both views', () => {
    const p = makeProfile(6);
    const s = sample({ flapIndex: 3, flapCount: 6, iasKt: 94 });
    expect(model(p, s, 0, 'live', 65).simple).toEqual(model(p, s, 0, 'live').simple);
    expect(model(p, sample({ ...s, onGround: true })).simple.suggestion).toBeNull();
    expect(model(p, sample({ ...s, iasKt: null }), 0, 'live', 94).simple.suggestion).toBeNull();
    expect(model(p, sample({ ...s, flapIndex: null, flapPercent: null })).simple.suggestion).toBeNull();
    expect(model(p, s, 0, 'nodata').simple).toEqual({ current: null, suggestion: null });
    expect(model(p, s, 0, 'paused').simple.suggestion).toBeNull();
    expect(model(makeProfile(0), s).simple.suggestion).toBeNull();
    p.transitions[0].no_ballast_kt = null;
    expect(model(p, s).simple.suggestion).toBeNull();
  });

  it('has N cells, N + 1 ticks, and exactly one current cell for N = 1, 2, 6, 10', () => {
    for (const n of [1, 2, 6, 10]) {
      const p = makeProfile(n);
      for (let row = 0; row < n; row++) {
        const m = model(p, sample({ flapIndex: n - 1 - row, flapCount: n, iasKt: 60 }));
        expect(m.cells).toHaveLength(n);
        expect(m.ticks).toHaveLength(n + 1);
        expect(m.edges).toHaveLength(n + 1);
        expect(m.cells.filter((c) => c.state === 'current')).toHaveLength(1);
        expect(m.currentRow).toBe(row);
      }
    }
  });

  it('highlights only the current flap even when the marker is over another column', () => {
    const p = makeProfile(6);
    const b = effectiveBoundaries(p, 0)!;
    const m = model(p, sample({ flapIndex: 4, flapCount: 6, iasKt: (b[4] + b[5]) / 2 }));
    expect(m.currentRow).toBe(1);
    expect(m.marker.pos).toBeGreaterThan(m.edges![4]);
    expect(m.marker.pos).toBeLessThan(m.edges![5]);
  });

  it('ticks follow the ballast fraction', () => {
    const p = makeProfile(2);
    expect(model(p, sample({ flapCount: 2 }), 0).ticks).toEqual(['40', '52', '82']);
    expect(model(p, sample({ flapCount: 2 }), 1).ticks).toEqual(['50', '66', '82']);
  });

  it('FLAP ? badge when unreadable, with the bar and marker still working', () => {
    const p = makeProfile(3);
    const m = model(p, sample({ flapIndex: null, flapPercent: null, flapCount: 3, iasKt: 60 }));
    expect(m.badge).toEqual({ kind: 'unknown', text: 'FLAP ?' });
    expect(m.currentRow).toBeNull();
    expect(m.cells.every((c) => c.state === 'other')).toBe(true);
    expect(m.marker.pos).not.toBeNull();
  });

  it('an index that is not on a row shows #index and no highlighted cell', () => {
    const p = makeProfile(3);
    const m = model(p, sample({ flapIndex: 3, flapCount: 4, iasKt: 60 }));
    expect(m.badge).toEqual({ kind: 'other', text: '#3' });
    expect(m.cells.filter((c) => c.state === 'current')).toHaveLength(0);
  });

  it('off-scale IAS pins the marker and raises LOW / FAST', () => {
    const p = makeProfile(3);
    const lowInFlight = model(p, sample({ iasKt: 30, flapCount: 3 }));
    expect(lowInFlight.marker.pos).toBe(0);
    expect(lowInFlight.alert).toBe('LOW');
    const fast = model(p, sample({ iasKt: 200, tasKt: 200, flapCount: 3 }));
    expect(fast.marker.pos).toBe(1);
    expect(fast.alert).toBe('FAST');
  });

  it('greys the bar and hides the marker on the ground or below 25 kt', () => {
    const p = makeProfile(3);
    expect(model(p, sample({ onGround: true, iasKt: 60, flapCount: 3 })).marker).toEqual({ pos: null, region: null, greyed: true });
    expect(model(p, sample({ iasKt: 10, flapCount: 3 })).marker.greyed).toBe(true);
  });

  it('link states: waiting, no data, paused', () => {
    const p = makeProfile(3);
    expect(model(null, null, 0, 'waiting').statusText).toBe('Waiting for MSFS...');
    expect(model(p, sample(), 0, 'nodata').statusText).toBe('No data');
    expect(model(p, sample(), 0, 'nodata').iasText).toBe('--- kt');
    expect(model(p, sample({ inFlight: false }), 0, 'paused').statusText).toMatch(/Paused/);
    expect(model(p, sample(), 0, 'waiting').currentRow).toBeNull();
  });

  it('deriveLink: stale data becomes no data after 1.5 s', () => {
    const s = sample();
    expect(deriveLink(null, 0, 0)).toBe('waiting');
    expect(deriveLink(sample({ connected: false }), 0, 0)).toBe('waiting');
    expect(deriveLink(s, 1000, 1000 + STALE_MS)).toBe('live');
    expect(deriveLink(s, 1000, 1000 + STALE_MS + 1)).toBe('nodata');
    expect(deriveLink(sample({ inFlight: false }), 1000, 1100)).toBe('paused');
  });

  it('incomplete profile: no bar, message, but cells and the current flap still work', () => {
    const p = makeProfile(6);
    p.vs_min.no_ballast_kt = null;
    const m = model(p, sample({ flapIndex: 5, flapCount: 6 }));
    expect(m.mode).toBe('incomplete');
    expect(m.barVisible).toBe(false);
    expect(m.incompleteMessage).toBe('profile incomplete: open settings');
    expect(m.currentRow).toBe(0);
    expect(m.cells.filter((c) => c.state === 'current')).toHaveLength(1);
  });

  it('N = 0 is "no flaps" with an unsegmented bar when Vs and Vne are set', () => {
    const p = createBlankProfile();
    p.weight_kg = { light: 400, heavy: 600 };
    p.vs_min = { no_ballast_kt: 40, max_ballast_kt: 40 };
    p.vne = 120;
    const m = model(p, sample({ iasKt: 80 }));
    expect(m.mode).toBe('noflaps');
    expect(m.cells).toHaveLength(0);
    expect(m.barVisible).toBe(true);
    expect(m.edges).toEqual([0, 1]);
    expect(m.marker.pos).toBeCloseTo(0.5, 5);
  });

  it('shows raw IAS in the readout and the smoothed value drives the marker', () => {
    const p = makeProfile(2);
    const m = model(p, sample({ iasKt: 104.2, flapCount: 2 }), 0, 'live', 46);
    expect(m.iasText).toBe('104 kt');
    expect(m.marker.pos).toBeCloseTo((46 - 40) / (82 - 40), 8);
  });

  it('the averaged height drives the readout and the smoothed height drives the bar', () => {
    const p = makeProfile(2);
    const input = {
      profile: p,
      validation: validateProfile(p),
      sample: sample({ aglFt: 600, flapCount: 2 }),
      link: 'live' as const,
      manualBallast: 0,
      ias: null,
      flap: new CurrentFlapResolver().resolve(p, sample({ flapCount: 2 }), 1000),
    };
    const m = buildDisplayModel({ ...input, aglFt: 200, aglReadFt: 450 });
    expect(m.aglText).toBe('450 ft');
    expect(m.aglPos).toBe(0);
    expect(m.aglInBand).toBe(false);
    expect(buildDisplayModel({ ...input, aglFt: 200 }).aglText).toBe('600 ft');
  });

  it('km/h converts the readout and the tick numbers from knots', () => {
    const p = makeProfile(2);
    const m = buildDisplayModel({
      profile: p,
      validation: validateProfile(p),
      sample: sample({ iasKt: 100, flapCount: 2 }),
      link: 'live',
      ias: null,
      flap: new CurrentFlapResolver().resolve(p, sample({ iasKt: 100, flapCount: 2 }), 1000),
      units: 'kmh',
    });
    expect(m.iasText).toBe('185 km/h');
    expect(m.ticks![0]).toBe(String(Math.round(40 * 1.852)));
    expect(m.aglText).toBe('--- ft');
    expect(m.aglPos).toBeNull();
  });

  it('scales height from 200 ft to 1000 ft and turns green from 400 ft to 800 ft', () => {
    const p = makeProfile(2);
    const at = (ft: number) => model(p, sample({ aglFt: ft, flapCount: 2 }));
    expect(at(100).aglPos).toBe(0);
    expect(at(100).aglInBand).toBe(false);
    expect(at(200).aglPos).toBe(0);
    expect(at(400).aglText).toBe('400 ft');
    expect(at(400).aglPos).toBeCloseTo(0.25, 5);
    expect(at(400).aglInBand).toBe(true);
    expect(at(600).aglPos).toBeCloseTo(0.5, 5);
    expect(at(600).aglInBand).toBe(true);
    expect(at(800).aglPos).toBeCloseTo(0.75, 5);
    expect(at(800).aglInBand).toBe(true);
    expect(at(900).aglInBand).toBe(false);
    expect(at(900).aglPos).toBeCloseTo(0.875, 5);
    expect(at(2500).aglText).toBe('2500 ft');
    expect(at(2500).aglPos).toBe(1);
    expect(at(600).aglMarks).toEqual(['400', '600', '800']);
    const metric = buildDisplayModel({
      profile: p,
      validation: validateProfile(p),
      sample: sample({ aglFt: 1000, flapCount: 2 }),
      link: 'live',
      manualBallast: 0,
      ias: null,
      flap: new CurrentFlapResolver().resolve(p, sample({ flapCount: 2 }), 1000),
      units: 'kmh',
      height: 'm',
    });
    expect(metric.aglText).toBe('305 m');
    expect(metric.aglPos).toBe(1);
    expect(metric.aglInBand).toBe(false);
    expect(metric.aglMarks).toEqual(['122', '183', '244']);
    const waiting = model(p, sample({ aglFt: 600, flapCount: 2 }), 0, 'waiting');
    expect(waiting.aglText).toBe('--- ft');
    expect(waiting.aglPos).toBeNull();
    expect(waiting.aglInBand).toBe(false);
    expect(at(600).windText).toBe('--- kt');
    expect(model(p, sample({ windKt: 12, flapCount: 2 })).windText).toBe('12 kt');
    const windMetric = buildDisplayModel({
      profile: p,
      validation: validateProfile(p),
      sample: sample({ windKt: 10, flapCount: 2 }),
      link: 'live',
      manualBallast: 0,
      ias: null,
      flap: new CurrentFlapResolver().resolve(p, sample({ flapCount: 2 }), 1000),
      units: 'kmh',
    });
    expect(windMetric.windText).toBe('19 km/h');
  });

  it('uses Bottom, Top, Low and High for the height bar', () => {
    const p = makeProfile(2);
    const agl = { bottom_m: 0, top_m: 152.4, low_m: 91.44, high_m: 30.48 };
    const at = (ft: number) =>
      buildDisplayModel({
        profile: p,
        validation: validateProfile(p),
        sample: sample({ aglFt: ft, flapCount: 2 }),
        link: 'live',
        manualBallast: 0,
        ias: null,
        flap: new CurrentFlapResolver().resolve(p, sample({ flapCount: 2 }), 1000),
        agl,
      });
    expect(at(0).aglPos).toBe(0);
    expect(at(250).aglPos).toBeCloseTo(0.5, 5);
    expect(at(250).aglInBand).toBe(true);
    expect(at(50).aglInBand).toBe(false);
    expect(at(400).aglInBand).toBe(false);
    expect(at(600).aglPos).toBe(1);
    expect(at(200).aglMarks).toEqual(['100', '200', '300']);
    expect(at(200).aglMarkPos[0]).toBeCloseTo(0.2, 5);
    expect(at(200).aglMarkPos[2]).toBeCloseTo(0.6, 5);
    const outside = { bottom_m: 0, top_m: 121.92, low_m: 152.4, high_m: 243.84 };
    const hidden = buildDisplayModel({
      profile: p,
      validation: validateProfile(p),
      sample: sample({ aglFt: 200, flapCount: 2 }),
      link: 'live',
      manualBallast: 0,
      ias: null,
      flap: new CurrentFlapResolver().resolve(p, sample({ flapCount: 2 }), 1000),
      agl: outside,
    });
    expect(hidden.aglInBand).toBe(false);
    expect(hidden.aglMarkPos).toEqual([null, null, null]);
    expect(heightToMetres(200, 'ft')).toBe(60.96);
    expect(metresToHeight(60.96, 'ft')).toBe(200);
    expect(metresToHeight(60.96, 'm')).toBe(61);
    expect(heightToMetres(61, 'm')).toBe(61);
  });
});

describe('ballast state, settings and selection', () => {
  it('snaps and clamps the fraction', () => {
    expect(snapFraction(0.52, 0.05)).toBeCloseTo(0.5, 10);
    expect(snapFraction(1.4, 0.05)).toBe(1);
    expect(snapFraction(-1, 0.05)).toBe(0);
    expect(snapFraction(0.123, 0)).toBeCloseTo(0.123, 10);
  });

  it('starts at the last saved ballast, or the default when none is saved', () => {
    const p = makeProfile(2);
    expect(initialBallast(p, undefined)).toEqual({ f: 1, unconfirmed: true, restored: false });
    expect(initialBallast(p, 0.6)).toEqual({ f: 0.6, unconfirmed: true, restored: true });
    p.ballast.default_fraction = 0.25;
    expect(initialBallast(p, undefined).f).toBe(0.25);
    expect(initialBallast(p, 0.6).f).toBe(0.6);
  });

  it('readout shows percent and optional litres', () => {
    const p = makeProfile(2);
    expect(ballastReadout(p, 0.6)).toBe('60%');
    p.ballast.max_ballast_litres = 200;
    expect(ballastReadout(p, 0.6)).toBe('60% 120 L');
  });

  it('normalises settings tolerantly', () => {
    expect(normalizeSettings(null)).toEqual(defaultSettings());
    const s = normalizeSettings({ schema: SETTINGS_SCHEMA, ballast_by_profile: { a: 3, b: 'x' }, ui: { opacity: 0.1, zoom: 9, compact: true }, window: { x: 1, y: 2, width: 3, height: 4 }, active_by_title: { t: 'p', u: 4 } });
    expect(s.ballast_by_profile).toEqual({ a: 1 });
    expect(s.ui.simple_flap).toBe(false);
    expect(s.ui).toMatchObject({ opacity: 0.3, zoom: 3, compact: true, show_ballast: true, show_agl: true, show_transitions: false, show_wind: true, bar_shading: true });
    expect(defaultSettings().ui).toMatchObject({ settings_section_open: false, profile_section_open: false });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: {} }).ui).toMatchObject({ settings_section_open: false, profile_section_open: false });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { settings_section_open: true } }).ui).toMatchObject({ settings_section_open: true, profile_section_open: false });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { profile_section_open: true } }).ui).toMatchObject({ settings_section_open: false, profile_section_open: true });
    const expanded = { ...s, ui: { ...s.ui, settings_section_open: true, profile_section_open: true } };
    expect(normalizeSettings(JSON.parse(JSON.stringify(expanded))).ui).toMatchObject({ settings_section_open: true, profile_section_open: true });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { settings_section_open: 'true', profile_section_open: null } }).ui).toMatchObject({ settings_section_open: false, profile_section_open: false });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { bar_shading: false } }).ui.bar_shading).toBe(false);
    expect(defaultSettings().ui.vne_ribbon_scale).toBe('dynamic');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { vne_ribbon_scale: 'fixed' } }).ui.vne_ribbon_scale).toBe('fixed');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { vne_ribbon_scale: 'other' } }).ui.vne_ribbon_scale).toBe('dynamic');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, ui: { show_ballast: false, show_agl: false } }).ui).toMatchObject({ show_ballast: false, show_agl: false });
    expect(s.window).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(s.active_by_title).toEqual({ t: 'p' });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, units: 'kmh' }).units).toBe('kmh');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, units: 'kmh' }).height).toBe('m');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, units: 'kmh', height: 'ft' }).height).toBe('ft');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, units: 'mph' }).units).toBe('mph');
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, agl: { bottom_m: 0, top_m: 99999, low_m: 'x' } }).agl).toEqual({ bottom_m: 0, top_m: 18288, low_m: 121.92, high_m: 243.84 });
    expect(normalizeSettings({ schema: SETTINGS_SCHEMA, agl: { bottom_ft: 200, top_ft: 1000 } }).agl.bottom_m).toBe(60.96);
    expect(normalizeSettings({ schema: 'flaphappy.settings/0', units: 'kmh' })).toEqual(defaultSettings());
  });

  it('auto-selects by remembered choice, then title match, then last used', () => {
    const m = (id: string, match: string[], incomplete = false): ProfileMeta => ({ id, filename: id + '.json', incomplete, match, source: 'user' });
    const metas = [m('a', ['AS 33'], true), m('b', ['AS 33']), m('c', ['JS3'])];
    const st = defaultSettings();
    expect(selectProfileId(metas, st, 'Got Friends AS 33 Me')).toBe('b');
    st.active_by_title['Got Friends AS 33 Me'] = 'a';
    expect(selectProfileId(metas, st, 'Got Friends AS 33 Me')).toBe('a');
    // A title nothing claims has no profile; the last used one is only for when no title is known.
    expect(selectProfileId(metas, st, 'Unknown glider')).toBeNull();
    expect(selectProfileId(metas, st, null)).toBe('a');
    st.last_profile_id = 'c';
    expect(selectProfileId(metas, st, null)).toBe('c');
    expect(selectProfileId(metas, st, 'Simulated glider')).toBe('c'); // the Demo's glider is not a real aircraft
    expect(selectProfileId([], st, 'x')).toBeNull();
    // A remembered choice whose profile has gone is ignored, then the title match applies.
    st.active_by_title['Got Friends AS 33 Me'] = 'deleted';
    expect(selectProfileId(metas, st, 'Got Friends AS 33 Me')).toBe('b');
    expect(selectProfileId(metas.filter((x) => x.id !== 'b' && x.id !== 'a'), st, 'Got Friends AS 33 Me')).toBeNull();
  });
});

describe('simple display preference', () => {
  it('defaults off, accepts only true, and preserves the independent transition and ballast choices', () => {
    expect(defaultSettings().ui.simple_flap).toBe(false);
    const d = defaultSettings();
    const saved = normalizeSettings({ ...d, ui: { ...d.ui, simple_flap: true, show_transitions: true, show_ballast: false } });
    expect(saved.ui).toMatchObject({ simple_flap: true, show_transitions: true, show_ballast: false });
    expect(normalizeSettings({ ...d, ui: { ...d.ui, simple_flap: 'true' } }).ui.simple_flap).toBe(false);
  });
});

it('keeps the scale visible without stall IAS but never emits LOW from its estimated floor',()=>{
 const p=makeProfile(4);p.vs_min={no_ballast_kt:null,max_ballast_kt:null};
 expect(validateProfile(p).ok).toBe(true);
 const below=model(p,sample({iasKt:30,flapCount:4}));expect(below.barVisible).toBe(true);expect(below.marker.pos).toBe(0);expect(below.alert).toBeNull();
 expect(model(p,sample({iasKt:30,flapCount:4,flapIndex:2}),0,'live',60).simple.suggestion).toEqual({label:'1',direction:'slower'});
 expect(model(p,sample({iasKt:160,tasKt:160,flapCount:4})).alert).toBe('FAST');
 p.vs_min={no_ballast_kt:40,max_ballast_kt:50};expect(model(p,sample({iasKt:30,flapCount:4})).alert).toBe('LOW');
 expect(model(p,sample({iasKt:30,flapCount:4,flapIndex:2}),0,'live',60).simple.suggestion).toEqual({label:'1',direction:'slower'});
});

it('estimates the visual floor using shown dividers and recommends the slowest physical group', () => {
  const p = makeProfile(4);
  p.vs_min = { no_ballast_kt: null, max_ballast_kt: null };
  p.transitions[0] = { no_ballast_kt: null, max_ballast_kt: null, exclude_from_display: true };
  expect(validateProfile(p).ok).toBe(true);
  expect(effectiveBoundaries(p, 0)).toEqual([52, 64, 76, 114]);
  const below = model(p, sample({ iasKt: 19, flapCount: 4, flapIndex: 1 }), 0, 'live', 60);
  expect(below.cells.map(cell => cell.label)).toEqual(['2', '3', '4']);
  expect(below.simple).toEqual({ current: '3', suggestion: { label: '2', direction: 'slower' } });
  expect(below.alert).toBeNull();
  p.transitions[1].exclude_from_display = true;
  expect(effectiveBoundaries(p, 0)).toEqual([0, 76, 114]);
});

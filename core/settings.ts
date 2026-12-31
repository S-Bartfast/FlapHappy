import { normalizePanelDestination } from './panel-install';
import { SETTINGS_SCHEMA, type Settings } from './types';
import { defaultAglScale, feetToMetres, roundMetres, speedUnit, windUnit, type SpeedUnit } from './units';
import { clamp01 } from './profile';

export function defaultSettings(): Settings {
  return {
    schema: SETTINGS_SCHEMA,
    last_profile_id: null,
    active_by_title: {},
    ballast_by_profile: {},
    units: 'kt',
    weight_unit: 'kg',
    wind_unit: 'auto',
    height: 'ft',
    agl: defaultAglScale(),
    ui: { compact: true, always_on_top: false, opacity: 1, demo_mode: false, external_panel_on_launch: false, settings_section_open: false, profile_section_open: false, wsg_download_on_startup: true, show_ballast: true, show_agl: true, simple_flap: false, group_hidden_flap_labels: false, show_all_flap_transitions: false, highlight_recommended: false, auto_hide_external: false, panel_background: true, show_transitions: false, show_wind: true, show_tas_extension: false, vne_ribbon_scale: 'dynamic', bar_shading: true },
    panel_destination: normalizePanelDestination(null),
    window: null,
    main_window: null,
  };
}

function obj(x: unknown): Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

/** Current settings only. A missing file or another schema id falls back to defaults. Malformed fields do too. */
export function normalizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  const r = obj(raw);
  if (r.schema !== SETTINGS_SCHEMA) return d;
  const ui = obj(r.ui);
  const byTitle: Record<string, string> = {};
  const t = obj(r.active_by_title);
  for (const k of Object.keys(t)) if (typeof t[k] === 'string') byTitle[k] = t[k] as string;
  const ballast: Record<string, number> = {};
  const b = obj(r.ballast_by_profile);
  for (const k of Object.keys(b)) if (typeof b[k] === 'number' && isFinite(b[k] as number)) ballast[k] = clamp01(b[k] as number);
  const bounds = (raw: unknown) => {
    const w = obj(raw);
    return typeof w.x === 'number' && typeof w.y === 'number' && typeof w.width === 'number' && typeof w.height === 'number' &&
      [w.x, w.y, w.width, w.height].every(Number.isFinite) && w.width > 0 && w.height > 0
      ? { x: w.x, y: w.y, width: w.width, height: w.height } : null;
  };
  const num = (x: unknown, def: number, lo: number, hi: number) =>
    typeof x === 'number' && isFinite(x) ? Math.max(lo, Math.min(hi, x)) : def;
  const units: SpeedUnit = speedUnit(r.units);
  const height = r.height === 'm' || r.height === 'ft' ? r.height : units === 'kmh' ? 'm' : 'ft';
  const aglIn = obj(r.agl);
  const aglM = (m: unknown, ft: unknown, def: number) => {
    const n = typeof m === 'number' && isFinite(m) ? m : typeof ft === 'number' && isFinite(ft) ? feetToMetres(ft) : def;
    return Math.max(0, Math.min(18288, roundMetres(n)));
  };
  return {
    schema: SETTINGS_SCHEMA,
    last_profile_id: typeof r.last_profile_id === 'string' ? r.last_profile_id : null,
    active_by_title: byTitle,
    ballast_by_profile: ballast,
    units,
    weight_unit: r.weight_unit === 'lb' ? 'lb' : 'kg',
    wind_unit: windUnit(r.wind_unit),
    height,
    agl: {
      bottom_m: aglM(aglIn.bottom_m, aglIn.bottom_ft, d.agl.bottom_m),
      top_m: aglM(aglIn.top_m, aglIn.top_ft, d.agl.top_m),
      low_m: aglM(aglIn.low_m, aglIn.low_ft, d.agl.low_m),
      high_m: aglM(aglIn.high_m, aglIn.high_ft, d.agl.high_m),
    },
    ui: {
      compact: true,
      always_on_top: ui.always_on_top === true,
      opacity: num(ui.opacity, d.ui.opacity, 0.1, 1),
      demo_mode: ui.demo_mode === true,
      external_panel_on_launch: ui.external_panel_on_launch === true,
      settings_section_open: ui.settings_section_open === true,
      profile_section_open: ui.profile_section_open === true,
      wsg_download_on_startup: ui.wsg_download_on_startup !== false,
      show_ballast: ui.show_ballast !== false,
      show_agl: ui.show_agl !== false,
      simple_flap: ui.simple_flap === true,
      auto_hide_external: ui.auto_hide_external === true,
      panel_background: ui.panel_background !== false,
      group_hidden_flap_labels: ui.group_hidden_flap_labels === true,
      show_all_flap_transitions: ui.show_all_flap_transitions === true,
      highlight_recommended: ui.highlight_recommended === true,
      show_transitions: ui.show_transitions === true,
      show_wind: ui.show_wind !== false,
      show_tas_extension: ui.show_tas_extension === true,
      vne_ribbon_scale: ui.vne_ribbon_scale === 'fixed' ? 'fixed' : 'dynamic',
      bar_shading: ui.bar_shading !== false,
    },
    panel_destination: normalizePanelDestination(r.panel_destination),
    window: bounds(r.window),
    main_window: bounds(r.main_window),
  };
}

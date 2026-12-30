import type { Profile } from './types';
import type { SimSample } from './sim';

/** Authoritative active profile/ballast snapshot, separate from any editor draft. */
export interface ActiveSession {
  revision: number;
  launchUnits?: import('./units').DisplayUnitOverrides;
  ready: boolean;
  profile: Profile | null;
  ballast: number;
}

/** Live display state published by the main process for the shared in-sim and external display. */
export interface CockpitState {
  ready: boolean;
  profile: Profile | null;
  sample: SimSample | null;
  /** When the session last received `sample`, in ms. */
  receivedAt: number;
  /** Manual ballast fraction (ignored for profiles with valid loaded-weight anchors). */
  ballast: number;
  units: import('./units').SpeedUnit;
  windUnit?: import('./units').WindUnit;
  height: 'ft' | 'm';
  weightUnit?: 'kg' | 'lb';
  /** AGL bar ends and the green band, in feet. */
  agl: { bottom_m: number; top_m: number; low_m: number; high_m: number };
  showBallast: boolean;
  showAgl: boolean;
  /** Missing on an older desktop app means ordinary ribbon mode. */
  simpleFlap?: boolean;
  /** Optional for older apps; applied by the in-sim toolbar wrapper only. */
  autoHideExternal?:boolean;
  /** Missing on older apps means the dark card is drawn. */
  panelBackground?:boolean;
  /** Panel opacity 0.1-1; the in-sim toolbar wrapper applies it too. */
  opacity?:number;
  groupHiddenFlapLabels?: boolean;
  showAllFlapTransitions?: boolean;
  showTransitions: boolean;
  /** Missing on older app feeds defaults to dynamic. */
  vneRibbonScale?: import('./types').VneRibbonScale;
  highlightRecommended?:boolean;
  showWind: boolean;
  /** Optional for older apps; missing means hidden. */
  showTasExtension?: boolean;
  /** Cylinder shading on the IAS and AGL fills. Missing means on. */
  barShading: boolean;
}

export const COCKPIT_PORT = 47321;

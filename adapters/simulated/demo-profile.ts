import type { Profile } from '../../core/types';
import { validWeightAnchors } from '../../core/weight';
import { handleIndexOf } from '../../core/profile';
import type { SimControls } from './simulated-source';

/** Physical positions, not display groups. Incomplete or duplicate labels cannot form a named selector. */
export function demoFlapPositions(profile: Profile | null): { index: number; label: string }[] {
  if (!profile || !profile.flaps.length) return [];
  const items = profile.flaps.map((f, i) => ({ index: handleIndexOf(profile, i), label: f.label.trim() }));
  return items.every(x => !!x.label) && new Set(items.map(x => x.label)).size === items.length ? items : [];
}

/** Only an explicitly loaded Demo Tool profile can set synthetic flap metadata. */
export function primeDemoFlaps(controls: SimControls, profile: Profile | null): void {
  const positions = demoFlapPositions(profile);
  if (!positions.length) return;
  const n = positions.length;
  const metadata = profile?.handle_count;
  controls.flapCount = typeof metadata === 'number' && Number.isInteger(metadata) && metadata >= n ? metadata : n;
  controls.flapIndex = Math.max(0, Math.min(n - 1, Math.round(controls.flapIndex)));
}

/** Seed missing synthetic mass from the Demo Tool profile's own Light reference. */
export function primeDemoWeight(controls: SimControls, profile: Profile | null): boolean {
  if (!profile || !validWeightAnchors(profile) ||
      (typeof controls.totalWeightKg === 'number' && isFinite(controls.totalWeightKg) && controls.totalWeightKg > 0)) return false;
  controls.totalWeightKg = profile.weight_kg.light!;
  return true;
}

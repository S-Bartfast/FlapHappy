import { describe, expect, it } from 'vitest';
import { demoFlapPositions, primeDemoFlaps, primeDemoWeight } from '../../adapters/simulated/demo-profile';
import { defaultControls } from '../../adapters/simulated/simulated-source';
import { makeProfile } from './helpers';

describe('independent Demo Tool profile helpers', () => {
  it('preserves every physical detent even with hidden dividers', () => {
    const p = makeProfile(3);
    p.flaps = [{ label: 'L' }, { label: '2' }, { label: '1' }];
    p.transitions[0].exclude_from_display = true;
    expect(demoFlapPositions(p)).toEqual([{ index: 2, label: 'L' }, { index: 1, label: '2' }, { index: 0, label: '1' }]);
    const raw = defaultControls();
    raw.flapIndex = 7;
    primeDemoFlaps(raw, p);
    expect([raw.flapIndex, raw.flapCount]).toEqual([2, 3]);
    p.handle_count = 4;
    primeDemoFlaps(raw, p);
    expect(raw.flapCount).toBe(4);
  });

  it('does not alter raw controls without a usable named profile', () => {
    const raw = defaultControls();
    primeDemoFlaps(raw, null);
    const p = makeProfile(2);
    p.flaps[1].label = p.flaps[0].label;
    expect(demoFlapPositions(p)).toEqual([]);
    primeDemoFlaps(raw, p);
    expect(raw).toEqual(defaultControls());
  });

  it('only primes missing synthetic mass from valid weight anchors', () => {
    const raw = defaultControls();
    expect(primeDemoWeight(raw, null)).toBe(false);
    const p = makeProfile(3);
    expect(primeDemoWeight(raw, p)).toBe(true);
    expect(raw.totalWeightKg).toBe(400);
    raw.totalWeightKg = 500;
    expect(primeDemoWeight(raw, p)).toBe(false);
    expect(raw.totalWeightKg).toBe(500);
    raw.totalWeightKg = null;
    p.weight_kg.light = null;
    expect(primeDemoWeight(raw, p)).toBe(false);
    expect(raw.totalWeightKg).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { open } from 'node-simconnect';
import { SimConnectSource } from '../../adapters/electron/simconnect-source';
import type { SimSample } from '../../core/sim';

vi.mock('node-simconnect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node-simconnect')>()),
  open: vi.fn(),
}));

afterEach(() => vi.useRealTimers());

describe('SimConnect flying weight', () => {
  it('reads TOTAL WEIGHT in kg from the user aircraft sample and leaves old timestamps unchanged', async () => {
    vi.useFakeTimers();
    const events = new Map<string, (...args: any[]) => void>();
    const handle = {
      addToDataDefinition: vi.fn(),
      requestDataOnSimObject: vi.fn(),
      subscribeToSystemEvent: vi.fn(),
      clearDataDefinition: vi.fn(),
      close: vi.fn(),
      on: vi.fn((event, cb) => events.set(event, cb)),
    };
    vi.mocked(open).mockResolvedValue({ recvOpen: { applicationName: 'fixture' }, handle } as unknown as Awaited<ReturnType<typeof open>>);
    const source = new SimConnectSource();
    const samples: SimSample[] = [];
    source.start(sample => samples.push(sample));
    try {
      await vi.advanceTimersByTimeAsync(0);
      const definition = handle.addToDataDefinition.mock.calls.filter(call => call[0] === 1);
      expect(definition.map(call => [call[1], call[2]])).toEqual([
        ['AIRSPEED INDICATED', 'knots'], ['FLAPS HANDLE INDEX', 'number'],
        ['FLAPS NUM HANDLE POSITIONS', 'number'], ['FLAPS HANDLE PERCENT', 'percent over 100'],
        ['SIM ON GROUND', 'bool'], ['TOTAL WEIGHT', 'kilograms'], ['PLANE ALT ABOVE GROUND', 'feet'],
        ['AMBIENT WIND VELOCITY', 'knots'], ['AIRSPEED TRUE', 'knots'], ['AMBIENT DENSITY', 'slugs per cubic feet'], ['TITLE', null],
      ]);
      const receive = (weight: number, tas = 140, density = 0.8) => {
        const values = [75, 2, 8, 0.25, 0, weight, 637.5, 14.25, tas, density / 515.3788184];
        events.get('simObjectData')!({
          requestID: 1,
          data: { readFloat64: () => values.shift(), readString256: () => 'fixture' },
        });
      };
      receive(537.25);
      expect(samples.at(-1)).toMatchObject({ totalWeightKg: 537.25, aglFt: 637.5, windKt: 14.25, iasKt: 75, tasKt: 140, flapIndex: 2, aircraftTitle: 'fixture' });
      expect(samples.at(-1)!.airDensityKgM3).toBeCloseTo(0.8);
      const timestamp = samples.at(-1)!.t;
      await vi.advanceTimersByTimeAsync(2000);
      expect(samples.at(-1)!.t).toBe(timestamp);
      for (const invalid of [0, -1, NaN, Infinity]) {
        receive(invalid);
        expect(samples.at(-1)!.totalWeightKg).toBeNull();
      }
      receive(400, NaN, 0);
      expect(samples.at(-1)).toMatchObject({tasKt:null,airDensityKgM3:null});
      receive(400, 0, Infinity);
      expect(samples.at(-1)).toMatchObject({tasKt:0,airDensityKgM3:null});
      receive(400);
      expect(samples.at(-1)!.totalWeightKg).toBe(400);
      events.get('quit')!();
      expect(samples.at(-1)).toMatchObject({ connected: false, totalWeightKg: null, tasKt: null, airDensityKgM3: null });
      await vi.advanceTimersByTimeAsync(2000);
      expect(vi.mocked(open).mock.calls.length).toBeGreaterThan(1);
      receive(400, 125, 0.9);
      expect(samples.at(-1)).toMatchObject({connected:true,tasKt:125});
      expect(samples.at(-1)!.airDensityKgM3).toBeCloseTo(.9);

    } finally {
      source.stop();
    }
  });
});

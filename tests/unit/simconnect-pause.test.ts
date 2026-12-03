import { afterEach, describe, expect, it, vi } from 'vitest';
import { open } from 'node-simconnect';
import { SimConnectSource } from '../../adapters/electron/simconnect-source';
import { deriveLink } from '../../core/display-model';
import type { SimSample } from '../../core/sim';

vi.mock('node-simconnect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node-simconnect')>()),
  open: vi.fn(),
}));

afterEach(() => vi.useRealTimers());

async function fixture() {
  vi.useFakeTimers();
  const events = new Map<string, (...args: any[]) => void>();
  const handle = {
    addToDataDefinition: vi.fn(),
    requestDataOnSimObject: vi.fn(),
    subscribeToSystemEvent: vi.fn(),
    clearDataDefinition: vi.fn(),
    close: vi.fn(),
    on: vi.fn((name, cb) => events.set(name, cb)),
  };
  vi.mocked(open).mockResolvedValue({
    recvOpen: { applicationName: 'fixture' }, handle,
  } as unknown as Awaited<ReturnType<typeof open>>);
  const source = new SimConnectSource();
  const samples: SimSample[] = [];
  source.start(s => samples.push(s));
  await vi.advanceTimersByTimeAsync(0);
  const id = (event: string) => handle.subscribeToSystemEvent.mock.calls.find(c => c[1] === event)![0];
  const last = () => samples.at(-1)!;
  return {
    stop: () => source.stop(),
    last,
    link: () => deriveLink(last(), last().t, Date.now()),
    pause: (data: number) => events.get('event')!({ clientEventId: id('Pause_EX1'), data }),
    sim: (data: number) => events.get('event')!({ clientEventId: id('Sim'), data }),
    load: () => events.get('eventFilename')!({ clientEventId: id('FlightLoaded') }),
    close: (event: 'close' | 'quit') => events.get(event)!(),
    frame: (ias: number, title = 'AS33', changed = false) => {
      const values = changed ? [ias, 5, 8, 0.6, 0, 550, 920, 35] : [ias, 2, 8, 0.25, 0, 500, 600, 12];
      events.get('simObjectData')!({
        requestID: 1,
        data: { readFloat64: () => values.shift(), readString256: () => title },
      });
    },
  };
}

describe('SimConnect paused ribbon snapshot', () => {
  it.each([1, 4, 8, 5])('holds the last complete valid sample for Pause_EX1 bits %i, not later paused frames', async (flag) => {
    const f = await fixture();
    try {
      f.frame(75);
      const oldTimestamp = f.last().t;
      await vi.advanceTimersByTimeAsync(50);
      f.frame(NaN);
      f.pause(flag);
      await vi.advanceTimersByTimeAsync(3000);
      expect(f.last()).toMatchObject({ pauseSnapshot: true, iasKt: 75, aglFt: 600, windKt: 12, flapIndex: 2, flapCount: 9, totalWeightKg: 500, inFlight: false, t: oldTimestamp });
      expect(f.link()).toBe('paused');
      f.frame(0, 'AS33', true);
      f.pause(1 | 4);
      expect(f.last()).toMatchObject({ pauseSnapshot: true, iasKt: 75, aglFt: 600, windKt: 12, flapIndex: 2, totalWeightKg: 500, t: oldTimestamp });
      f.pause(0);
      expect(f.last()).toMatchObject({ inFlight: false, iasKt: null });
      expect(f.last().pauseSnapshot).toBeUndefined();
      f.frame(NaN);
      expect(f.last().inFlight).toBe(false);
      f.frame(91);
      expect(f.last()).toMatchObject({ iasKt: 91, inFlight: true });
      expect(f.link()).toBe('live');
    } finally { f.stop(); }
  });

  it('does not hold silent, stale, or absent IAS, or mistake a Sim stop for pause', async () => {
    const f = await fixture();
    try {
      f.pause(4);
      expect(f.last().pauseSnapshot).toBeUndefined();
      f.pause(0);
      f.frame(75);
      f.sim(0);
      expect(f.last().pauseSnapshot).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1600);
      expect(f.link()).toBe('nodata');
      f.pause(4);
      expect(f.last().pauseSnapshot).toBeUndefined();
    } finally { f.stop(); }
  });

  it.each(['close', 'quit'] as const)('clears the held IAS when MSFS reports %s', async (event) => {
    const f = await fixture();
    try {
      f.frame(76);
      f.pause(4);
      f.close(event);
      expect(f.last()).toMatchObject({ connected: false, iasKt: null });
      expect(f.last().pauseSnapshot).toBeUndefined();
      expect(f.link()).toBe('waiting');
    } finally { f.stop(); }
  });

  it('does not carry held speed to a different aircraft or a new flight in the same aircraft', async () => {
    const f = await fixture();
    try {
      f.frame(75);
      f.pause(4);
      f.frame(95, 'JS3');
      expect(f.last().pauseSnapshot).toBeUndefined();
      f.pause(0);
      f.frame(80, 'JS3');
      f.pause(4);
      expect(f.last()).toMatchObject({ pauseSnapshot: true, iasKt: 80 });
      f.load();
      expect(f.last().pauseSnapshot).toBeUndefined();
      expect(f.last().iasKt).toBeNull();
    } finally { f.stop(); }
  });
});

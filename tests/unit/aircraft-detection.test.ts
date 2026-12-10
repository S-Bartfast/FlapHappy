import { describe, expect, it, vi } from 'vitest';
import { open } from 'node-simconnect';
import { SimConnectSource } from '../../adapters/electron/simconnect-source';
import { MemoryProfileStore } from '../../adapters/simulated/memory-store';
import { PanelRuntime } from '../../app-electron/panel-runtime';
import { selectProfileId } from '../../core/select';
import { defaultSettings } from '../../core/settings';
import { PRESETS } from '../../profiles';

vi.mock('node-simconnect', async (original) => ({
  ...(await original<typeof import('node-simconnect')>()), open: vi.fn(),
}));

const as33 = 'AS 33 Me (18m)';
const js3 = 'Jonker JS3 (18m) WSG';
const diamonds = 'Jonker JS3 (18m) DIAMONDS';

async function fixture() {
  vi.useFakeTimers();
  const handlers = new Map<string, (...args:any[])=>void>();
  const handle = {
    addToDataDefinition: vi.fn(), requestDataOnSimObject: vi.fn(),
    subscribeToSystemEvent: vi.fn(), clearDataDefinition: vi.fn(), close: vi.fn(),
    on: vi.fn((name, cb)=>handlers.set(name, cb)),
  };
  vi.mocked(open).mockResolvedValue({recvOpen:{applicationName:'fixture'},handle} as unknown as Awaited<ReturnType<typeof open>>);
  const store = new MemoryProfileStore(PRESETS.map(p=>({...p.profile, source:'user'})));
  const settings = await store.getSettings(); settings.last_profile_id='as33-18-gf'; await store.setSettings(settings);
  const runtime = new PanelRuntime(store, vi.fn(), vi.fn());
  await runtime.initialize();
  const source = new SimConnectSource();
  source.start(s=>runtime.sample(s,s.t));
  await vi.advanceTimersByTimeAsync(0);
  const frame = async (title:string) => {
    const values = [75,2,title.startsWith('Jonker JS3')?5:7,0.25,0,500,600,12,80,0.002];
    handlers.get('simObjectData')!({requestID:1,data:{readFloat64:()=>values.shift(),readString256:()=>title}});
    await vi.advanceTimersByTimeAsync(0);
  };
  return { runtime, frame, loaded:()=>handlers.get('eventFilename')!({clientEventId:3}), stop:async()=>{source.stop();await runtime.flush();vi.useRealTimers();} };
}

describe('WSG aircraft profile auto-selection',()=>{
  it('does not require an explicit match on an already-fetched WSG profile', async()=>{
    const store=new MemoryProfileStore(PRESETS.map(p=>p.profile));
    const metas=await store.list(), st=defaultSettings();st.last_profile_id='as33-18-gf';
    expect(metas.find(m=>m.id==='js3-18-bc')?.match).toEqual([]);
    for(const livery of ['WHITE','WSG','SSC','DIAMONDS','SHARK','MARTINI']) {
      expect(selectProfileId(metas,st,'Jonker JS3 (18m) '+livery)).toBe('js3-18-bc');
    }
    expect(selectProfileId(metas,st,'AS 33 Me (15m)')).toBe('as33-15-gf');
    expect(selectProfileId(metas,st,'AS 33 Me (18m)')).toBe('as33-18-gf');
    expect(selectProfileId(metas,st,'AS-33me B21')).toBe('as33-18-md');
    expect(selectProfileId(metas,st,'DG808S B21')).toBe('dg808s-18-tc');
    expect(selectProfileId(metas,st,'Diana2')).toBe('szd562-15-61t');
    expect(selectProfileId(metas,st,'LET L-13 Blanik Stock')).toBe('l13-tc');
    expect(selectProfileId(metas,st,'JS3-18-MD')).toBe('js3-18-md');
    expect(selectProfileId(metas,st,'JS3-15-BC')).toBe('js3-15-bc');
    expect(selectProfileId(metas,st,'S12-G: Passengers')).toBe('s12g-gf');
    expect(selectProfileId(metas,st,'S12-G: Another livery')).toBe('s12g-gf');
    expect(selectProfileId(metas,st,'Not S12-G: Passengers')).toBe('as33-18-gf');
    expect(selectProfileId(metas.filter(m=>m.id!=='s12g-gf'),st,'S12-G: Passengers')).toBeNull();
    st.active_by_title['S12-G: Passengers']='dg808s-18-tc';
    expect(selectProfileId(metas,st,'S12-G: Passengers')).toBe('dg808s-18-tc'); // explicit override retained
    expect(selectProfileId(metas.filter(m=>m.id!=='js3-18-bc'),st,js3)).toBeNull();
    const custom=[...metas,{id:'my-js3',filename:'my-js3.json',incomplete:false,match:[js3],source:'user' as const}];
    expect(selectProfileId(custom,st,js3)).toBe('my-js3'); // a pilot-specified match remains authoritative
    st.active_by_title[js3]='js3-18-md';
    expect(selectProfileId(metas,st,js3)).toBe('js3-18-md'); // explicit pilot override
  });

  it('launch after flight loaded: first SimConnect sample replaces the old AS33 profile',async()=>{
    const f=await fixture();try{
      expect(f.runtime.getState().profile?.id).toBe('as33-18-gf');
      await f.frame(js3);
      expect(f.runtime.getState()).toMatchObject({ready:true,profile:{id:'js3-18-bc'},sample:{aircraftTitle:js3}});
    }finally{await f.stop();}
  });
  it('already running: initial AS33 then new flight selects the exact JS3 variant',async()=>{
    const f=await fixture();try{
      await f.frame(as33);
      expect(f.runtime.getState().profile?.id).toBe('as33-18-gf');
      f.loaded();await f.frame(diamonds);
      expect(f.runtime.getState()).toMatchObject({ready:true,profile:{id:'js3-18-bc'},sample:{aircraftTitle:diamonds}});
      f.loaded();await f.frame('S12-G: Passengers');
      expect(f.runtime.getState()).toMatchObject({ready:true,profile:{id:'s12g-gf'},sample:{aircraftTitle:'S12-G: Passengers'}});
      f.loaded();await f.frame(as33);
      expect(f.runtime.getState().profile?.id).toBe('as33-18-gf');
    }finally{await f.stop();}
  });
});

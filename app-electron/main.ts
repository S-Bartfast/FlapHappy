import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, screen } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { parseCli } from './cli';
import { launchReporter } from './launch-ready';
import { FileProfileStore } from '../adapters/electron/file-store';
import { SimConnectSource } from '../adapters/electron/simconnect-source';
import { ReplaySource, parseTraceJsonl } from '../adapters/simulated/replay-source';
import type { DataSource, HostInfo, SimSample } from '../core/sim';
import { emptySample } from '../core/sim';
import { COCKPIT_PORT } from '../core/cockpit';
import type { Profile, Settings, WindowBounds } from '../core/types';
import { PanelRuntime } from './panel-runtime';
import { SimulatedSource, type SimControls } from '../adapters/simulated/simulated-source';
import { startPanelServer } from './panel-server';
import { installCockpitPanel, removeCockpitPanel, panelInstallStatus } from './panel-install';
import { applyWsgData, wsgUpdateProblems, type ConvertedWsgProfile } from '../core/wsg';
import { findWsgChanges, type WsgChange, type WsgCatalogResult } from '../adapters/electron/wsg-catalog';
import { normalizePanelDestination } from '../core/panel-install';

/** The only addresses the About section can open. */
const ABOUT_LINKS = {
  project: 'https://github.com/S-Bartfast/FlapHappy',
  issues: 'https://github.com/S-Bartfast/FlapHappy/issues/new',
  wsg: 'https://wesimglide.org',
} as const;

function windowIcon(): string | undefined {
  const packed = path.join(process.resourcesPath, 'icon.ico');
  const dev = path.join(__dirname, '..', 'build', 'icon.ico');
  if (fs.existsSync(packed)) return packed;
  if (fs.existsSync(dev)) return dev;
  return undefined;
}

const cli = parseCli(process.argv.slice(1));
let launchUnits = { ...cli.displayUnits };
const APP_NAME = 'Flap Happy';

// Profile library lives in %APPDATA%/FlapHappy (profiles/*.json + settings.json).
app.setName('FlapHappy');
// Preserve the normal installed and portable profile/settings location.
const portable = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_DIR && !!process.env.PORTABLE_EXECUTABLE_FILE;
const launcher = launchReporter(portable ? cli.launcherToken : null);
let configurationError: string | null = null;
try {
  app.setPath('userData', cli.userData ?? path.join(app.getPath('appData'), 'FlapHappy'));
} catch (e) {
  configurationError = e instanceof Error ? e.message : String(e);
}

let store: FileProfileStore;
let win: BrowserWindow | null = null;
let external: BrowserWindow | null = null;
let userGuide: BrowserWindow | null = null;
let panelAvailable = false;
let source: DataSource | null = null;
let recorder: fs.WriteStream | null = null;
let boundsTimer: ReturnType<typeof setTimeout> | null = null;
let externalBoundsTimer: ReturnType<typeof setTimeout> | null = null;
let quitting = false;
let panelRuntime: PanelRuntime | null = null;
let initialized = false;
let pendingRestore = false;
let openingWindow: Promise<void> | null = null;
let externalRequest: Promise<boolean> = Promise.resolve(false);
/** Profiles converted from the WSG catalogue this session; kept so later steps can compare them. */
let wsgCatalog: WsgCatalogResult | null = null;
/** What the pilot has been offered and not yet accepted or declined. */
let wsgOffer: { missing: ConvertedWsgProfile[]; changed: WsgChange[] } = { missing: [], changed: [] };
const wsgOfferSummary = () => ({ missing: wsgOffer.missing.map(p => p.id), changed: wsgOffer.changed.map(c => ({ id: c.converted.id, differences: c.differences, items: c.items })) });

/**
 * Fetches the WSG catalogue and works out which profiles the folder lacks. Used at startup
 * and by "Check now". Nothing is written: missing profiles are offered to the pilot, who decides.
 */
async function checkWsg(): Promise<{ missing: number; changed: number; error: string | null }> {
  if (cli.noWsgFetch) return { missing: 0, changed: 0, error: 'Downloading is turned off for this session' };
  try {
    const { missing, changed, ...result } = await findWsgChanges({
      ids: async () => (await store.list()).map(m => m.id),
      load: (id) => store.load(id),
    });
    wsgCatalog = result;
    wsgOffer = { missing, changed };
    send('wsg:offer', wsgOfferSummary());
    console.log('WSG catalog revision ' + result.revision + ': converted ' + result.profiles.length + ' profile(s), new: ' +
      (missing.length ? missing.map(p => p.id).join(', ') : 'none') + ', differing: ' +
      (changed.length ? changed.map(c => c.converted.id + ' (' + c.differences.join(', ') + ')').join('; ') : 'none') +
      (result.skipped.length ? ', skipped ' + result.skipped.map(s => s.key + ' (' + s.reason + ')').join(', ') : ''));
    return { missing: missing.length, changed: changed.length, error: null };
  } catch (e) {
    console.warn('WSG catalog not loaded:', e instanceof Error ? e.message : e);
    return { missing: 0, changed: 0, error: 'Could not reach WeSimGlide' };
  }
}

function info(): HostInfo {
  return { source: cli.source, dev: cli.dev, mainWindow: true, panelAvailable, version: app.getVersion(), platform: process.platform };
}

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function desiredSource(settings: Settings): HostInfo['source'] {
  return cli.source === 'simulated' || settings.ui.demo_mode ? 'simulated' : cli.source;
}

function startSource(kind: HostInfo['source']): void {
  if (source?.kind === kind) return;
  stopSource();
  panelRuntime?.resetSample();
  send('sample', emptySample(Date.now()));
  if (kind === 'simulated') {
    source = new SimulatedSource();
  } else if (kind === 'replay') {
    if (!cli.trace) {
      send('source:log', 'Replay needs --trace=<file.jsonl>');
      return;
    }
    const samples = parseTraceJsonl(fs.readFileSync(cli.trace, 'utf8'));
    source = new ReplaySource(samples, { speed: cli.speed, loop: cli.loop });
  } else {
    source = new SimConnectSource({ protocol: cli.protocol, log: (m) => send('source:log', m) });
  }
  if (cli.record && !recorder) recorder = fs.createWriteStream(cli.record, { flags: 'a' });
  const active = source;
  active.start((s: SimSample) => {
    if (source !== active) return;
    if (recorder && s.connected) recorder.write(JSON.stringify(s) + '\n');
    if (panelRuntime) panelRuntime.sample(s, kind === 'replay' ? Date.now() : s.t);
    send('sample', s);
  });
  if (panelRuntime) source.setLvarName?.(panelRuntime.getState().profile?.current_flap.lvar_name ?? null);
}

function stopSource(): void {
  if (source) source.stop();
  source = null;
}

function windowBounds(saved: WindowBounds | null, width: number, height: number, minWidth: number, minHeight: number): Electron.Rectangle {
  const area = saved ? screen.getDisplayMatching(saved).workArea : screen.getPrimaryDisplay().workArea;
  const w = Math.min(area.width, Math.max(minWidth, saved?.width ?? width));
  const h = Math.min(area.height, Math.max(minHeight, saved?.height ?? height));
  return {
    width: w, height: h,
    x: Math.max(area.x, Math.min(area.x + area.width - w, saved?.x ?? Math.round(area.x + (area.width - w) / 2))),
    y: Math.max(area.y, Math.min(area.y + area.height - h, saved?.y ?? Math.round(area.y + (area.height - h) / 2))),
  };
}

function saveBoundsSoon(isExternal = false): void {
  const current = isExternal ? external : win;
  if (!current || current.isDestroyed() || current.isMinimized() || current.isMaximized()) return;
  const bounds = current.getBounds();
  const save = () => isExternal ? store.setWindowBounds(bounds) : store.setMainWindowBounds(bounds);
  if (isExternal) {
    if (externalBoundsTimer) clearTimeout(externalBoundsTimer);
    externalBoundsTimer = setTimeout(save, 400);
  } else {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(save, 400);
  }
}

async function createWindow(startMinimized = false): Promise<void> {
  const settings = await store.getSettings();
  const w = new BrowserWindow({
    title: APP_NAME,
    ...windowBounds(settings.main_window, 760, cli.dev ? 760 : 560, 480, 360),
    minWidth: 480, minHeight: 360, frame: true,
    backgroundColor: '#0b0e13', icon: windowIcon(), autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  w.setMenuBarVisibility(false);
  win = w;
  let presented = false;
  const present = () => {
    if (presented || w.isDestroyed()) return;
    presented = true;
    if (startMinimized) {
      w.showInactive();
      w.minimize();
    } else {
      w.show();
    }
  };
  w.once('ready-to-show', present);
  w.on('resize', () => saveBoundsSoon());
  w.on('move', () => saveBoundsSoon());
  w.on('closed', () => {
    if (win === w) win = null;
    if (!quitting) app.quit();
  });
  w.on('page-title-updated', (e) => e.preventDefault());
  await w.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  present();
}

const EXTERNAL_URL = 'http://127.0.0.1:' + COCKPIT_PORT + '/panel.html';

function applyExternalAppearance(settings: Settings): void {
  if (!external || external.isDestroyed()) return;
  external.setAlwaysOnTop(settings.ui.always_on_top, settings.ui.always_on_top ? 'screen-saver' : 'normal');
  external.setOpacity(settings.ui.opacity);
}

function setExternalPanel(on: boolean): Promise<boolean> {
  const next = externalRequest.then(() => updateExternalPanel(on));
  externalRequest = next.catch(() => false);
  return next;
}

async function updateExternalPanel(on: boolean): Promise<boolean> {
  if (quitting || !panelRuntime) return false;
  if (!on || !panelAvailable) {
    if (external && !external.isDestroyed()) external.close();
    send('host:externalPanel', false);
    return false;
  }
  if (external && !external.isDestroyed()) {
    if (external.isMinimized()) external.restore();
    external.show();
    external.focus();
    return true;
  }
  const settings = await panelRuntime.settings();
  const w = new BrowserWindow({
    title: APP_NAME + ' - External panel',
    ...windowBounds(settings.window, 640, 270, 320, 240),
    minWidth: 320, minHeight: 240, frame: true, autoHideMenuBar: true,
    backgroundColor: '#0b0e13', icon: windowIcon(), show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.setMenuBarVisibility(false);
  external = w;
  applyExternalAppearance(settings);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (event, url) => { if (url !== EXTERNAL_URL) event.preventDefault(); });
  w.on('page-title-updated', (event) => event.preventDefault());
  w.on('resize', () => saveBoundsSoon(true));
  w.on('move', () => saveBoundsSoon(true));
  w.on('closed', () => {
    if (external === w) external = null;
    if (!quitting) {
      send('host:externalPanel', false);
    }
  });
  try {
    await w.loadURL(EXTERNAL_URL);
    if (w.isDestroyed() || external !== w || quitting) return false;
    w.setTitle(APP_NAME + ' - External panel');
    w.show();
    send('host:externalPanel', true);
    return true;
  } catch (e) {
    if (!w.isDestroyed()) w.close();
    console.error('Could not open external panel', e);
    return false;
  }
}

async function showDesktop(startMinimized = false): Promise<void> {
  if (!initialized) {
    // A second launch can arrive before the local feed and initial window are ready.
    pendingRestore = true;
    return;
  }
  if (openingWindow) await openingWindow;
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  if (!openingWindow) {
    openingWindow = createWindow(startMinimized).finally(() => { openingWindow = null; });
  }
  await openingWindow;
}

/** Bundled documentation, isolated from the main renderer and panel HTTP server. */
async function showUserGuide(): Promise<void> {
  if (quitting || !win || win.isDestroyed()) return;
  if (userGuide && !userGuide.isDestroyed()) {
    if (userGuide.isMinimized()) userGuide.restore();
    userGuide.show();
    userGuide.focus();
    return;
  }
  const w = new BrowserWindow({
    title: APP_NAME + ' - User guide',
    width: 1050, height: 850, minWidth: 480, minHeight: 360,
    backgroundColor: '#0e131a', icon: windowIcon(), autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.setMenuBarVisibility(false);
  userGuide = w;
  w.on('closed', () => { if (userGuide === w) userGuide = null; });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (url === ABOUT_LINKS.project) void shell.openExternal(url);
  });
  try {
    await w.loadFile(path.join(__dirname, 'guide', 'FlapHappy-user-guide.html'));
    if (!w.isDestroyed() && !quitting) w.show();
  } catch (e) {
    if (!w.isDestroyed()) w.destroy();
    if (!quitting && win && !win.isDestroyed()) {
      dialog.showErrorBox('Flap Happy user guide', 'Could not open the bundled guide. ' + String(e));
    }
  }
}

function registerIpc(): void {
  ipcMain.handle('store:list', () => store.list());
  ipcMain.handle('store:load', (_e, id: string) => store.load(id));
  ipcMain.handle('store:save', async (_e, p: Profile) => { await store.save(p); await panelRuntime?.refresh(); });
  ipcMain.handle('store:remove', async (_e, id: string) => { await store.remove(id); await panelRuntime?.refresh(); });
  ipcMain.handle('store:getSettings', () => panelRuntime ? panelRuntime.settings() : store.getSettings());
  ipcMain.handle('store:flushSettings', () => panelRuntime?.flush());
  ipcMain.handle('store:setSettings', async (_e, s: Settings, immediate = true) => {
    if (!panelRuntime || quitting) return;
    await panelRuntime.updateSettings(s, immediate !== false);
    const current = await panelRuntime.settings();
    if (quitting) return;
    applyExternalAppearance(current);
    startSource(desiredSource(current));
  });

  ipcMain.handle('host:info', () => info());
  ipcMain.handle('host:openJson', async () => {
    const r = await dialog.showOpenDialog(win ?? undefined!, {
      title: 'Open profile',
      defaultPath: store.profilesDir,
      properties: ['openFile'],
      filters: [{ name: 'Flap Happy profile', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return fs.readFileSync(r.filePaths[0], 'utf8');
  });
  ipcMain.handle('host:saveJson', async (_e, name: string, text: string) => {
    const fileName = path.basename(name);
    const r = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Save profile as',
      defaultPath: path.join(store.profilesDir, fileName),
      filters: [{ name: 'Flap Happy profile', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, text, 'utf8');
    return true;
  });
  ipcMain.handle('host:setAlwaysOnTop', (_e, on: boolean) => {
    if (external) external.setAlwaysOnTop(!!on, on ? 'screen-saver' : 'normal');
  });
  ipcMain.handle('host:setOpacity', (_e, o: number) => {
    if (external) external.setOpacity(Math.max(0.3, Math.min(1, o)));
  });
  ipcMain.handle('host:setCompact', () => { /* retained legacy bridge command; main stays framed */ });
  ipcMain.handle('host:getExternalPanel', () => !!external && !external.isDestroyed());
  ipcMain.handle('host:setExternalPanel', (event, on: boolean) => event.sender === win?.webContents && typeof on === 'boolean' ? setExternalPanel(on) : false);
  ipcMain.handle('wsg:check', (e) => { assertMain(e); return checkWsg(); });
  ipcMain.handle('wsg:pending', (e) => { assertMain(e); return wsgOfferSummary(); });
  ipcMain.handle('wsg:add', async (e, ids?: unknown) => {
    assertMain(e);
    // One named profile, or every offered profile when no list is given.
    const chosen = Array.isArray(ids) ? wsgOffer.missing.filter(p => ids.includes(p.id)) : wsgOffer.missing;
    const added = store.addMissing(chosen);
    wsgOffer = { ...wsgOffer, missing: wsgOffer.missing.filter(p => !chosen.includes(p)) };
    if (added.length) await panelRuntime?.refresh();
    return added;
  });
  ipcMain.handle('wsg:update', async (e, ids?: unknown, accepted?: unknown) => {
    assertMain(e);
    // Replace only the WSG-supplied data in the pilot's own file; the previous version is kept as a dated `.bak` copy that the profile list does not show.
    // `accepted` maps a profile id to the difference keys the pilot ticked; a profile without an entry takes everything.
    const chosen = Array.isArray(ids) ? wsgOffer.changed.filter(c => ids.includes(c.converted.id)) : wsgOffer.changed;
    const picks = accepted && typeof accepted === 'object' ? accepted as Record<string, unknown> : {};
    const updated: string[] = [];
    const rejected: { id: string; problems: string[] }[] = [];
    for (const c of chosen) {
      try {
        const pick = picks[c.converted.id];
        const keys = Array.isArray(pick) ? c.items.map(i => i.key).filter(k => pick.includes(k)) : undefined;
        if (keys && !keys.length) { updated.push(c.converted.id); continue; } // nothing ticked: leave the file alone
        const current = await store.load(c.converted.id);
        const next = applyWsgData(current, c.converted.profile, keys);
        // Some differences without others can leave values that do not fit together; keep the file as it is and say why.
        const problems = wsgUpdateProblems(current, next);
        if (problems.length) { rejected.push({ id: c.converted.id, problems }); continue; }
        store.backupWithDate(c.converted.id);
        await store.save(next);
        updated.push(c.converted.id);
      } catch (error) { console.warn('Could not update', c.converted.id, error instanceof Error ? error.message : error); }
    }
    wsgOffer = { ...wsgOffer, changed: wsgOffer.changed.filter(c => !updated.includes(c.converted.id)) };
    if (updated.length) await panelRuntime?.refresh();
    return { updated, rejected };
  });
  ipcMain.handle('wsg:decline', (e) => { assertMain(e); wsgOffer = { missing: [], changed: [] }; });
  ipcMain.handle('host:openProfilesFolder', () => shell.openPath(store.profilesDir));
  ipcMain.handle('host:openUserGuide', (event) => {
    if (win && event.sender === win.webContents) return showUserGuide();
  });
  ipcMain.handle('host:openLink', (event, target: unknown) => {
    if (!win || event.sender !== win.webContents) return;
    const url = target === 'project' || target === 'issues' || target === 'wsg' ? ABOUT_LINKS[target] : null;
    if (url) void shell.openExternal(url);
  });
  ipcMain.handle('host:copyText', (event, text: unknown) => {
    if (!win || event.sender !== win.webContents || typeof text !== 'string') return false;
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('host:quit', () => app.quit());
  const panelBundle=path.join(__dirname,'panel','flaphappy-ingamepanel');
  const assertMain=(e: Electron.IpcMainInvokeEvent)=>{if(!win||e.sender!==win.webContents)throw Error('Panel management is available only from the main window');};
  ipcMain.handle('host:panelStatus',(e,choice:unknown)=>{assertMain(e);return panelInstallStatus(panelBundle,normalizePanelDestination(choice));});
  ipcMain.handle('host:panelBrowse',async(e)=>{assertMain(e);const result=await dialog.showOpenDialog(win!,{title:'Select add-ons package parent',properties:['openDirectory']});return result.canceled?null:result.filePaths[0]??null;});
  ipcMain.handle('host:panelSetEnabled',(e,raw:unknown,enabled:unknown)=>{
    assertMain(e);const choice=normalizePanelDestination(raw),status=panelInstallStatus(panelBundle,choice);
    if(enabled===false)return removeCockpitPanel(panelBundle,choice);
    if(enabled===true&&status.action==='Install')return installCockpitPanel(panelBundle,choice);
    return {ok:false,message:status.message,status};
  });
  ipcMain.handle('host:panelUpdate',(e,raw:unknown)=>{
    assertMain(e);const choice=normalizePanelDestination(raw),status=panelInstallStatus(panelBundle,choice);
    return status.action==='Update'?installCockpitPanel(panelBundle,choice):{ok:false,message:status.message,status};
  });
  ipcMain.handle('panel:setGroupHiddenFlapLabels', (e, on: unknown) => {
    assertMain(e);
    if (!quitting && typeof on === 'boolean') panelRuntime?.setGroupHiddenFlapLabels(on);
  });
  ipcMain.handle('panel:getSession', () => panelRuntime?.getSession());
  ipcMain.handle('panel:selectProfile', (_e, id: string, manual: boolean) => quitting || !panelRuntime ? null : panelRuntime.selectProfile(id, manual));
  ipcMain.handle('panel:setBallast', (_e, profileId: string, f: number) => quitting ? false : panelRuntime?.setBallast(f, profileId));

  ipcMain.handle('source:start', () => {
    const sample = panelRuntime?.getState().sample;
    if (sample) send('sample', sample);
  });
  ipcMain.handle('source:stop', () => { /* the session, not a window, owns telemetry */ });
  ipcMain.handle('source:setLvar', () => { /* selected profile is owned by the session */ });
  ipcMain.handle('source:simulateControls', (event, controls: SimControls) => {
    if (event.sender === win?.webContents && source instanceof SimulatedSource && controls && typeof controls === 'object') {
      source.controls = controls;
    }
  });

}

async function smokeAndCapture(): Promise<void> {
  if (!win) return;
  const w = win;
  await new Promise((r) => setTimeout(r, cli.smoke ? 2500 : 3500));
  if (cli.screenshot) {
    const img = await w.webContents.capturePage();
    fs.writeFileSync(cli.screenshot, img.toPNG());
  }
  if (cli.smoke) {
    const result = (await w.webContents.executeJavaScript(
      `({ title: document.title, controls: document.querySelectorAll('.fh-main-controls').length, profile: window.__flapHappy ? window.__flapHappy.profileId() : null })`,
    )) as { title: string; controls: number; profile: string | null };
    const metas = await store.list();
    console.log('SMOKE_RESULT ' + JSON.stringify({ ...result, library: metas.map((m) => m.id), userData: app.getPath('userData') }));
    app.exit(result.controls === 1 && result.title === APP_NAME ? 0 : 1);
    return;
  }
  app.quit();
}

const haveLock = configurationError === null && app.requestSingleInstanceLock();
if (configurationError !== null) {
  const message = 'Flap Happy cannot open its data folder: ' + configurationError;
  if (!launcher.report('error', message)) dialog.showErrorBox('Flap Happy cannot start', message);
  app.exit(1);
} else if (!haveLock || cli.quit) {
  launcher.report('error', cli.quit ? 'Startup was cancelled.' : 'Flap Happy is already running. Close the existing app first.');
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const requested = parseCli(argv);
    if (requested.quit) { app.quit(); return; }
    if (quitting) return;
    launchUnits = { ...launchUnits, ...requested.displayUnits };
    panelRuntime?.setLaunchUnits(requested.displayUnits);
    void showDesktop().catch(e => console.error('Could not open Flap Happy', e));
  });
  app.whenReady().then(async () => {
    store = new FileProfileStore(app.getPath('userData'));
    const initialSettings = await store.getSettings();
    // Start Live is explicit, even if the user last saved Demo mode. The
    // direct EXE and normal installed-app startup keep their previous behavior.
    if (launcher.enabled && cli.source === 'simconnect' && initialSettings.ui.demo_mode) {
      initialSettings.ui.demo_mode = false;
      await store.setSettings(initialSettings);
    }
    registerIpc();
    panelRuntime = new PanelRuntime(store, (name) => source?.setLvarName?.(name), (session) => send('panel:session', session), launchUnits);
    await panelRuntime.initialize();
    try {
      await startPanelServer({
        root: path.join(__dirname, 'renderer'),
        version: app.getVersion(),
        getState: () => panelRuntime?.getState() ?? null,
        onBallast: async (profileId, f) => {
          if (quitting) return false;
          return panelRuntime ? panelRuntime.setBallast(f, profileId) : false;
        },
      });
      panelAvailable = true;
    } catch (e) {
      console.error('Cockpit panel server did not start', e);
      if (launcher.enabled) {
        const message = 'The local panel feed is unavailable. Close any other running Flap Happy instance and check whether port '+COCKPIT_PORT+' is in use.';
        if (!launcher.report('error', message)) dialog.showErrorBox('Flap Happy could not start', message);
        app.quit(); return;
      }
    }
    const settings = await panelRuntime.settings();
    startSource(desiredSource(settings));
    initialized = true;
    await showDesktop(cli.startMinimized && !pendingRestore && !cli.smoke && !cli.screenshot);
    if (settings.ui.external_panel_on_launch) await setExternalPanel(true);
    if (launcher.enabled) {
      // This process successfully bound the local feed. Wait until its own
      // main window and renderer (visible or minimized), rather than an old process, are ready.
      const deadline = Date.now() + 20000;
      let ready = false;
      while (Date.now() < deadline && !quitting) {
        if (win && !win.isDestroyed() && (win.isVisible() || win.isMinimized()) && panelAvailable) {
          ready = await win.webContents.executeJavaScript("!!window.__flapHappy && !!document.querySelector('.fh-main-controls')");
          if (ready) break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!ready) throw new Error('The window did not finish starting. Close any open Flap Happy window before retrying.');
      if (!launcher.report('ready', 'Flap Happy started successfully.')) throw new Error('Could not acknowledge the launcher. Check permissions on the Windows temporary folder.');
    }
    if (cli.smoke || cli.screenshot) void smokeAndCapture();
    // Once the window is up, so a slow or offline WSG never delays startup.
    if (!cli.noWsgFetch && !cli.smoke && !cli.screenshot && settings.ui.wsg_download_on_startup) {
      void checkWsg();
    }
  }).catch(e => {
    console.error('Flap Happy startup failed', e);
    if (launcher.enabled) {
      const message = e instanceof Error ? e.message : String(e);
      if (!launcher.report('error', message)) dialog.showErrorBox('Flap Happy could not start', message);
      app.quit();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (launcher.enabled && !launcher.reported) launcher.report('error', 'Flap Happy closed before startup was confirmed.');
    if (panelRuntime && !quitting) {
      // Drain queued preference writes before the session exits.
      event.preventDefault();
      quitting = true;
      stopSource();
      void panelRuntime.flush().catch(e => console.error('Could not flush settings on exit', e)).finally(() => app.quit());
      return;
    }
    quitting = true;
    stopSource();
    if (recorder) recorder.end();
  });
}

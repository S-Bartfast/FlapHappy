import { contextBridge, ipcRenderer } from 'electron';

const INVOKE = new Set([
  'store:list', 'store:load', 'store:save', 'store:remove', 'store:getSettings', 'store:setSettings', 'store:flushSettings',
  'host:info', 'host:openJson', 'host:saveJson', 'host:setAlwaysOnTop', 'host:setOpacity', 'host:setCompact',
  'host:openProfilesFolder', 'host:openLink', 'host:copyText', 'host:quit', 'host:panelStatus', 'host:panelBrowse', 'host:panelSetEnabled', 'host:panelUpdate', 'host:setExternalPanel', 'host:getExternalPanel', 'source:start', 'source:stop', 'source:setLvar', 'source:simulateControls',
  'panel:getSession', 'panel:selectProfile', 'panel:setBallast', 'catalog:getPublishedWsg', 'panel:chooseProfileSelection', 'panel:editWsgProfile', 'panel:saveWsgCustomization', 'panel:resetWsgCustomization',
]);
const EVENTS = new Set(['sample', 'source:log', 'panel:session', 'host:externalPanel', 'catalog:publishedWsg']);

contextBridge.exposeInMainWorld('flapHappyBridge', {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('Blocked channel: ' + channel));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel: string, cb: (payload: unknown) => void): void {
    if (!EVENTS.has(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => cb(payload));
  },
});

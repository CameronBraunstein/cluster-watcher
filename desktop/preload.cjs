'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Subframes contain job/cluster HTML and never receive privileged APIs.
if (process.isMainFrame) contextBridge.exposeInMainWorld('clusterWatcherDesktop', {
  getState: () => ipcRenderer.invoke('desktop:state'),
  refresh: () => ipcRenderer.invoke('desktop:refresh'),
  command: (name, args = []) => ipcRenderer.invoke('desktop:command', name, args),
  copyText: (text) => ipcRenderer.invoke('desktop:copy', text),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('desktop:state', listener);
    return () => ipcRenderer.removeListener('desktop:state', listener);
  },
});

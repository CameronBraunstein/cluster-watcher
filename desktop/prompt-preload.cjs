'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('promptHost', {
  read: () => ipcRenderer.invoke('desktop:prompt-context'),
  answer: (value) => ipcRenderer.send('desktop:prompt-answer', value),
});

'use strict';

const path = require('node:path');
const { ORIGIN } = require('./protocol.cjs');

/** Host-neutral cancellation contract used by the shared login controller. */
class CancellationTokenSource {
  constructor() {
    this.listeners = new Set();
    this.token = { isCancellationRequested: false, onCancellationRequested: (callback) => {
      this.listeners.add(callback);
      return { dispose: () => this.listeners.delete(callback) };
    } };
  }
  cancel() {
    this.token.isCancellationRequested = true;
    for (const listener of this.listeners) listener();
  }
  dispose() { this.listeners.clear(); }
}

/** Adapt native dialogs and cancellable secret input to the shared controller. */
function createUI(electron, parent, settings, notify, executeCommand) {
  const { BrowserWindow, dialog, ipcMain } = electron;
  const prompts = new Map();
  ipcMain.handle('desktop:prompt-context', (event) => {
    const prompt = prompts.get(event.sender.id);
    if (!prompt || event.senderFrame !== prompt.window.webContents.mainFrame
        || event.senderFrame.url !== `${ORIGIN}/prompt.html`) throw new Error('Untrusted prompt');
    return prompt.options;
  });
  ipcMain.on('desktop:prompt-answer', (event, value) => {
    const prompt = prompts.get(event.sender.id);
    if (prompt && event.senderFrame === prompt.window.webContents.mainFrame
        && event.senderFrame.url === `${ORIGIN}/prompt.html`
        && (value === undefined || (typeof value === 'string' && value.length < 65536))) prompt.finish(value);
  });

  async function message(message, ...rest) {
    const options = typeof rest[0] === 'object' ? rest.shift() : {};
    if (!rest.length) { notify(message); return undefined; }
    const result = await dialog.showMessageBox(parent(), {
      type: 'question', message, detail: options.detail || '',
      buttons: ['Cancel', ...rest], cancelId: 0, defaultId: 0, noLink: true,
    });
    return result.response ? rest[result.response - 1] : undefined;
  }

  function showInputBox(options, token) {
    if (token?.isCancellationRequested) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const window = new BrowserWindow({ parent: parent(), modal: true, width: 460, height: 245,
        resizable: false, minimizable: false, maximizable: false, show: false,
        backgroundColor: '#252526', title: options.title || 'Cluster Watcher',
        webPreferences: { preload: path.join(__dirname, 'prompt-preload.cjs'),
          nodeIntegration: false, contextIsolation: true, sandbox: true } });
      window.setMenu(null);
      const contentsId = window.webContents.id;
      let done = false;
      let cancellation;
      const finish = (value) => {
        if (done) return;
        done = true;
        prompts.delete(contentsId);
        cancellation?.dispose();
        resolve(value);
        if (!window.isDestroyed()) window.close();
      };
      prompts.set(contentsId, { window, finish, options: {
        title: options.title || 'Cluster Watcher', prompt: options.prompt || '',
        password: Boolean(options.password), placeholder: options.placeHolder || '', value: options.value || '',
      } });
      cancellation = token?.onCancellationRequested(() => finish(undefined));
      window.on('closed', () => finish(undefined));
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      window.once('ready-to-show', () => { if (!done) window.show(); });
      void window.loadURL(`${ORIGIN}/prompt.html`).catch(() => finish(undefined));
    });
  }

  return {
    CancellationTokenSource,
    workspace: { getConfiguration: () => ({ get: (key, fallback) => settings()[key] ?? fallback }) },
    commands: { executeCommand },
    window: { showInformationMessage: message, showWarningMessage: message,
      showErrorMessage: message, showInputBox },
    dispose: () => {
      for (const prompt of [...prompts.values()]) prompt.finish(undefined);
      ipcMain.removeHandler('desktop:prompt-context');
      ipcMain.removeAllListeners('desktop:prompt-answer');
    },
  };
}

module.exports = { createUI, CancellationTokenSource };

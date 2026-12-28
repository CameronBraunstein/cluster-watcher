'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const electron = require('electron');
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell, clipboard } = electron;
const { BackendClient } = require('../vscode/client');
const { createServiceController } = require('../vscode/service-controller');
const { TunnelManager } = require('../vscode/tunnels');
const { resolveConfigPath, persistentServiceCommand } = require('../vscode/service');
const { DesktopBackend } = require('./backend.cjs');
const { Settings, localEndpoint } = require('./settings.cjs');
const { ORIGIN, trustedSender, proxyApi } = require('./protocol.cjs');
const { desktopUpdater } = require('./update.cjs');
const { createUI } = require('./ui.cjs');

/** Register before Electron is ready so the bundled UI has a stable secure origin. */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'cluster-watcher', privileges: {
    standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
  } }]);
}

/** Create a desktop host around the shared UI and shared service controller. */
async function createDesktop({ settingsFile, initialize = true, show = true } = {}) {
  const store = new Settings(settingsFile || path.join(app.getPath('userData'), 'settings.json'));
  let window;
  let controller;
  let state = { service: { state: 'offline', url: store.values.backendUrl }, sessions: {} };
  let notice = '';
  const settings = () => ({ ...store.values, executable: store.values.executable || 'cluster-watcher',
    refreshSeconds: 15, sshTimeoutSeconds: 15 });
  const endpoint = () => controller?.tunnelManager?.active?.url || localEndpoint(store.values.backendUrl);
  const endpointKey = () => {
    const active = controller?.tunnelManager?.active;
    const profile = controller?.tunnels.find((item) => item.name === active?.name);
    return profile ? `tunnel:${profile.username}@${profile.host}:${profile.port}/${profile.remote_port}` : store.values.backendUrl;
  };
  const snapshot = () => ({ ...state, notice, endpointKey: endpointKey() });
  const publish = () => { if (window && !window.isDestroyed()) window.webContents.send('desktop:state', snapshot()); };
  const notify = (message) => { notice = String(message); publish(); };
  const reportError = (error) => { controller?.publish({ error: error.message }); notify(error.message); };
  const chooseFile = async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Choose the local Cluster Watcher backend executable', properties: ['openFile'] });
    return result.canceled ? undefined : result.filePaths[0];
  };
  const manager = new DesktopBackend(store, chooseFile, () => controller?.stopForBackendChange());
  const client = new BackendClient(endpoint);
  const ui = createUI(electron, () => window, settings, notify, (name, ...args) => command(name, args));
  const Controller = createServiceController(ui, settings, reportError);
  const tunnels = new TunnelManager(fetch, (error) => controller.tunnelLost(error));
  let refreshing;
  const refresh = () => {
    if (!refreshing) refreshing = controller.refreshStatus().finally(() => { refreshing = undefined; });
    return refreshing;
  };
  controller = new Controller(client, refresh, manager, {
    updateServer: (service, sessions, sessionsError) => { state = { service, sessions, sessionsError }; publish(); },
  }, () => {}, () => {}, tunnels, publish);

  /** Expose only named UI actions, never arbitrary command or filesystem execution. */
  async function command(name, args = []) {
    if (!Array.isArray(args) || args.length > 3 || args.some((arg) =>
      !['string', 'boolean'].includes(typeof arg) || (typeof arg === 'string' && arg.length > 2048))) throw new Error('Invalid desktop command arguments');
    notice = '';
    switch (name) {
      case 'clusterWatcher.startService': await controller.start(); break;
      case 'clusterWatcher.stopService': await controller.stop(); break;
      case 'clusterWatcher.login': await controller.login(args[0], args[1]); break;
      case 'clusterWatcher.toggleTunnel': await controller.toggleTunnel(args[0]); break;
      case 'clusterWatcher.refresh': await refresh(); break;
      case 'clusterWatcher.copyServiceCommand': clipboard.writeText(persistentServiceCommand(settings())); break;
      case 'clusterWatcher.openDashboard': await shell.openExternal(localEndpoint(endpoint())); break;
      case 'clusterWatcher.editConfig': {
        const executable = await manager.ensureAvailable();
        const config = await resolveConfigPath({ ...settings(), executable });
        const error = await shell.openPath(config);
        if (error) throw new Error(error);
        break;
      }
      case 'clusterWatcher.openSettings': await chooseConfiguration(); break;
      case 'clusterWatcher.runSetup': await createConfiguration(); break;
      default: throw new Error('Unsupported desktop command');
    }
    publish();
  }

  async function chooseConfiguration() {
    const result = await dialog.showOpenDialog(window, { title: 'Choose clusters.toml', properties: ['openFile'], filters: [{ name: 'TOML', extensions: ['toml'] }] });
    if (result.canceled) return;
    store.set('configPath', result.filePaths[0]);
    await controller.loadTunnels();
    notify('Configuration selected. Restart the local server to apply changes to its clusters.');
  }

  async function createConfiguration() {
    const result = await dialog.showSaveDialog(window, { title: 'Create a cluster configuration', defaultPath: 'clusters.toml', filters: [{ name: 'TOML', extensions: ['toml'] }] });
    if (result.canceled) return;
    if (!fs.existsSync(result.filePath)) fs.writeFileSync(result.filePath, fs.readFileSync(path.join(__dirname, 'clusters.example.toml')), { mode: 0o600, flag: 'wx' });
    store.set('configPath', result.filePath);
    const error = await shell.openPath(result.filePath);
    if (error) throw new Error(error);
    notify('Edit the example hosts and usernames, save it, then use Application → Reload configuration.');
  }

  const assets = {
    '/': ['browser.html', 'text/html'], '/assets/sidebar.js': ['browser-ui.js', 'text/javascript'],
    '/storage-analysis': ['storage-analysis.html', 'text/html'],
    '/storage-analysis.js': ['storage-analysis.js', 'text/javascript'],
    '/prompt.html': ['prompt.html', 'text/html'], '/prompt.js': ['prompt.js', 'text/javascript'],
  };
  protocol.handle('cluster-watcher', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) return proxyApi(request, endpoint());
    const asset = assets[url.pathname];
    if (!asset || request.method !== 'GET') return new Response('Not found', { status: 404 });
    const nonce = randomBytes(16).toString('hex');
    let content = fs.readFileSync(path.join(__dirname, asset[0]));
    if (url.pathname === '/') content = content.toString('utf8').replace('</head>',
      `<meta name="cluster-watcher-frame-nonce" content="${nonce}"></head>`);
    return new Response(content, { headers: {
      'Content-Type': `${asset[1]}; charset=utf-8`, 'Cache-Control': 'no-store',
      // srcdoc scripts share this per-page nonce; arbitrary inline scripts cannot run.
      'Content-Security-Policy': `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-src 'self' about:; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'`,
    } });
  });
  window = new BrowserWindow({ width: 1180, height: 820, minWidth: 360, minHeight: 420,
    show, backgroundColor: '#1e1e1e', title: 'Cluster Watcher', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== `${ORIGIN}/`) event.preventDefault(); });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const handle = (channel, action) => ipcMain.handle(channel, async (event, ...args) => {
    if (!trustedSender(event, window.webContents)) throw new Error('Untrusted desktop request');
    try { return await action(...args); } catch (error) { reportError(error); throw error; }
  });
  handle('desktop:state', snapshot);
  handle('desktop:refresh', async () => { await refresh(); return snapshot(); });
  handle('desktop:command', command);
  handle('desktop:copy', (text) => {
    if (typeof text !== 'string' || text.length > 65536) throw new Error('Invalid clipboard text');
    clipboard.writeText(text);
  });
  const action = (callback) => () => { void Promise.resolve().then(callback).catch(reportError); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Application', submenu: [
      { label: 'Check for Desktop Updates…', click: action(desktopUpdater(electron, window)) },
      { label: 'Choose backend executable…', click: action(async () => { const selected = await chooseFile(); if (selected) { await manager.select(selected); await controller.loadTunnels(); } }) },
      { label: 'Choose clusters.toml…', click: action(chooseConfiguration) },
      { label: 'Create configuration from example…', click: action(createConfiguration) },
      { label: 'Reload configuration', click: action(() => controller.loadTunnels()) },
      { label: 'Local server address…', click: action(async () => {
        if (tunnels.active) throw new Error('Disconnect the tunnel before changing the local server address.');
        const value = await ui.window.showInputBox({ title: 'Local server address', prompt: 'HTTP loopback URL', value: store.values.backendUrl });
        if (value) { store.set('backendUrl', localEndpoint(value)); publish(); await refresh(); }
      }) },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'toggleDevTools' }] },
    { label: 'Help', submenu: [{ label: 'Documentation', click: () => { void shell.openExternal('https://github.com/CameronBraunstein/cluster-watcher#readme'); } }] },
  ]));
  await window.loadURL(`${ORIGIN}/`);
  const timer = setInterval(() => { void refresh().catch(reportError); }, 15000);
  const dispose = () => {
    clearInterval(timer);
    controller.dispose();
    ui.dispose();
    for (const channel of ['desktop:state', 'desktop:refresh', 'desktop:command', 'desktop:copy']) ipcMain.removeHandler(channel);
    protocol.unhandle('cluster-watcher');
  };
  window.once('closed', dispose);
  if (initialize) {
    void refresh().catch(reportError);
    void controller.loadTunnels().catch(reportError);
  }
  return { window, controller, snapshot, store, command, ui };
}

if (require.main === module) {
  registerScheme();
  app.setName('Cluster Watcher');
  app.setDesktopName('org.clusterwatcher.Desktop.desktop');
  app.setPath('userData', path.join(app.getPath('appData'), 'cluster-watcher-desktop'));
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    let desktop;
    app.on('second-instance', () => { desktop?.window.show(); desktop?.window.focus(); });
    void app.whenReady().then(async () => { desktop = await createDesktop(); }).catch((error) => { dialog.showErrorBox('Cluster Watcher', error.message); app.quit(); });
    app.on('window-all-closed', () => app.quit());
  }
}

module.exports = { createDesktop, registerScheme };

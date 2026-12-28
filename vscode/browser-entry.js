'use strict';

const { MessageDialog } = require('./message-dialog');

/** Browser host for the same job and cluster documents used by the VS Code sidebar. */

const {
  jobKey, renderJobs, renderJobsApiDisabled, renderLoading, renderStatus, renderWelcome,
} = require('./renderers');
const { retainJobsOnFailure } = require('./job-retention');
const { installFastTooltips } = require('./tooltips');
const { requestJobHold } = require('./job-actions');

const ARCHIVE_KEY = 'cluster-watcher.archived-jobs.v1';
const VIEW_STATE_KEY = 'cluster-watcher.shared-ui-state.v1';
const FRAME_SOURCE = 'cluster-watcher-browser-frame';
const DESKTOP_COMMANDS = new Set(['clusterWatcher.startService', 'clusterWatcher.stopService',
  'clusterWatcher.login', 'clusterWatcher.toggleTunnel', 'clusterWatcher.openSettings',
  'clusterWatcher.runSetup', 'clusterWatcher.openDashboard', 'clusterWatcher.copyServiceCommand']);

/** Keep embedded JSON from ending an inline script or creating HTML markup. */
function scriptJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => ({
    '<': '\\u003c', '>': '\\u003e', '&': '\\u0026',
    '\u2028': '\\u2028', '\u2029': '\\u2029',
  })[character]);
}

/** Supply VS Code color tokens with browser defaults, preserving its card CSS. */
const BROWSER_THEME = `
:root{color-scheme:dark;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;
--vscode-sideBar-background:#252526;--vscode-panel-border:#454545;
--vscode-font-family:system-ui,sans-serif;--vscode-font-size:13px;
--vscode-editor-font-family:ui-monospace,SFMono-Regular,monospace;
--vscode-badge-background:#4d4d4d;--vscode-badge-foreground:#fff;
--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;
--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#fff;
--vscode-editorHoverWidget-background:#252526;--vscode-editorHoverWidget-foreground:#cccccc;
--vscode-editorWidget-background:#252526;--vscode-widget-border:#454545;
--vscode-editorError-foreground:#f14c4c;--vscode-editorWarning-foreground:#cca700;
--vscode-errorForeground:#f14c4c;--vscode-focusBorder:#007fd4;
--vscode-inputValidation-errorBackground:#5a1d1d;
--vscode-textCodeBlock-background:#303030;--vscode-textLink-foreground:#4daafc}
html,body{overflow:hidden}body{background:var(--vscode-sideBar-background)}
`;

/** Embed a small host bridge before the sidebar document's own script. */
function frameDocument(html, view, state = {}, parentNonce) {
  let nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
  if (!nonce || !['jobs', 'status'].includes(view)) throw new Error('Sidebar document is missing its script nonce');
  if (parentNonce) {
    if (!/^[a-f0-9]{32}$/.test(parentNonce)) throw new Error('Invalid parent script nonce');
    html = html.replaceAll(nonce, parentNonce);
    nonce = parentNonce;
  }
  const bridge = `(() => {
    const view = ${scriptJson(view)};
    let state = ${scriptJson(state)};
    const send = (message) => parent.postMessage({ source: ${scriptJson(FRAME_SOURCE)}, view, message }, '*');
    window.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (next) => { state = next; send({ type: 'state', state: next }); },
      postMessage: (message) => send(message),
    });
    window.addEventListener('DOMContentLoaded', () => {
      let previousHeight = 0;
      let pending = false;
      const content = document.getElementById('browser-content');
      const reportHeight = () => {
        // Body height can be at least the iframe viewport height. The inner
        // wrapper follows actual content even when groups collapse.
        const body = document.body;
        const style = getComputedStyle(body);
        const height = Math.ceil(content.getBoundingClientRect().height
          + parseFloat(style.paddingTop || '0') + parseFloat(style.paddingBottom || '0')
          + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0'));
        if (height !== previousHeight) { previousHeight = height; send({ type: 'height', height }); }
      };
      const scheduleHeight = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; reportHeight(); });
      };
      new ResizeObserver(scheduleHeight).observe(content);
      document.addEventListener('toggle', scheduleHeight, true);
      scheduleHeight();
    });
  })();`;
  return html.replace('</head>', `<style>${BROWSER_THEME}</style><script nonce="${nonce}">${bridge}</script></head>`)
    .replace('<body>', '<body><div id="browser-content">')
    .replace(/<\/body>(?=<\/html>$)/, '</div></body>');
}

/** Read the browser archive, including records from the former dashboard. */
function readArchive(storage) {
  try {
    const value = JSON.parse(storage.getItem(ARCHIVE_KEY) || '{}');
    const rows = (items) => new Map((Array.isArray(items) ? items : [])
      .filter((job) => job && typeof job === 'object').map((job) => [jobKey(job), job]));
    return { archived: rows(value.jobs), restored: rows(value.restored_jobs) };
  } catch (_error) {
    return { archived: new Map(), restored: new Map() };
  }
}

/** Use the backend ETag so unchanged polls do not rebuild large documents. */
async function pollJson(path, etag, fetcher = globalThis.fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const headers = { Accept: 'application/json' };
    if (etag) headers['If-None-Match'] = etag;
    const response = await fetcher(path, { headers, signal: controller.signal });
    if (response.status === 304) return { notModified: true, etag };
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      const error = new Error(detail.error || `Request failed (${response.status}): ${path}`);
      error.status = response.status;
      throw error;
    }
    return { payload: await response.json(), etag: response.headers.get('ETag') };
  } finally { clearTimeout(timeout); }
}

/** Start independent polling of the existing jobs and status JSON APIs. */
async function startBrowser() {
  installFastTooltips(document);
  const frames = {
    jobs: document.getElementById('jobs-frame'),
    status: document.getElementById('status-frame'),
  };
  if (!frames.jobs || !frames.status) return;
  const desktop = window.clusterWatcherDesktop;
  let hostState = desktop ? await desktop.getState() : null;
  const endpointKey = hostState?.endpointKey || '';
  // A desktop window has one stable origin across tunnels. Namespace archives
  // and disclosure state so identical job IDs on different services cannot mix.
  const storage = desktop ? {
    getItem: (key) => localStorage.getItem(`desktop:${endpointKey}:${key}`),
    setItem: (key, value) => localStorage.setItem(`desktop:${endpointKey}:${key}`, value),
  } : localStorage;
  const panes = {
    jobs: document.getElementById('jobs-pane'),
    status: document.getElementById('status-pane'),
  };
  const notice = document.getElementById('service-notice');
  const dialog = document.getElementById('browser-dialog');
  const dialogTitle = document.getElementById('browser-dialog-title');
  const dialogBody = document.getElementById('browser-dialog-body');
  const messages = new MessageDialog(dialog, dialogTitle, dialogBody);
  const configDialog = document.getElementById('config-dialog');
  const configText = document.getElementById('config-text');
  const configFeedback = document.getElementById('config-feedback');
  let configEtag = null;
  const archive = readArchive(storage);
  let saved = {};
  try { saved = JSON.parse(storage.getItem(VIEW_STATE_KEY) || '{}') || {}; } catch (_error) { saved = {}; }
  const frameStates = saved.frames && typeof saved.frames === 'object' ? saved.frames : {};
  const disclosures = saved.disclosures && typeof saved.disclosures === 'object'
    ? saved.disclosures : { jobs: {}, status: {} };
  for (const view of ['jobs', 'status']) {
    if (typeof saved.panes?.[view] === 'boolean') panes[view].open = saved.panes[view];
    panes[view].addEventListener('toggle', persistState);
  }
  let jobsOpenWhenConnected = panes.jobs.open;
  let jobsPayload = null;
  let statusPayload = null;
  let service = hostState?.service || { state: 'attached', url: location.href };
  let sessions = hostState?.sessions || {};
  let jobsDisabled = false;
  let jobsEtag = null;
  let statusEtag = null;
  let jobsError = null;
  const busy = { jobs: false, status: false };

  function persistState() {
    storage.setItem(VIEW_STATE_KEY, JSON.stringify({
      frames: frameStates,
      disclosures,
      panes: { jobs: desktop && !online() ? jobsOpenWhenConnected : panes.jobs.open, status: panes.status.open },
    }));
  }

  function persistArchive() {
    storage.setItem(ARCHIVE_KEY, JSON.stringify({
      version: 1, jobs: [...archive.archived.values()], restored_jobs: [...archive.restored.values()],
    }));
  }

  function showMessage(title, message) {
    messages.show(title, message);
  }

  function setFrame(view, html) {
    frames[view].srcdoc = frameDocument(html, view, frameStates[view] || {},
      document.querySelector('meta[name="cluster-watcher-frame-nonce"]')?.content);
  }

  function renderJobsView() {
    if (desktop && !online()) {
      setFrame('jobs', renderWelcome('My Jobs', ''));
      return;
    }
    if (jobsDisabled) {
      setFrame('jobs', renderJobsApiDisabled('My Jobs', 'cluster-watcher serve --jobs-api'));
      return;
    }
    if (!jobsPayload) {
      setFrame('jobs', renderLoading('My Jobs'));
      return;
    }
    const combined = new Map(archive.restored);
    for (const job of jobsPayload.jobs || []) combined.set(jobKey(job), job);
    let updatedArchive = false;
    for (const [key, job] of archive.archived) {
      if (combined.has(key)) {
        archive.archived.set(key, { ...job, ...combined.get(key) });
        updatedArchive = true;
      }
    }
    if (updatedArchive) persistArchive();
    const visible = [...combined].filter(([key]) => !archive.archived.has(key)).map(([, job]) => job);
    setFrame('jobs', renderJobs({ ...jobsPayload, jobs: visible,
      archived_jobs: [...archive.archived.values()] }, disclosures.jobs || {}, new Set(),
    { updatedAt: jobsPayload.generated_at }));
  }

  function renderStatusView() {
    const server = { service, sessions, sessionsError: hostState?.sessionsError };
    if (desktop && !online()) {
      setFrame('status', renderWelcome('Cluster Status', '', {}, server));
      return;
    }
    if (!statusPayload) {
      setFrame('status', renderLoading('Cluster Status', {}, false, server));
      return;
    }
    setFrame('status', renderStatus(statusPayload, disclosures.status || {}, { updatedAt: statusPayload.generated_at },
      server));
  }

  function online() { return ['attached', 'running'].includes(service.state); }

  /** Apply native lifecycle updates without waiting for cluster data to arrive. */
  function updateDesktop(next) {
    if (next.endpointKey !== endpointKey) { location.reload(); return; }
    const wasOnline = online();
    const changed = JSON.stringify(hostState) !== JSON.stringify(next);
    hostState = next;
    service = next.service;
    sessions = next.sessions || {};
    notice.textContent = next.notice || '';
    if (changed) renderStatusView();
    if (wasOnline !== online()) {
      jobsDisabled = false;
      jobsEtag = null;
      statusEtag = null;
      renderJobsView();
      if (online()) {
        panes.jobs.open = jobsOpenWhenConnected;
        void refreshJobs(); void refreshStatus();
      } else {
        jobsOpenWhenConnected = panes.jobs.open;
        panes.jobs.open = false;
      }
    }
  }

  async function getJson(path) { return (await pollJson(path)).payload; }

  async function postJson(path, body = {}) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}): ${path}`);
    return payload;
  }

  /** Load the exact file selected at service startup into a local editor. */
  async function loadConfig() {
    configFeedback.textContent = 'Loading configuration…';
    const response = await fetch('/api/v1/config', { headers: { Accept: 'application/json' } });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `Configuration request failed (${response.status})`);
    configEtag = response.headers.get('ETag');
    configText.value = payload.content;
    document.getElementById('config-path').textContent = payload.path;
    configFeedback.textContent = 'Changes are validated before saving. Restart the service to apply them.';
  }

  /** Save only if another editor has not changed the file since it was read. */
  async function saveConfig() {
    configFeedback.textContent = 'Validating and saving…';
    const response = await fetch('/api/v1/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': configEtag || '' },
      body: JSON.stringify({ content: configText.value }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `Save failed (${response.status})`);
    configEtag = response.headers.get('ETag');
    configFeedback.textContent = 'Saved. Restart Cluster Watcher to apply the new configuration.';
  }

  async function openConfig() {
    configDialog.showModal();
    try { await loadConfig(); }
    catch (error) { configFeedback.textContent = error.message; }
  }

  async function refreshJobs() {
    if (busy.jobs || jobsDisabled || (desktop && !online())) return;
    busy.jobs = true;
    try {
      const result = await pollJson('/api/v1/jobs', jobsEtag);
      if (result.notModified) return;
      jobsEtag = result.etag;
      jobsPayload = retainJobsOnFailure(jobsPayload, result.payload);
      jobsError = null;
      notice.textContent = '';
      renderJobsView();
    } catch (error) {
      jobsEtag = null;
      if (error.status === 404) { jobsDisabled = true; renderJobsView(); }
      else if (error.status !== 503) {
        notice.textContent = `Jobs refresh failed: ${error.message}. Showing the last update.`;
        if (jobsPayload && jobsError !== error.message) {
          jobsPayload = retainJobsOnFailure(jobsPayload, jobsPayload, error.message);
          jobsError = error.message;
          renderJobsView();
        }
      }
    } finally { busy.jobs = false; }
  }

  async function refreshStatus() {
    if (busy.status || (desktop && !online())) return;
    busy.status = true;
    try {
      const result = await pollJson('/api/v1/snapshot?detail=summary', statusEtag);
      if (result.notModified) return;
      statusEtag = result.etag;
      statusPayload = result.payload;
      notice.textContent = '';
      renderStatusView();
    } catch (error) {
      statusEtag = null;
      if (error.status !== 503) notice.textContent = `Status refresh failed: ${error.message}. Showing the last update.`;
    } finally { busy.status = false; }
  }

  async function refreshService() {
    if (desktop) { updateDesktop(await desktop.refresh()); return; }
    const results = await Promise.allSettled([getJson('/api/v1/service'), getJson('/api/v1/sessions')]);
    let changed = false;
    if (results[0].status === 'fulfilled') {
      const info = results[0].value;
      const next = { state: 'attached', url: location.href, pid: info.pid, startedAt: info.started_at };
      changed = JSON.stringify(next) !== JSON.stringify(service);
      service = next;
    }
    if (results[1].status === 'fulfilled') {
      const next = results[1].value;
      changed = changed || JSON.stringify(next) !== JSON.stringify(sessions);
      sessions = next;
    }
    if (changed && statusPayload) renderStatusView();
  }

  function jump(view, message) {
    panes[view].open = true;
    panes[view].scrollIntoView({ behavior: 'smooth', block: 'start' });
    frames[view].contentWindow?.postMessage(message, '*');
  }

  async function command(name, args) {
    if (desktop && (DESKTOP_COMMANDS.has(name) || (name === 'clusterWatcher.editConfig' && !online()))) {
      await desktop.command(name, args);
      return;
    }
    const [first, second, third] = args;
    if (name === 'clusterWatcher.storageAnalysis') {
      if (typeof first !== 'string' || !/^[a-f0-9]{64}$/.test(first)) return;
      const analysis = document.getElementById('analysis-dialog');
      const frame = analysis.querySelector('iframe');
      frame.src = 'storage-analysis?id=' + first;
      analysis.querySelector('#analysis-close').onclick = () => analysis.close();
      analysis.onclose = () => frame.removeAttribute('src');
      analysis.showModal();
      return;
    }
    if (name === 'clusterWatcher.archiveJob' || name === 'clusterWatcher.restoreJob') {
      const key = String(first || '');
      if (name === 'clusterWatcher.archiveJob') {
        const job = (jobsPayload?.jobs || []).find((item) => jobKey(item) === key)
          || archive.restored.get(key);
        if (job) archive.archived.set(key, job);
        archive.restored.delete(key);
      } else {
        const job = archive.archived.get(key);
        archive.archived.delete(key);
        if (job) archive.restored.set(key, job);
      }
      persistArchive();
      renderJobsView();
    } else if (name === 'clusterWatcher.showJobsGroup') jump('jobs', { type: 'jumpGroup', group: first, cluster: second, partition: third });
    else if (name === 'clusterWatcher.showPartition') jump('status', { type: 'jumpPartition', cluster: first, partition: second });
    else if (name === 'clusterWatcher.showCluster') jump('status', { type: 'jumpPartition', cluster: first, partition: '' });
    else if (name === 'clusterWatcher.refresh') { void refreshJobs(); void refreshStatus(); void refreshService(); }
    else if (name === 'clusterWatcher.openDashboard') window.scrollTo({ top: 0, behavior: 'smooth' });
    else if (name === 'clusterWatcher.openLog' || name === 'clusterWatcher.openScript') {
      const cluster = encodeURIComponent(first), id = encodeURIComponent(second);
      const log = name === 'clusterWatcher.openLog';
      const path = `/api/v1/jobs/${cluster}/${id}/${log ? `log?stream=${encodeURIComponent(third)}` : 'script'}`;
      const payload = await getJson(path);
      showMessage(`${second} ${log ? `.${third}` : 'script'}`, payload.content || JSON.stringify(payload, null, 2));
    } else if (name === 'clusterWatcher.holdJob') {
      if (await requestJobHold({ post: postJson }, (message, detail) => confirm(`${message}\n\n${detail}`), first, second, third, args[3])) {
        await Promise.all([refreshJobs(), refreshStatus()]);
      }
    } else if (name === 'clusterWatcher.cancelJob') {
      if (confirm(`End job ${second} on ${first}?`)) {
        await postJson(`/api/v1/jobs/${encodeURIComponent(first)}/${encodeURIComponent(second)}/cancel`);
        await refreshJobs();
      }
    } else if (name === 'clusterWatcher.stopService') {
      if (confirm('Stop the Cluster Watcher service? This page will stop updating.')) {
        await postJson('/api/v1/shutdown');
        showMessage('Service stopped', 'Run cluster-watcher serve --jobs-api to start it again.');
      }
    } else if (name === 'clusterWatcher.editConfig') {
      await openConfig();
    } else if (name === 'clusterWatcher.login') {
      showMessage('Log in to a cluster', `Run cluster-watcher login ${first || 'CLUSTER'} --only in a terminal, then refresh this page.`);
    } else if (name === 'clusterWatcher.startService') {
      showMessage('Start Cluster Watcher', 'Run cluster-watcher serve --jobs-api in a terminal.');
    } else if (name === 'clusterWatcher.copyServiceCommand') {
      await navigator.clipboard.writeText('cluster-watcher serve --jobs-api');
    }
  }

  window.addEventListener('message', (event) => {
    const view = Object.keys(frames).find((key) => event.source === frames[key].contentWindow);
    if (!view || event.data?.source !== FRAME_SOURCE || event.data.view !== view) return;
    const message = event.data.message;
    if (message?.type === 'height' && Number.isFinite(message.height)) {
      frames[view].style.height = `${Math.max(80, Math.min(1_000_000, message.height))}px`;
    } else if (message?.type === 'state') {
      frameStates[view] = message.state;
      persistState();
    } else if (message?.type === 'disclosure') {
      // The renderer receives these remembered choices on its next refresh.
      disclosures[view] = { ...(disclosures[view] || {}), [message.key]: Boolean(message.open) };
      persistState();
    } else if (message?.type === 'copy') {
      void (desktop ? desktop.copyText(message.text) : navigator.clipboard.writeText(message.text));
    } else if (message?.type === 'command') {
      void command(message.command, Array.isArray(message.args) ? message.args : [])
        .catch((error) => showMessage('Cluster Watcher', error.message));
    } else if (message?.type === 'missingJob') showMessage('Job unavailable', `Job ${message.ref} is not in My Jobs.`);
    else if (message?.type === 'missingGroup') showMessage('Jobs unavailable', `No visible ${message.group} jobs are on ${message.cluster}${message.partition ? '/' + message.partition : ''}.`);
    else if (message?.type === 'missingPartition') showMessage('Partition unavailable', `${message.partition || 'Cluster'} is unavailable on ${message.cluster}.`);
  });

  document.getElementById('refresh-button').addEventListener('click', () => {
    void refreshJobs(); void refreshStatus(); void refreshService();
  });
  document.getElementById('browser-dialog-close').addEventListener('click', () => dialog.close());
  document.getElementById('config-close').addEventListener('click', () => configDialog.close());
  document.getElementById('config-reload').addEventListener('click', () => {
    void loadConfig().catch((error) => { configFeedback.textContent = error.message; });
  });
  document.getElementById('config-save').addEventListener('click', () => {
    void saveConfig().catch((error) => { configFeedback.textContent = error.message; });
  });
  if (desktop) {
    desktop.onState(updateDesktop);
    // Close the subscription gap between the initial state read and listener.
    updateDesktop(await desktop.getState());
    if (!online()) panes.jobs.open = false;
  }
  renderJobsView();
  renderStatusView();
  void refreshJobs();
  void refreshStatus();
  void refreshService();
  setInterval(() => { void refreshJobs(); void refreshStatus(); }, 15000);
  setInterval(() => { void refreshService(); }, 60000);
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startBrowser);
  else startBrowser();
}

module.exports = { DESKTOP_COMMANDS, frameDocument, pollJson, readArchive, scriptJson };

'use strict';

const vscode = require('vscode');
const extensionManifest = require('./package.json');
const { JobArchive } = require('./archive');
const { BackendManager } = require('./backend');
const { BackendClient } = require('./client');
const { LOG_TAIL_LINES, logDocumentContent, logRequestPath, prependLogPage, virtualLogPath } = require('./logs');
const { jobTransitions, shouldNotify, statusSummary } = require('./events');
const { JobNotifications, showJobNotification } = require('./notifications');
const { scriptRequestPath, scriptSourceMessage, virtualScriptPath } = require('./scripts');
const { RefreshCoordinator, RefreshFeedback, refreshResultMessage } = require('./refresh');
const { TunnelManager } = require('./tunnels');
const { jobRef, localTime, setDateFormat, renderJobs, renderJobsApiDisabled, renderLoading, renderStatus, renderWelcome, stateGroup } = require('./renderers');
const {
  ExecutableValidationError, jobsApiDisabled, cliTerminalOptions, configurationError, resolveConfigPath,
  serviceCommand, validateExecutable,
} = require('./service');

const CONFIGURATION_SECTION = 'clusterWatcher';
const { requestJobHold } = require('./job-actions');
let backendManager;

/** The only commands a webview button may ask the extension to run. */
const WEBVIEW_COMMANDS = new Set([
  'clusterWatcher.archiveJob', 'clusterWatcher.restoreJob', 'clusterWatcher.openLog', 'clusterWatcher.openScript',
  'clusterWatcher.cancelJob', 'clusterWatcher.holdJob',
  'clusterWatcher.startService', 'clusterWatcher.runSetup', 'clusterWatcher.editConfig', 'clusterWatcher.openSettings',
  'clusterWatcher.stopService', 'clusterWatcher.openDashboard', 'clusterWatcher.copyServiceCommand',
  'clusterWatcher.refresh', 'clusterWatcher.login', 'clusterWatcher.manageBackend',
  'clusterWatcher.showJobsGroup',
  'clusterWatcher.showPartition',
  'clusterWatcher.showCluster',
  'clusterWatcher.toggleTunnel',
]);

/** Return the current extension configuration. */
function configuration() {
  const config = vscode.workspace.getConfiguration(CONFIGURATION_SECTION);
  const configuredExecutable = config.get('executable', 'cluster-watcher');
  return {
    executable: backendManager?.executable(configuredExecutable) || configuredExecutable,
    configPath: config.get('configPath', ''),
    backendUrl: config.get('backendUrl', 'http://127.0.0.1:8080/'),
    refreshSeconds: config.get('refreshSeconds', 15),
    sshTimeoutSeconds: config.get('sshTimeoutSeconds', 15),
    autoStart: config.get('autoStart', false),
    notifications: config.get('notifications', 'all'),
    statusBar: config.get('statusBar', true),
    dateFormat: config.get('dateFormat', 'DD.MM.YYYY'),
  };
}

const { createServiceController } = require('./service-controller');
const ServiceController = createServiceController(vscode, configuration, reportError);

/** Report startup failures and link executable errors directly to Settings. */
async function reportStartError(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof ExecutableValidationError)) {
    vscode.window.showErrorMessage(message);
    return;
  }
  const action = await vscode.window.showErrorMessage(message, 'Manage Backend');
  if (action === 'Manage Backend') {
    await vscode.commands.executeCommand('clusterWatcher.manageBackend');
  }
}

/** Present one generated sidebar document and retain it across visibility changes. */
class SidebarProvider {
  constructor(kind, storageClient) {
    this.storageClient = storageClient;
    this.kind = kind;
    this.view = undefined;
    /** Service lifecycle and SSH inventory rendered by live or offline Cluster Status. */
    this.server = { service: { state: 'offline' }, sessions: undefined, sessionsError: undefined };
    /** Remembered open/closed state of collapsible sections, keyed by disclosure key. */
    this.disclosures = {};
    /** The last data received from the service, and whether the view currently shows it. */
    this.payload = undefined;
    this.hasSuccessfulData = false;
    this.loadingState = false;
    this.errorState = undefined;
    this.showingData = false;
    this.updatedAt = undefined;
    this.checkedAt = undefined;
    /** Keep the copyable session dialog stable across background refreshes. */
    this.sessionDialogOpen = false;
    /** Partition target waiting for the Cluster Status webview to finish loading. */
    this.pendingPartition = undefined;
  }

  resolveWebviewView(view) {
    this.view = view;
    view.onDidDispose(() => {
      if (this.view !== view) return;
      this.view = undefined;
      this.sessionDialogOpen = false;
      this.analysis = undefined;
    });
    // Freshness is rendered below the native heading, not beside its title.
    this.view.description = undefined;
    // Command URIs stay disabled: buttons post a message and receive() enforces WEBVIEW_COMMANDS.
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((message) => { if (this.view === view) return this.receive(message); });
    if (this.loadingState || (!this.hasSuccessfulData && !this.errorState)) {
      view.webview.html = renderLoading(this.title(), this.freshness(), !this.loadingState, this.server);
    } else if (this.errorState?.kind === 'offline') {
      view.webview.html = renderWelcome(this.title(), this.errorState.detail, this.freshness(), this.server);
    } else if (this.errorState?.kind === 'jobs-api-off') {
      view.webview.html = renderJobsApiDisabled(this.title(), restartCommandText(), this.freshness());
    } else this.render();
  }

  /**
   * A refresh found the service's data unchanged (HTTP 304): keep the page,
   * which advances its own times, and tell it when the check happened.
   */
  checked(at) {
    const hadRefreshError = this.errorState?.kind === 'refresh';
    this.checkedAt = at;
    this.loadingState = false;
    this.errorState = undefined;
    if (!this.view) return;
    if ((hadRefreshError || !this.showingData) && this.payload) this.render();
    else void this.view.webview.postMessage({ type: 'checked', at });
  }

  /**
   * Handle webview messages: run allow-listed button commands, remember
   * disclosure toggles so the next refresh renders them unchanged, copy job
   * IDs, and explain unresolvable dependency links.
   */
  receive(message) {
    if (message?.type === 'command') {
      if (WEBVIEW_COMMANDS.has(message.command)) {
        void vscode.commands.executeCommand(message.command, ...(Array.isArray(message.args) ? message.args : []));
      }
    } else if (message?.type === 'disclosure' && typeof message.key === 'string') {
      this.disclosures[message.key] = Boolean(message.open);
    } else if (this.kind === 'status' && message?.type === 'sessionsDialog' && typeof message.open === 'boolean') {
      this.sessionDialogOpen = message.open;
      if (!message.open) this.renderCurrent();
    } else if (this.storageClient && message?.type === 'storageDialog') {
      if (message.open === true && /^[a-f0-9]{64}$/.test(message.id)
          && this.payload?.clusters?.some(cluster => cluster.storage?.some(row => row.analysis_id === message.id))) {
        this.analysis = { id: message.id, endpoint: this.storageClient.url('').href };
      } else if (message.open === false && this.analysis?.id === message.id) {
        this.analysis = undefined;
        this.renderCurrent();
      }
    } else if (this.storageClient && message?.type === 'storageRequest') {
      return this.storageRequest(message);
    } else if (message?.type === 'copy' && typeof message.text === 'string') {
      void vscode.env.clipboard.writeText(message.text).then(
        () => vscode.window.setStatusBarMessage(`Copied job ID ${message.text}`, 2500),
      );
    } else if (message?.type === 'missingJob' && typeof message.ref === 'string') {
      vscode.window.showInformationMessage(`Job ${message.ref} could not be found in My Jobs; it may be older than 24 hours or belong to another user.`);
    } else if (message?.type === 'ready' && this.kind === 'jobs' && this.pendingGroup && this.showingData && this.view) {
      const target = this.pendingGroup;
      void this.view.webview.postMessage({ type: 'jumpGroup', ...target }).then((delivered) => {
        if (delivered && this.pendingGroup === target) this.pendingGroup = undefined;
      });
    } else if (message?.type === 'ready' && this.kind === 'status' && this.pendingPartition && this.showingData && this.view) {
      const target = this.pendingPartition;
      void this.view.webview.postMessage({ type: 'jumpPartition', ...target }).then((delivered) => {
        if (delivered && this.pendingPartition === target) this.pendingPartition = undefined;
      });
    } else if (message?.type === 'missingGroup' && this.kind === 'jobs') {
      vscode.window.showInformationMessage(`No visible ${String(message.group || '').toLowerCase()} jobs on ${String(message.cluster || 'this cluster')}${message.partition ? '/' + message.partition : ''} are in My Jobs. Check Archive if you moved them there.`);
    } else if (message?.type === 'missingPartition' && this.kind === 'status') {
      const target = message.partition ? `Partition ${message.partition} on ${message.cluster}` : `Cluster ${message.cluster}`;
      vscode.window.showInformationMessage(`${target} is unavailable in Cluster Status.`);
    }
  }

  /** Proxy only the current dialog's scan reads and explicit start/stop actions. */
  async storageRequest({ seq, id, action, page }) {
    const view = this.view;
    const analysis = this.analysis;
    if (!view || !Number.isSafeInteger(seq)) return;
    const reply = { type: 'storageReply', id, seq };
    try {
      if (!analysis || id !== analysis.id || this.storageClient.url('').href !== analysis.endpoint) {
        throw new Error('Storage has changed. Close the dialog and reopen the storage circle.');
      }
      const path = '/api/v1/storage-analysis/' + id;
      if (action === 'read' && Number.isSafeInteger(page) && page >= 0) {
        reply.result = await this.storageClient.get(path + '?page=' + page);
      } else if (action === 'start' || action === 'stop') {
        reply.result = await this.storageClient.post(path + '/' + action);
      } else throw new Error('Invalid storage request.');
    } catch (error) { reply.error = error.message; }
    if (this.view === view && this.analysis === analysis) await view.webview.postMessage(reply);
  }

  title() {
    return this.kind === 'jobs' ? 'My Jobs' : 'Cluster Status';
  }

  /** Focus Cluster Status and reveal a cluster or its partition after loading. */
  async revealPartition(cluster, partition) {
    if (this.kind !== 'status' || typeof cluster !== 'string' || !cluster || typeof partition !== 'string') return;
    this.pendingPartition = { cluster, partition };
    if (partition) this.disclosures[`cluster:${cluster}`] = true;
    const previousView = this.view;
    await vscode.commands.executeCommand('clusterWatcher.status.focus');
    if (this.view && this.view === previousView) {
      if (!partition && this.showingData) {
        const target = this.pendingPartition;
        if (target) {
          const delivered = await this.view.webview.postMessage({ type: 'jumpPartition', ...target });
          if (delivered && this.pendingPartition === target) this.pendingPartition = undefined;
        }
      } else this.render();
    }
  }

  /** Return timestamps rendered immediately below this view's native heading. */
  freshness() {
    return { updatedAt: this.updatedAt };
  }

  /** Record when the current payload changed and when the request completed. */
  recordRefresh(payload, checkedAt) {
    this.payload = payload;
    this.hasSuccessfulData = true;
    this.loadingState = false;
    this.errorState = undefined;
    this.updatedAt = payload.generated_at || payload.updated_at;
    this.checkedAt = checkedAt;
  }

  update(payload, checkedAt = Date.now()) {
    if (this.kind === 'status') this.collapseNewClusters(payload.clusters);
    this.recordRefresh(payload, checkedAt);
    this.render();
  }

  /** Keep newly seen clusters compact until the user opens one explicitly. */
  collapseNewClusters(clusters = []) {
    for (const cluster of clusters || []) {
      const key = `cluster:${cluster.name}`;
      if (!(key in this.disclosures)) this.disclosures[key] = false;
    }
  }

  /** Show job counts before the slower partition snapshot becomes available. */
  updateOverview(payload, checkedAt = Date.now()) {
    if (this.kind !== 'status' || (this.hasSuccessfulData && !this.payload?.overview_only)) return;
    this.collapseNewClusters(payload.clusters);
    this.recordRefresh(payload, checkedAt);
    this.render();
  }

  /** Mirror service/session state and redraw Cluster Status only when visible data changes. */
  updateServer(service = {}, sessions, sessionsError) {
    const next = { service: { ...service }, sessions, sessionsError };
    const renderKey = (value) => JSON.stringify([
      value.service?.state, value.service?.url, value.service?.pid, value.service?.startedAt,
      value.service?.activity, value.service?.error, value.service?.recentLines,
      value.service?.tunnels, value.service?.activeTunnel, value.service?.connectingTunnel,
      value.sessions?.machines, value.sessionsError,
    ]);
    if (renderKey(next) === renderKey(this.server)) return;
    this.server = next;
    if (this.kind !== 'status' || !this.view || this.sessionDialogOpen || this.analysis) return;
    if (this.loadingState || (!this.hasSuccessfulData && !this.errorState)) {
      this.view.webview.html = renderLoading(this.title(), this.freshness(), !this.loadingState, this.server);
    } else if (this.errorState?.kind === 'offline') {
      this.view.webview.html = renderWelcome(this.title(), this.errorState.detail, this.freshness(), this.server);
    } else this.render();
  }

  /** Clear data associated with the previous service before loading another. */
  resetEndpoint() {
    this.analysis = undefined;
    this.payload = undefined;
    this.hasSuccessfulData = false;
    this.showingData = false;
    this.updatedAt = undefined;
    this.checkedAt = undefined;
    this.errorState = undefined;
    this.loadingState = false;
    this.disclosures = {};
  }

  /** Show first-load progress while the service is reachable but has no data. */
  loading() {
    if (this.loadingState || (this.hasSuccessfulData && !this.errorState)) return;
    this.loadingState = true;
    this.errorState = undefined;
    this.showingData = false;
    if (this.view && !this.sessionDialogOpen && !this.analysis) this.view.webview.html = renderLoading(this.title(), this.freshness(), false, this.server);
  }

  /** Redraw the current Cluster Status state after its session dialog closes. */
  renderCurrent() {
    if (!this.view) return;
    if (this.loadingState || (!this.hasSuccessfulData && !this.errorState)) {
      this.view.webview.html = renderLoading(this.title(), this.freshness(), !this.loadingState, this.server);
    } else if (this.errorState?.kind === 'offline') {
      this.view.webview.html = renderWelcome(this.title(), this.errorState.detail, this.freshness(), this.server);
    } else this.render();
  }

  render() {
    if (!this.view || !this.payload || this.sessionDialogOpen || this.analysis) return;
    this.showingData = true;
    const server = this.errorState?.kind === 'refresh'
      ? { ...this.server, refreshError: this.errorState.detail } : this.server;
    this.view.webview.html = renderStatus(this.payload, this.disclosures, this.freshness(), { ...server, inlineStorage: Boolean(this.storageClient) });
  }

  /** Keep the last status visible when only its next API response is slow. */
  refreshError(error) {
    this.loadingState = false;
    this.errorState = { kind: 'refresh', detail: error instanceof Error ? error.message : String(error) };
    this.render();
  }

  error(error) {
    this.loadingState = false;
    this.showingData = false;
    const detail = error instanceof Error ? error.message : String(error);
    this.errorState = { kind: 'offline', detail };
    if (!this.view || this.sessionDialogOpen || this.analysis) return;
    this.view.webview.html = renderWelcome(this.title(), detail, this.freshness(), this.server);
  }

  /** Explain that the service runs without the jobs API and how to restart it. */
  jobsApiDisabled() {
    this.loadingState = false;
    this.showingData = false;
    this.errorState = { kind: 'jobs-api-off' };
    if (!this.view) return;
    this.view.webview.html = renderJobsApiDisabled(this.title(), restartCommandText(), this.freshness());
  }
}

/** Keep native My Jobs and Cluster Status headings compact while offline. */
class OfflineSidebarProvider extends SidebarProvider {
  constructor(kind) {
    super(kind);
    this.errorState = { kind: 'offline', detail: '' };
  }
}

/** Fan service/session updates into both mutually exclusive Cluster Status views. */
class ClusterStatusStatePublisher {
  constructor(...providers) {
    this.providers = providers;
  }

  updateServer(service, sessions, sessionsError) {
    for (const provider of this.providers) provider.updateServer(service, sessions, sessionsError);
  }
}

/** Persist archived jobs and render active/archived cards independently. */
class JobsSidebarProvider extends SidebarProvider {
  constructor(storage) {
    super('jobs');
    this.archiveStore = new JobArchive(storage);
    this.payload = { jobs: [] };
    /** ``cluster/job_id`` refs whose End Job request succeeded but that Slurm still lists as active. */
    this.cancelling = new Set();
    /** Group and cluster to scroll to after My Jobs finishes rendering. */
    this.pendingGroup = undefined;
  }

  /** Focus My Jobs and highlight a cluster or partition within a state group. */
  async revealGroup(group, cluster, partition = '') {
    if (!['RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY'].includes(group)
      || typeof cluster !== 'string' || !cluster || typeof partition !== 'string') return;
    this.pendingGroup = { group, cluster, partition };
    this.disclosures[`group:active:${group}`] = true;
    const previousView = this.view;
    await vscode.commands.executeCommand('clusterWatcher.jobs.focus');
    if (this.view && this.view === previousView) this.render();
  }

  update(payload, checkedAt = Date.now()) {
    this.recordRefresh(payload, checkedAt);
    const stillActive = new Set((payload.jobs || [])
      .filter((job) => ['RUNNING', 'PENDING'].includes(stateGroup(job.state)))
      .map(jobRef));
    for (const ref of this.cancelling) if (!stillActive.has(ref)) this.cancelling.delete(ref);
    void this.archiveStore.merge(payload.jobs || []);
    this.render();
  }

  /** Mark a job as ending until a refresh shows it has left the queue. */
  markCancelling(cluster, jobId) {
    this.cancelling.add(`${cluster}/${jobId}`);
    this.render();
  }

  render() {
    if (!this.view) return;
    if (this.loadingState || !this.hasSuccessfulData) {
      this.showingData = false;
      this.view.webview.html = renderLoading(this.title(), this.freshness());
      return;
    }
    this.showingData = true;
    this.view.webview.html = renderJobs({
      ...this.payload,
      jobs: this.archiveStore.activeJobs(this.payload.jobs || []),
      archived_jobs: this.archiveStore.archivedJobs(),
    }, this.disclosures, this.cancelling, this.freshness());
  }

  async archive(key) {
    const changed = await this.archiveStore.archiveJob(this.payload.jobs || [], key);
    if (!changed) return false;
    this.render();
    return true;
  }

  async restore(key) {
    const changed = await this.archiveStore.restoreJob(key);
    if (!changed) return false;
    this.render();
    return true;
  }
}

/** Expose bounded remote log tails as read-only VS Code text documents. */
class JobLogDocumentProvider {
  constructor(client) {
    this.client = client;
    this.documents = new Map();
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChange = this.changeEmitter.event;
  }

  provideTextDocumentContent(uri) {
    const record = this.documents.get(uri.toString());
    return record ? logDocumentContent(record) : '';
  }

  /** Fetch one bounded stream and reveal it in a fresh virtual editor. */
  async open(cluster, jobId, stream) {
    const payload = await this.client.get(logRequestPath(cluster, jobId, stream));
    const uri = vscode.Uri.from({
      scheme: 'cluster-watcher-log',
      path: virtualLogPath(cluster, jobId, stream),
      query: `updated=${Date.now()}`,
    });
    this.documents.set(uri.toString(), {
      ...payload,
      cluster,
      jobId,
      stream,
      loadedLines: Number(payload.lines) || 0,
      moreBefore: Boolean(payload.more_before ?? payload.truncated),
    });
    while (this.documents.size > 50) this.documents.delete(this.documents.keys().next().value);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: false });
    if (payload.more_before ?? payload.truncated) {
      vscode.window.showInformationMessage(`${payload.path || `${jobId}.${stream}`} has older output; use the editor's Load 2,000 Older Lines button to retrieve it.`);
    }
  }

  /** Prepend one older bounded page to an open virtual log document. */
  async loadMore(uri) {
    if (!uri || uri.scheme !== 'cluster-watcher-log') throw new Error('Open a Cluster Watcher log document first');
    const record = this.documents.get(uri.toString());
    if (!record) throw new Error('That Cluster Watcher log document is no longer available');
    if (!record.moreBefore) {
      vscode.window.showInformationMessage('The complete log is already loaded.');
      return;
    }
    const page = await this.client.get(logRequestPath(record.cluster, record.jobId, record.stream, record.loadedLines));
    const updated = prependLogPage(record, page);
    this.documents.set(uri.toString(), updated);
    this.changeEmitter.fire(uri);
    vscode.window.showInformationMessage(
      updated.moreBefore
        ? `Loaded ${updated.loadedLines} lines; older output is still available.`
        : `Loaded the complete log (${updated.loadedLines} lines).`,
    );
  }

  dispose() {
    this.changeEmitter.dispose();
  }
}

/** Show a running/pending summary in the status bar and notify when jobs finish. */
class JobMonitor {
  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.item.command = 'clusterWatcher.jobs.focus';
    /** Previous refresh's job states; null until the first successful refresh. */
    this.states = null;
    /** Jobs from the latest payload, retained so a 304 check can update the hover timestamp. */
    this.jobs = [];
    this.viewState = 'initial';
    this.notifications = new JobNotifications(
      (transition, isCurrent, onCloseAll) => showJobNotification(vscode, transition, isCurrent, onCloseAll), reportError,
    );
  }

  /** Prevent transitions on one service from being compared with another. */
  resetEndpoint() {
    this.notifications.reset();
    this.states = null;
    this.jobs = [];
    this.viewState = 'initial';
  }

  /** Process one jobs payload; ``cancelling`` suppresses jobs the user ended. */
  update(payload, cancelling, refreshedAt) {
    this.viewState = 'data';
    const jobs = payload.jobs || [];
    this.jobs = jobs;
    const { states, finished } = jobTransitions(this.states, jobs);
    this.states = states;
    const settings = configuration();
    this.notifications.add(finished.filter((transition) => shouldNotify(settings.notifications, transition, cancelling)));
    const summary = statusSummary(jobs, refreshedAt);
    this.item.text = summary.text;
    this.item.tooltip = summary.tooltip;
    this.item.backgroundColor = undefined;
    this.show(settings);
  }

  /** Update the hover timestamp after an unchanged conditional jobs response. */
  checked(refreshedAt) {
    this.viewState = 'data';
    const summary = statusSummary(this.jobs, refreshedAt);
    this.item.text = summary.text;
    this.item.tooltip = summary.tooltip;
    this.item.backgroundColor = undefined;
    this.show(configuration());
  }

  /** Distinguish a running service without --jobs-api from an unreachable one. */
  jobsApiDisabled() {
    this.viewState = 'disabled';
    this.item.text = '$(warning) Cluster Watcher: jobs API off';
    this.item.tooltip = 'The Cluster Watcher service is running without --jobs-api. Click to show My Jobs for the fix.';
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    this.show(configuration());
  }

  /** Reflect an unreachable service without forgetting the known job states. */
  offline() {
    this.viewState = 'offline';
    this.item.text = '$(debug-disconnect) Cluster Watcher offline';
    this.item.tooltip = 'The Cluster Watcher service is not reachable. Click to show My Jobs.';
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    this.show(configuration());
  }

  /** Replace an obsolete offline banner while the first jobs fetch is pending. */
  loading() {
    if (this.viewState === 'data' || this.viewState === 'loading') return;
    this.viewState = 'loading';
    this.item.text = '$(sync~spin) Cluster Watcher loading…';
    this.item.tooltip = 'The service is running; waiting for the first jobs update.';
    this.item.backgroundColor = undefined;
    this.show(configuration());
  }

  show(settings) {
    if (settings.statusBar) this.item.show();
    else this.item.hide();
  }

  dispose() {
    this.notifications.dispose();
    this.item.dispose();
  }
}

/** Expose job batch scripts as read-only, shell-highlighted VS Code documents. */
class JobScriptDocumentProvider {
  constructor(client) {
    this.client = client;
    this.documents = new Map();
  }

  provideTextDocumentContent(uri) {
    return this.documents.get(uri.toString()) ?? '';
  }

  /** Fetch one job's script, open it, and say whether it is the exact submitted copy. */
  async open(cluster, jobId) {
    const payload = await this.client.get(scriptRequestPath(cluster, jobId), 30000);
    const uri = vscode.Uri.from({
      scheme: 'cluster-watcher-script',
      path: virtualScriptPath(cluster, jobId, payload.scheduler),
      query: `updated=${Date.now()}`,
    });
    this.documents.set(uri.toString(), payload.content || '');
    while (this.documents.size > 50) this.documents.delete(this.documents.keys().next().value);
    const document = await vscode.languages.setTextDocumentLanguage(await vscode.workspace.openTextDocument(uri), payload.scheduler === 'condor' ? 'plaintext' : 'shellscript');
    await vscode.window.showTextDocument(document, { preview: false });
    const message = scriptSourceMessage(payload);
    if (payload.source === 'file') vscode.window.showWarningMessage(message);
    else vscode.window.setStatusBarMessage(message, 6000);
  }
}

/** Confirm with a modal dialog, then cancel one job through the loopback service. */
async function cancelJob(client, jobsProvider, coordinator, cluster, jobId, name) {
  const label = name && name !== jobId ? `"${name}" (${jobId})` : jobId;
  const choice = await vscode.window.showWarningMessage(
    `End job ${label} on ${cluster}?`,
    { modal: true, detail: 'This runs scancel for the job. It cannot be undone, and any unsaved progress in the job is lost.' },
    'End Job',
  );
  if (choice !== 'End Job') return;
  await client.post(`/api/v1/jobs/${encodeURIComponent(cluster)}/${encodeURIComponent(jobId)}/cancel`);
  jobsProvider.markCancelling(cluster, jobId);
  vscode.window.showInformationMessage(`Cancellation requested for job ${jobId} on ${cluster}.`);
  void coordinator.refreshJobs();
}

/** Return the shell command that starts a correctly configured service. */
function restartCommandText() {
  try {
    return serviceCommand(configuration());
  } catch (_error) {
    return 'cluster-watcher serve --jobs-api --no-browser';
  }
}

/** Copy the service start command so a hand-started service can be replaced. */
async function copyServiceCommand() {
  await vscode.env.clipboard.writeText(restartCommandText());
  vscode.window.showInformationMessage('Copied the Cluster Watcher service command. Stop the running service first, then run it in a terminal.');
}

/** Run ``cluster-watcher setup`` in a terminal, since the wizard is interactive. */
async function runSetup() {
  const configured = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get('executable', 'cluster-watcher');
  await backendManager.ensureAvailable(configured);
  const settings = configuration();
  await validateExecutable(settings.executable);
  const terminal = vscode.window.createTerminal(cliTerminalOptions('Cluster Watcher Setup', settings, ['setup']));
  terminal.show();
}

/** Open the CLI's configuration file in an editor tab, offering setup when it is missing. */
async function editConfig() {
  const configured = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get('executable', 'cluster-watcher');
  await backendManager.ensureAvailable(configured);
  const path = await resolveConfigPath(configuration());
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(path));
  } catch (_error) {
    const choice = await vscode.window.showInformationMessage(`No configuration exists at ${path}.`, 'Run Setup Wizard');
    if (choice) await runSetup();
    return;
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path)), { preview: false });
}

/** Validate the configuration after it is saved from VS Code and report problems. */
async function validateSavedConfig(document) {
  if (document.uri.scheme !== 'file' || !document.fileName.endsWith('.toml')) return;
  const settings = configuration();
  let path;
  try { path = await resolveConfigPath(settings); } catch (_error) { return; }
  if (document.uri.fsPath !== vscode.Uri.file(path).fsPath) return;
  const problem = await configurationError(settings).catch((error) => error.message);
  if (problem) vscode.window.showErrorMessage(`Cluster Watcher configuration is invalid: ${problem}`);
  else vscode.window.setStatusBarMessage('Cluster Watcher configuration is valid; restart the service to apply it.', 4000);
}

/** Show an error from a command callback without an unhandled rejection. */
function reportError(error) {
  if (error instanceof ExecutableValidationError) return reportStartError(error);
  vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
}

/** Activate the Cluster Watcher sidebar and service commands. */
function activate(context) {
  setDateFormat(configuration().dateFormat);
  let serviceAvailable;
  const setServiceAvailable = (available) => {
    if (serviceAvailable === available) return;
    serviceAvailable = available;
    void vscode.commands.executeCommand('setContext', 'clusterWatcher.serviceAvailable', available);
  };
  setServiceAvailable(false);
  let tunnelManager;
  const client = new BackendClient(() => tunnelManager?.active?.url || configuration().backendUrl);
  const jobsProvider = new JobsSidebarProvider(context.globalState);
  const statusProvider = new SidebarProvider('status', client);
  const offlineJobsProvider = new OfflineSidebarProvider('jobs');
  const offlineStatusProvider = new OfflineSidebarProvider('status');
  const statusStatePublisher = new ClusterStatusStatePublisher(statusProvider, offlineStatusProvider);
  const monitor = new JobMonitor();
  let controller;
  const coordinator = new RefreshCoordinator(client, jobsProvider, statusProvider, monitor, {
    jobsApiDisabled,
    refreshSeconds: () => configuration().refreshSeconds,
    onServiceAvailable: () => setServiceAvailable(true),
    refreshServer: () => controller
      ? controller.refreshStatus()
      : Promise.resolve({ outcome: 'unchanged', checkedAt: Date.now() }),
  });
  const refreshFeedback = new RefreshFeedback(
    (key, value) => vscode.commands.executeCommand('setContext', key, value),
  );
  const manualRefresh = (contextKey, refresh) => refreshFeedback.run(contextKey, async () => {
    const result = await refresh();
    const message = result?.outcome === 'error'
      ? undefined
      : refreshResultMessage(result, localTime(result.checkedAt, true));
    if (message) void vscode.window.showInformationMessage(message);
    return result;
  });
  const refreshJobsWithFeedback = () => manualRefresh(
    'clusterWatcher.refreshingJobs', () => coordinator.refreshJobs(),
  );
  const refreshStatusWithFeedback = () => manualRefresh('clusterWatcher.refreshingStatus', async () => {
    const [result] = await Promise.all([coordinator.refreshStatus(), coordinator.refreshServer()]);
    return result;
  });
  backendManager = new BackendManager(vscode, context, extensionManifest.version, {
    onWillChange: () => controller?.stopForBackendChange(),
  });
  tunnelManager = new TunnelManager(globalThis.fetch, (error) => controller?.tunnelLost(error));
  controller = new ServiceController(
    client, () => coordinator.refresh(), backendManager, statusStatePublisher,
    () => coordinator.serviceReachable(), setServiceAvailable, tunnelManager,
    () => { coordinator.switchEndpoint(); setServiceAvailable(false); },
  );
  const logProvider = new JobLogDocumentProvider(client);
  const scriptProvider = new JobScriptDocumentProvider(client);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('clusterWatcher.jobs', jobsProvider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('clusterWatcher.status', statusProvider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('clusterWatcher.jobsOffline', offlineJobsProvider),
    vscode.window.registerWebviewViewProvider('clusterWatcher.statusOffline', offlineStatusProvider),
    vscode.workspace.registerTextDocumentContentProvider('cluster-watcher-log', logProvider),
    vscode.workspace.registerTextDocumentContentProvider('cluster-watcher-script', scriptProvider),
    vscode.commands.registerCommand('clusterWatcher.startService', async () => {
      try { await controller.start(); } catch (error) { await reportStartError(error); }
    }),
    vscode.commands.registerCommand('clusterWatcher.stopService', () => controller.stop().catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.toggleTunnel', (name) => controller.toggleTunnel(String(name)).catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.refresh', () => coordinator.refresh()),
    vscode.commands.registerCommand('clusterWatcher.showJobsGroup', (group, cluster, partition) => jobsProvider.revealGroup(group, cluster, partition).catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.showPartition', (cluster, partition) => statusProvider.revealPartition(cluster, partition).catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.showCluster', (cluster) => statusProvider.revealPartition(cluster, '').catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.refreshJobs', refreshJobsWithFeedback),
    vscode.commands.registerCommand('clusterWatcher.refreshJobsBusy', refreshJobsWithFeedback),
    vscode.commands.registerCommand('clusterWatcher.refreshStatus', refreshStatusWithFeedback),
    vscode.commands.registerCommand('clusterWatcher.refreshStatusBusy', refreshStatusWithFeedback),
    vscode.commands.registerCommand('clusterWatcher.openDashboard', () => vscode.env.openExternal(vscode.Uri.parse(tunnelManager.active?.url || configuration().backendUrl))),
    vscode.commands.registerCommand('clusterWatcher.archiveJob', async (key) => {
      if (!await jobsProvider.archive(String(key))) vscode.window.showWarningMessage('That job is no longer available to archive.');
    }),
    vscode.commands.registerCommand('clusterWatcher.restoreJob', async (key) => {
      if (!await jobsProvider.restore(String(key))) vscode.window.showWarningMessage('That archived job could not be found.');
    }),
    vscode.commands.registerCommand('clusterWatcher.copyServiceCommand', () => copyServiceCommand()),
    vscode.commands.registerCommand('clusterWatcher.runSetup', () => runSetup().catch(reportError)),
    vscode.commands.registerCommand(
      'clusterWatcher.login',
      (machine, includeCredentialGroup) => controller.login(machine, includeCredentialGroup).catch(reportError),
    ),
    vscode.commands.registerCommand('clusterWatcher.editConfig', () => editConfig().catch(reportError)),
    vscode.commands.registerCommand('clusterWatcher.manageBackend', async () => {
      try {
        await backendManager.manage();
        await controller.loadTunnels();
      } catch (error) { reportError(error); }
    }),
    vscode.commands.registerCommand('clusterWatcher.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', CONFIGURATION_SECTION)),
    vscode.workspace.onDidSaveTextDocument((document) => {
      void validateSavedConfig(document).then(() => controller.loadTunnels()).catch(reportError);
    }),
    vscode.commands.registerCommand('clusterWatcher.cancelJob', async (cluster, jobId, name) => {
      try { await cancelJob(client, jobsProvider, coordinator, String(cluster), String(jobId), String(name || '')); }
      catch (error) { vscode.window.showErrorMessage(`Could not end job ${jobId}: ${error instanceof Error ? error.message : String(error)}`); }
    }),
    vscode.commands.registerCommand('clusterWatcher.holdJob', async (cluster, jobId, name, running) => {
      try {
        const accepted = await requestJobHold(client, async (message, detail) => (
          await vscode.window.showWarningMessage(message, { modal: true, detail }, 'Hold Job')
        ) === 'Hold Job', String(cluster), String(jobId), String(name || ''), running);
        if (accepted) {
          vscode.window.showInformationMessage(`Hold requested for job ${jobId} on ${cluster}.`);
          void coordinator.refreshJobs();
          void coordinator.refreshStatus();
        }
      } catch (error) {
        vscode.window.showErrorMessage(`Could not hold job ${jobId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
    vscode.commands.registerCommand('clusterWatcher.openLog', async (cluster, jobId, stream) => {
      try { await logProvider.open(String(cluster), String(jobId), String(stream)); }
      catch (error) { vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)); }
    }),
    vscode.commands.registerCommand('clusterWatcher.openScript', async (cluster, jobId) => {
      try { await scriptProvider.open(String(cluster), String(jobId)); }
      catch (error) { vscode.window.showErrorMessage(`Could not open the script for job ${jobId}: ${error instanceof Error ? error.message : String(error)}`); }
    }),
    vscode.commands.registerCommand('clusterWatcher.loadMoreLog', async (uri) => {
      try {
        const target = uri || vscode.window.activeTextEditor?.document.uri;
        await logProvider.loadMore(target);
      } catch (error) { vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)); }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.notifications`)) monitor.notifications.reset();
      if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.dateFormat`)) {
        // Unchanged data is answered with 304, so redraw the pages here.
        setDateFormat(configuration().dateFormat);
        for (const provider of [jobsProvider, statusProvider]) if (provider.showingData) provider.render();
      }
      if (event.affectsConfiguration(CONFIGURATION_SECTION)) {
        coordinator.schedule();
        if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.configPath`)
            || event.affectsConfiguration(`${CONFIGURATION_SECTION}.executable`)) {
          void controller.loadTunnels().catch(reportError);
        }
        void coordinator.refresh();
      }
    }),
    controller,
    coordinator,
    monitor,
    logProvider,
  );
  coordinator.schedule();
  void coordinator.refresh();
  void backendManager.initialize().then(async () => {
    await controller.loadTunnels();
    if (configuration().autoStart) await controller.start();
    else await controller.refreshStatus();
  }).catch((error) => {
    controller.publish({ error: `Could not initialize Cluster Watcher: ${error.message}` });
    reportStartError(error);
  });
}

/** VS Code disposes all registered resources through the extension context. */
function deactivate() {}

module.exports = { activate, deactivate, SidebarProvider, JobsSidebarProvider, ServiceController };

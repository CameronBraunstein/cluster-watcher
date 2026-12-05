'use strict';

const vscode = require('vscode');
const extensionManifest = require('./package.json');
const { JobArchive } = require('./archive');
const { BackgroundCliProcess } = require('./background');
const { BackendManager } = require('./backend');
const { BackendClient } = require('./client');
const { LOG_TAIL_LINES, logDocumentContent, logRequestPath, prependLogPage, virtualLogPath } = require('./logs');
const { jobTransitions, notificationMessage, shouldNotify, statusSummary } = require('./events');
const { scriptRequestPath, scriptSourceMessage, virtualScriptPath } = require('./scripts');
const { RefreshCoordinator, RefreshFeedback, refreshResultMessage } = require('./refresh');
const { hasServiceSession, serviceSessionName, startOrRecoverServiceSession } = require('./tmux');
const { TunnelManager } = require('./tunnels');
const { isFailureGroup, jobRef, localTime, setDateFormat, renderJobs, renderJobsApiDisabled, renderLoading, renderStatus, renderWelcome, stateGroup } = require('./renderers');
const {
  ExecutableValidationError, backgroundLoginArguments, cliArguments,
  jobsApiDisabled, cliTerminalOptions, configurationError, inspectionState, serviceHealth, resolveConfigPath,
  persistentServiceCommand, runCli, serviceCommand, validateBackgroundCredentialSupport, validateExecutable,
  validatePersistentServiceSupport,
} = require('./service');

const CONFIGURATION_SECTION = 'clusterWatcher';
let backendManager;

/** The only commands a webview button may ask the extension to run. */
const WEBVIEW_COMMANDS = new Set([
  'clusterWatcher.archiveJob', 'clusterWatcher.restoreJob', 'clusterWatcher.openLog', 'clusterWatcher.openScript',
  'clusterWatcher.cancelJob',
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

/** Manage local service lifecycle and one optional remote SSH tunnel. */
class ServiceController {
  constructor(client, refresh, manager, provider, onReachable = () => {}, onAvailabilityChange = () => {}, tunnels, onEndpointChange = () => {}) {
    this.client = client;
    this.refresh = refresh;
    this.manager = manager;
    this.provider = provider;
    this.onReachable = onReachable;
    this.onAvailabilityChange = onAvailabilityChange;
    this.tunnelManager = tunnels;
    this.onEndpointChange = onEndpointChange;
    this.tunnels = [];
    this.connectingTunnel = undefined;
    this.endpointGeneration = 0;
    this.starting = false;
    this.startedSessionName = undefined;
    this.disposed = false;
    this.loginProcess = undefined;
    this.loginGeneration = 0;
    this.credentialCancellation = undefined;
    this.lifecycle = {
      state: 'offline', owned: false, url: configuration().backendUrl,
      pid: undefined, startedAt: undefined, activity: undefined, error: undefined, recentLines: [],
    };
    this.sessions = undefined;
    this.sessionsError = undefined;
    this.healthTimeouts = 0;
  }

  /** Publish lifecycle changes immediately to Cluster Status. */
  publish(changes = {}) {
    const wasReachable = ['running', 'attached'].includes(this.lifecycle.state);
    this.lifecycle = { ...this.lifecycle, ...changes,
      url: this.tunnelManager?.active?.url || configuration().backendUrl,
      tunnels: this.tunnels, activeTunnel: this.tunnelManager?.active?.name,
      connectingTunnel: this.connectingTunnel };
    // Stopping still has a reachable service until the shutdown finishes.
    this.onAvailabilityChange(['running', 'attached', 'stopping'].includes(this.lifecycle.state));
    if (!wasReachable && ['running', 'attached'].includes(this.lifecycle.state)) this.onReachable();
    this.provider.updateServer(this.lifecycle, this.sessions, this.sessionsError);
  }

  /** Confirm a new SSH host or request a secret through the private login pipe. */
  async requestCredential(request, generation = this.loginGeneration, token) {
    if (this.disposed || generation !== this.loginGeneration || token?.isCancellationRequested) return undefined;
    if (request.kind === 'host_key') {
      this.publish({ activity: 'Waiting for SSH host verification…' });
      const choice = await vscode.window.showWarningMessage(
        'Trust this SSH host?',
        {
          modal: true,
          detail: `${request.prompt}\n\nCompare this fingerprint with one provided by your cluster administrator. `
            + 'Trust Host lets OpenSSH save this key in its configured known-hosts file on the machine making this SSH connection.',
        },
        'Trust Host',
      );
      if (this.disposed || generation !== this.loginGeneration) return undefined;
      const accepted = choice === 'Trust Host';
      this.publish({ activity: accepted ? 'Continuing authentication…' : 'SSH host trust cancelled' });
      return accepted ? 'yes' : 'no';
    }
    this.publish({ activity: request.prompt });
    const value = await vscode.window.showInputBox({
      title: request.kind === 'otp' ? 'Cluster Watcher one-time code'
        : request.kind === 'passphrase' ? 'Cluster Watcher SSH key passphrase' : 'Cluster Watcher password',
      prompt: request.prompt,
      password: true,
      ignoreFocusOut: true,
      placeHolder: request.kind === 'otp' ? 'Enter the current one-time code'
        : request.kind === 'passphrase' ? 'Enter the SSH key passphrase' : 'Enter the SSH password',
      validateInput: (candidate) => candidate ? undefined : 'A value is required',
    }, token);
    if (this.disposed || generation !== this.loginGeneration) return undefined;
    this.publish({
      activity: value === undefined ? 'Authentication cancelled' : 'Continuing authentication…',
    });
    return value;
  }

  /** Update the bounded diagnostic tail shown in Cluster Status. */
  processOutput(_line, recentLines) {
    this.publish({ recentLines });
  }

  async start() {
    const generation = this.loginGeneration;
    if (this.tunnelManager?.active || this.connectingTunnel) throw new Error('Turn off the active tunnel before starting the local service.');
    if (await this.client.isClusterWatcherService()) {
      // A service started by hand may lack the jobs API that My Jobs needs.
      const missingJobsApi = await this.client.get('/api/v1/jobs').then(() => false, jobsApiDisabled);
      if (missingJobsApi) {
        const choice = await vscode.window.showWarningMessage(
          `A Cluster Watcher service is already running at ${configuration().backendUrl}, but without --jobs-api, so My Jobs cannot work. `
          + 'Stop it (Ctrl-C in its terminal), then start the service again from here or with the copied command.',
          'Copy Restart Command',
        );
        if (choice) await vscode.commands.executeCommand('clusterWatcher.copyServiceCommand');
      } else {
        vscode.window.showInformationMessage('Cluster Watcher attached to the existing local service.');
      }
      this.publish({ state: 'attached', owned: false, pid: undefined, startedAt: undefined, activity: undefined, error: undefined });
      await this.refresh();
      return;
    }
    if (this.starting) {
      vscode.window.showInformationMessage('Cluster Watcher is already starting in tmux.');
      return;
    }
    const configured = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get('executable', 'cluster-watcher');
    const executable = await this.manager.ensureAvailable(configured);
    await this.loadTunnels(executable);
    const settings = configuration();
    await validateExecutable(settings.executable);
    await validatePersistentServiceSupport(settings);
    this.starting = true;
    const sessionName = serviceSessionName(settings.backendUrl);
    this.publish({
      state: 'starting', owned: false, pid: undefined, startedAt: undefined,
      activity: 'Starting a persistent tmux service…', error: undefined, recentLines: [],
    });
    try {
      const session = await startOrRecoverServiceSession(
        sessionName, persistentServiceCommand(settings),
        () => this.client.isClusterWatcherService(),
        async () => {
          const choice = await vscode.window.showWarningMessage(
            `The tmux session ${sessionName} exists, but ${settings.backendUrl} is not responding. `
            + 'Restarting will terminate that session and any process inside it.',
            { modal: true }, 'Restart Stale Session',
          );
          return choice === 'Restart Stale Session';
        },
      );
      if (session.outcome === 'cancelled') {
        this.publish({ state: 'error', activity: undefined, error: session.error.message });
        return;
      }
      if (session.outcome === 'attached') {
        this.publish({ state: 'attached', owned: false, activity: undefined, error: undefined });
        await this.refresh();
        return;
      }
      this.startedSessionName = sessionName;
      await this.waitUntilReady(sessionName, generation);
      if (this.disposed || generation !== this.loginGeneration) return;
      // The CLI skips already-open masters, so login can begin before the
      // potentially slow first server/session inventory has finished.
      await this.login(undefined, false);
    } catch (error) {
      if (this.disposed || generation !== this.loginGeneration) return;
      this.publish({ state: 'error', activity: undefined, error: error.message });
      throw error;
    } finally {
      this.starting = false;
    }
  }

  /** Wait for the tmux service to bind, or report an early exit. */
  async waitUntilReady(sessionName, generation = this.loginGeneration) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !this.disposed && generation === this.loginGeneration) {
      const ready = await this.client.isClusterWatcherService();
      if (this.disposed || generation !== this.loginGeneration) return;
      if (ready) {
        this.publish({ state: 'attached', owned: false, activity: undefined, error: undefined });
        void this.refresh().catch(reportError);
        return;
      }
      if (!await hasServiceSession(sessionName)) {
        throw new Error(`The tmux service exited before it became reachable. Run cluster-watcher serve in a terminal to inspect its startup error.`);
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, deadline - Date.now())));
    }
    if (!this.disposed && generation === this.loginGeneration) throw new Error(`The tmux service did not become reachable within 30 seconds. Inspect it with: tmux attach -t ${sessionName}`);
  }

  async stop() {
    if (this.tunnelManager?.active) { this.disconnectTunnel(); return; }
    if (!['running', 'attached'].includes(this.lifecycle.state)) {
      vscode.window.showInformationMessage('The Cluster Watcher service is not running.');
      return;
    }
    if (!this.startedSessionName) {
      const choice = await vscode.window.showWarningMessage(
        'Stop the existing Cluster Watcher service? Other dashboards and clients using it will be disconnected.',
        { modal: true },
        'Stop service',
      );
      if (choice !== 'Stop service') return;
    }
    this.publish({ state: 'stopping', activity: 'Stopping the service…', error: undefined });
    this.cancelLogin();
    try {
      await this.client.post('/api/v1/shutdown', {}, 5000);
    } catch (error) {
      this.publish({ state: 'attached', activity: undefined, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    this.startedSessionName = undefined;
    this.publish({ state: 'offline', owned: false, pid: undefined, startedAt: undefined, activity: undefined, error: undefined });
    vscode.window.showInformationMessage('Cluster Watcher service stopped.');
    await this.refresh();
  }

  /** Stop only a tmux service started by this extension host before replacing its executable. */
  async stopForBackendChange() {
    if (this.tunnelManager?.active) return;
    if (!this.startedSessionName || !['running', 'attached'].includes(this.lifecycle.state)) return;
    this.cancelLogin();
    await this.client.post('/api/v1/shutdown', {}, 5000);
    this.startedSessionName = undefined;
    this.publish({ state: 'offline', owned: false, pid: undefined, startedAt: undefined, activity: undefined });
  }

  /** Re-open one or all closed sessions through the same background secret protocol. */
  async login(machine, includeCredentialGroup = false) {
    const generation = this.loginGeneration;
    if (this.tunnelManager?.active) {
      vscode.window.showInformationMessage('SSH sessions for a tunneled service are managed on the remote host. Connect there to log in to its clusters.');
      return;
    }
    if (this.loginProcess) {
      vscode.window.showInformationMessage('A Cluster Watcher login is already in progress.');
      return;
    }
    const configured = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get('executable', 'cluster-watcher');
    await this.manager.ensureAvailable(configured);
    const settings = configuration();
    await validateExecutable(settings.executable);
    await validateBackgroundCredentialSupport(settings);
    if (this.disposed || generation !== this.loginGeneration) return;
    const cancellation = new vscode.CancellationTokenSource();
    this.credentialCancellation = cancellation;
    this.publish({
      activity: machine
        ? `Logging in to ${machine}${includeCredentialGroup ? ' and its credential group' : ''}…`
        : 'Logging in to closed SSH sessions…',
      error: undefined,
    });
    const login = new BackgroundCliProcess(
      settings.executable,
      cliArguments(settings, backgroundLoginArguments(
        settings, typeof machine === 'string' ? machine : undefined, Boolean(includeCredentialGroup),
      )),
      {
        onCredential: (request) => this.requestCredential(request, generation, cancellation.token),
        onOutput: (line, recentLines) => { if (generation === this.loginGeneration) this.processOutput(line, recentLines); },
        onProtocolError: (error) => { if (generation === this.loginGeneration) this.publish({ error: error.message }); },
      },
    );
    this.loginProcess = login;
    login.start();
    const result = await login.completion;
    cancellation.dispose();
    if (this.credentialCancellation === cancellation) this.credentialCancellation = undefined;
    if (this.loginProcess === login) this.loginProcess = undefined;
    if (this.disposed || generation !== this.loginGeneration) return;
    const diagnostic = result.error?.message
      || [...result.recentLines].reverse().find((line) => line.stream === 'stderr')?.text;
    this.publish({ activity: undefined, ...(result.code && result.code !== 130 ? { error: diagnostic || `Login exited with status ${result.code}` } : {}) });
    if (result.code === 0 && result.recentLines.some((line) => line.stream === 'stdout' && line.text.endsWith('session open'))) {
      vscode.window.showInformationMessage('Cluster Watcher SSH sessions are open.');
    }
    else if (result.code === 130) vscode.window.showInformationMessage('Cluster Watcher login was cancelled.');
    else vscode.window.showErrorMessage(`Cluster Watcher login failed: ${diagnostic || `exit status ${result.code}`}`);
    await this.refresh();
  }

  /** Inspect service reachability and SSH masters without opening new sessions. */
  async refreshStatus() {
    const generation = this.endpointGeneration;
    const checkedAt = Date.now();
    const [serviceResult, inventoryResult] = await Promise.allSettled([
      this.client.serviceInfo(),
      this.client.sessionInfo(),
    ]);
    if (generation !== this.endpointGeneration) return { outcome: 'superseded', checkedAt };
    const health = serviceHealth(serviceResult, inventoryResult, this.lifecycle.state, this.healthTimeouts);
    this.healthTimeouts = health.timeouts;
    if (health.holdPrevious) {
      this.publish({ activity: 'Service check timed out; retrying…', error: undefined });
      return { outcome: 'degraded', checkedAt };
    }
    const reachable = health.reachable;
    this.onAvailabilityChange(reachable);
    const serviceInfo = reachable && serviceResult.value && typeof serviceResult.value === 'object'
      ? serviceResult.value : {};
    const inspection = inspectionState(reachable, inventoryResult);
    this.sessions = inspection.sessions;
    this.sessionsError = inspection.error;
    if (reachable) {
      this.publish({
        state: 'attached', owned: false,
        pid: serviceInfo.pid ?? this.lifecycle.pid,
        startedAt: serviceInfo.started_at ?? this.lifecycle.startedAt,
        activity: this.loginProcess ? this.lifecycle.activity : undefined, error: undefined,
      });
    } else if (!this.starting && this.lifecycle.state !== 'error') {
      this.publish({ state: 'offline', owned: false, pid: undefined, startedAt: undefined, activity: undefined });
    } else {
      this.provider.updateServer(this.lifecycle, this.sessions, this.sessionsError, checkedAt);
    }
    return { outcome: 'updated', checkedAt };
  }

  /** Cancel visible and queued prompts, including login still awaiting validation. */
  cancelLogin() {
    this.loginGeneration += 1;
    this.credentialCancellation?.cancel();
    this.loginProcess?.stop();
    this.loginProcess = undefined;
  }

  dispose() {
    this.disposed = true;
    this.cancelLogin();
    this.tunnelManager?.dispose();
  }

  /** Read tunnel choices from the selected local configuration. */
  async loadTunnels(resolvedExecutable) {
    const configured = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get('executable', 'cluster-watcher');
    const executable = resolvedExecutable || await this.manager.ensureAvailable(configured);
    const result = await runCli({ ...configuration(), executable }, ['tunnels', '--json']);
    if (result.code !== 0) {
      if (/configuration file not found/i.test(result.stderr)) {
        this.tunnels = [];
        this.publish();
        return;
      }
      if (/invalid choice.*tunnels|unrecognized arguments.*tunnels/i.test(result.stderr)) {
        throw new Error('The installed Cluster Watcher backend does not support tunnels. Update it to match this extension.');
      }
      throw new Error(result.stderr.trim() || 'Could not load tunnel profiles');
    }
    const data = JSON.parse(result.stdout);
    if (data.schema_version !== 1 || !Array.isArray(data.tunnels)) throw new Error('The backend returned unsupported tunnel profiles');
    this.tunnels = data.tunnels;
    if (this.tunnelManager?.active && !this.tunnels.some((entry) => entry.name === this.tunnelManager.active.name)) {
      this.disconnectTunnel();
    }
    this.publish();
  }

  /** Connect to one remote service, or return to the local endpoint. */
  async toggleTunnel(name) {
    if (this.tunnelManager?.active?.name === name) { this.disconnectTunnel(); return; }
    if (this.tunnelManager?.active || this.connectingTunnel) throw new Error('Turn off the current tunnel before opening another.');
    const profile = this.tunnels.find((entry) => entry.name === name);
    if (!profile) throw new Error(`Unknown tunnel ${name}`);
    this.cancelLogin();
    this.connectingTunnel = name;
    this.publish({ state: 'starting', activity: `Connecting to tunnel ${name}…`, error: undefined });
    try {
      await this.tunnelManager.connect(profile);
      this.endpointGeneration += 1;
      this.onEndpointChange();
      this.connectingTunnel = undefined;
      this.publish({ state: 'attached', activity: undefined, error: undefined,
        pid: undefined, startedAt: undefined });
      await this.refresh();
    } catch (error) {
      this.connectingTunnel = undefined;
      this.publish({ state: 'offline', activity: undefined, error: error.message });
      void this.refresh().catch(reportError);
      throw error;
    }
  }

  /** Close only the local SSH forward, leaving the remote tmux server running. */
  disconnectTunnel(error) {
    if (!this.tunnelManager?.active) return;
    this.tunnelManager.disconnect();
    this.endpointGeneration += 1;
    this.onEndpointChange();
    this.publish({ state: 'offline', activity: undefined, error: error?.message,
      pid: undefined, startedAt: undefined });
    void this.refresh().catch(reportError);
  }

  /** Restore the local endpoint after an SSH process ends unexpectedly. */
  tunnelLost(error) {
    this.endpointGeneration += 1;
    this.onEndpointChange();
    this.publish({ state: 'offline', activity: undefined, error: error.message,
      pid: undefined, startedAt: undefined });
    vscode.window.showWarningMessage(error.message);
    void this.refresh().catch(reportError);
  }
}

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
  constructor(kind) {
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
      if (this.view === view) this.view = undefined;
      this.sessionDialogOpen = false;
    });
    // Freshness is rendered below the native heading, not beside its title.
    this.view.description = undefined;
    // Command URIs stay disabled: buttons post a message and receive() enforces WEBVIEW_COMMANDS.
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((message) => this.receive(message));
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
      vscode.window.showInformationMessage(`No visible ${String(message.group || '').toLowerCase()} jobs on ${String(message.cluster || 'this cluster')} are in My Jobs. Check Archive if you moved them there.`);
    } else if (message?.type === 'missingPartition' && this.kind === 'status') {
      const target = message.partition ? `Partition ${message.partition} on ${message.cluster}` : `Cluster ${message.cluster}`;
      vscode.window.showInformationMessage(`${target} is unavailable in Cluster Status.`);
    }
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
    if (this.kind !== 'status' || !this.view || this.sessionDialogOpen) return;
    if (this.loadingState || (!this.hasSuccessfulData && !this.errorState)) {
      this.view.webview.html = renderLoading(this.title(), this.freshness(), !this.loadingState, this.server);
    } else if (this.errorState?.kind === 'offline') {
      this.view.webview.html = renderWelcome(this.title(), this.errorState.detail, this.freshness(), this.server);
    } else this.render();
  }

  /** Clear data associated with the previous service before loading another. */
  resetEndpoint() {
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
    if (this.view && !this.sessionDialogOpen) this.view.webview.html = renderLoading(this.title(), this.freshness(), false, this.server);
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
    if (!this.view || !this.payload || this.sessionDialogOpen) return;
    this.showingData = true;
    const server = this.errorState?.kind === 'refresh'
      ? { ...this.server, refreshError: this.errorState.detail } : this.server;
    this.view.webview.html = renderStatus(this.payload, this.disclosures, this.freshness(), server);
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
    if (!this.view || this.sessionDialogOpen) return;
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

  /** Focus My Jobs and reveal one cluster inside an active section. */
  async revealGroup(group, cluster) {
    if (!['RUNNING', 'PENDING', 'DEPENDING'].includes(group) || typeof cluster !== 'string' || !cluster) return;
    this.pendingGroup = { group, cluster };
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
  }

  /** Prevent transitions on one service from being compared with another. */
  resetEndpoint() {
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
    for (const transition of finished) {
      if (shouldNotify(settings.notifications, transition, cancelling)) void this.notify(transition);
    }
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

  async notify(transition) {
    const { job, group } = transition;
    const message = notificationMessage(transition);
    const show = isFailureGroup(group)
      ? vscode.window.showWarningMessage
      : vscode.window.showInformationMessage;
    const choice = await show(message, 'Open .out', 'Open .err');
    if (choice) {
      await vscode.commands.executeCommand('clusterWatcher.openLog', job.cluster, String(job.job_id || job.id), choice === 'Open .out' ? 'out' : 'err');
    }
  }

  dispose() {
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
  const statusProvider = new SidebarProvider('status');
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
    vscode.commands.registerCommand('clusterWatcher.showJobsGroup', (group, cluster) => jobsProvider.revealGroup(group, cluster).catch(reportError)),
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

module.exports = { activate, deactivate, SidebarProvider, ServiceController };

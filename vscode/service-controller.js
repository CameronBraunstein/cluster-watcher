'use strict';

/** Shared service/session lifecycle for VS Code and the Electron desktop host. */
const { BackgroundCliProcess } = require('./background');
const { hasServiceSession, serviceSessionName, startOrRecoverServiceSession } = require('./tmux');
const { backgroundLoginArguments, cliArguments, jobsApiDisabled, inspectionState, serviceHealth,
  persistentServiceCommand, runCli, validateBackgroundCredentialSupport, validateExecutable,
  validatePersistentServiceSupport } = require('./service');
const CONFIGURATION_SECTION = 'clusterWatcher';

/** Bind host dialogs/settings without importing VS Code into the shared controller.
 * The host supplies window prompts, commands, settings, and cancellation tokens.
 */
function createServiceController(vscode, configuration, reportError) {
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

return ServiceController;
}

module.exports = { createServiceController };

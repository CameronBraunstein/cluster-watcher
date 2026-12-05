'use strict';

/** SSH forwards to remote loopback services, with optional remote tmux startup. */

const { execFile, spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const { shellQuote } = require('./service');

/** Check validated CLI data again before passing it to OpenSSH. */
function validateTunnel(profile) {
  if (!profile || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(profile.name || '')
      || !profile.host || profile.host.startsWith('-') || /[\s@\0]/.test(profile.host)
      || !/^[A-Za-z0-9_.-]+$/.test(profile.username || '')
      || ![profile.port, profile.remote_port].every((port) => Number.isInteger(port) && port > 0 && port <= 65535)) {
    throw new Error('Invalid Cluster Watcher tunnel profile');
  }
  return profile;
}

/** Build a literal OpenSSH argv; no credential or remote command enters a shell locally. */
function sshArguments(profile) {
  validateTunnel(profile);
  const identity = profile.identity_file?.startsWith('~/')
    ? `${os.homedir()}/${profile.identity_file.slice(2)}` : profile.identity_file;
  return [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3', '-p', String(profile.port),
    ...(identity ? ['-i', identity] : []),
  ];
}

/** Quote the remote service invocation for SSH's remote POSIX shell. */
function remoteStartCommand(profile) {
  validateTunnel(profile);
  const session = `cluster-watcher-tunnel-${profile.remote_port}`;
  const discovery = profile.executable ? '' : 'if [ -n "${XDG_BIN_HOME:-}" ] && [ -x "$XDG_BIN_HOME/cluster-watcher" ]; then '
    + 'cw_executable="$XDG_BIN_HOME/cluster-watcher"; '
    + 'elif [ -x "$HOME/.local/bin/cluster-watcher" ]; then '
    + 'cw_executable="$HOME/.local/bin/cluster-watcher"; '
    + 'elif command -v cluster-watcher >/dev/null 2>&1; then '
    + 'cw_executable="$(command -v cluster-watcher)"; '
    + 'else echo "Cluster Watcher executable not found on remote host; set tunnel.executable" >&2; exit 127; fi; ';
  const executable = profile.executable ? shellQuote(profile.executable, 'linux') : '"$cw_executable"';
  const command = [...(profile.config_path ? ['--config', profile.config_path] : []),
    'serve', '--host', '127.0.0.1', '--port', String(profile.remote_port),
    '--jobs-api', '--no-browser', '--skip-login'];
  return discovery + `tmux has-session -t ${shellQuote(`=${session}`, 'linux')} 2>/dev/null || `
    + `tmux new-session -d -s ${shellQuote(session, 'linux')} -- ${executable} ${command.map((arg) => shellQuote(arg, 'linux')).join(' ')}`;
}

/** Reserve a local loopback port for the SSH listener. */
function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

/** Probe the local listener without depending on service HTTP readiness. */
function forwardListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

/** Run one short SSH command and include bounded diagnostics on failure. */
function remoteExec(profile, command) {
  return new Promise((resolve, reject) => {
    execFile('ssh', [...sshArguments(profile), `${profile.username}@${profile.host}`, command],
      { timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true }, (error, _stdout, stderr) => {
        if (error) reject(new Error(`Could not start the remote Cluster Watcher service: ${String(stderr || error.message).trim()}`));
        else resolve();
      });
  });
}

/** Own exactly one local forward; disconnect leaves remote tmux untouched. */
class TunnelManager {
  constructor(fetchImpl = globalThis.fetch, onDisconnect = () => {}, transport = {}) {
    this.fetch = fetchImpl;
    this.onDisconnect = onDisconnect;
    this.allocatePort = transport.allocatePort || availablePort;
    this.startForward = transport.startForward || spawn;
    this.executeRemote = transport.executeRemote || remoteExec;
    this.forwardListening = transport.forwardListening || forwardListening;
    this.active = undefined;
    this.connecting = false;
  }

  async serviceReady(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await this.fetch(`${url}api/v1/service`, { signal: controller.signal });
      const payload = await response.json();
      return response.ok && payload?.schema_version ? payload : false;
    } catch (_error) { return false; }
    finally { clearTimeout(timer); }
  }

  /** Check capability without waiting for a full first job collection.
   * Older servers lack capability metadata. A slow legacy probe leaves the
   * connection open so normal sidebar polling can show loading and retry.
   */
  async requireJobsApi(url, service = {}) {
    const disabled = 'The remote service was started without --jobs-api. Restart it there with --jobs-api, then reconnect this tunnel.';
    if (service.jobs_api_enabled === false) throw new Error(disabled);
    if (service.jobs_api_enabled === true) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    let response;
    try {
      response = await this.fetch(`${url}api/v1/jobs`, { signal: controller.signal });
      if (response.status === 404) {
        throw new Error(disabled);
      }
      if (!response.ok && response.status !== 503) {
        throw new Error(`The remote jobs API returned HTTP ${response.status} (/api/v1/jobs).`);
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') return;
      throw new Error(`SSH connected, but checking the remote jobs API failed: ${error.message}`);
    } finally {
      clearTimeout(timer);
      await response?.body?.cancel().catch(() => {});
    }
  }

  async connect(profile) {
    validateTunnel(profile);
    if (this.active || this.connecting) throw new Error('Turn off the active tunnel before opening another.');
    this.connecting = true;
    let child;
    try {
      const port = await this.allocatePort();
      const url = `http://127.0.0.1:${port}/`;
      const args = [...sshArguments(profile), '-o', 'ExitOnForwardFailure=yes', '-N',
        '-L', `127.0.0.1:${port}:127.0.0.1:${profile.remote_port}`,
        `${profile.username}@${profile.host}`];
      child = this.startForward('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let failure;
      let diagnostic = '';
      child.on('error', (error) => { failure = error; });
      child.stderr.on('data', (data) => { diagnostic = (diagnostic + String(data)).slice(-2048); });
      child.on('exit', () => {
        if (this.active?.process === child) {
          this.active = undefined;
          this.onDisconnect(new Error(`SSH tunnel ${profile.name} closed: ${diagnostic.trim() || 'connection ended'}`));
        }
      });
      const deadline = Date.now() + 15000;
      let listening = false;
      while (Date.now() < deadline) {
        if (failure || child.exitCode !== null || child.signalCode !== null) throw new Error(diagnostic.trim() || failure?.message || 'SSH exited before forwarding opened');
        listening = await this.forwardListening(port);
        if (listening) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!listening) throw new Error(diagnostic.trim() || `SSH tunnel ${profile.name} did not open within 15 seconds`);
      if (!await this.serviceReady(url)) await this.executeRemote(profile, remoteStartCommand(profile));
      const readyDeadline = Date.now() + 30000;
      while (Date.now() < readyDeadline) {
        if (failure || child.exitCode !== null || child.signalCode !== null) throw new Error(diagnostic.trim() || 'SSH tunnel closed while starting the service');
        const service = await this.serviceReady(url);
        if (service) {
          await this.requireJobsApi(url, service);
          if (failure || child.exitCode !== null || child.signalCode !== null) {
            throw new Error(diagnostic.trim() || 'SSH tunnel closed before the service became ready');
          }
          this.active = { name: profile.name, url, process: child };
          return this.active;
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      throw new Error(`The remote service on ${profile.host}:${profile.remote_port} did not become ready. Check tmux session cluster-watcher-tunnel-${profile.remote_port} there.`);
    } catch (error) {
      child?.kill();
      throw error;
    } finally { this.connecting = false; }
  }

  disconnect() {
    const active = this.active;
    this.active = undefined;
    active?.process.kill();
    return Boolean(active);
  }

  dispose() { this.disconnect(); }
}

module.exports = { TunnelManager, remoteStartCommand, sshArguments, validateTunnel };

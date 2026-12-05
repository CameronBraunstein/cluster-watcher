'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TunnelManager, remoteStartCommand, sshArguments, validateTunnel } = require('../tunnels');

const profile = { name: 'lab', host: 'login.example.org', username: 'alice',
  port: 2222, remote_port: 9090, executable: '/opt/cluster-watcher',
  config_path: '/home/alice/clusters.toml' };

test('tunnel SSH uses noninteractive authentication and a loopback remote service', () => {
  assert.deepEqual(sshArguments(profile).slice(0, 4), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']);
  assert.match(remoteStartCommand(profile), /tmux new-session -d -s 'cluster-watcher-tunnel-9090'/);
  assert.match(remoteStartCommand(profile), /'serve' '--host' '127\.0\.0\.1' '--port' '9090'/);
  assert.match(remoteStartCommand(profile), /'--jobs-api' '--no-browser' '--skip-login'/);
  assert.match(remoteStartCommand(profile), /'--config' '\/home\/alice\/clusters\.toml'/);
});

test('omitted tunnel executable finds a source install outside the remote PATH', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cluster-watcher-tunnel-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const shellBin = path.join(root, 'shell-bin');
  const sourceBin = path.join(root, 'source-bin');
  await fs.mkdir(shellBin);
  await fs.mkdir(sourceBin);
  const trace = path.join(root, 'tmux-args');
  const tmux = path.join(shellBin, 'tmux');
  const executable = path.join(sourceBin, 'cluster-watcher');
  await fs.writeFile(tmux, '#!/bin/sh\nif [ "$1" = "has-session" ]; then exit 1; fi\nprintf "%s\\n" "$@" > "$TRACE_FILE"\n');
  await fs.writeFile(executable, '#!/bin/sh\nexit 0\n');
  await fs.chmod(tmux, 0o755);
  await fs.chmod(executable, 0o755);
  const command = remoteStartCommand({ ...profile, executable: null, config_path: null });
  const result = spawnSync('/bin/sh', ['-c', command], {
    env: { ...process.env, HOME: root, XDG_BIN_HOME: sourceBin, PATH: `${shellBin}:/usr/bin:/bin`, TRACE_FILE: trace },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(await fs.readFile(trace, 'utf8'), new RegExp(executable));
});

test('a malformed tunnel cannot inject local SSH options', () => {
  assert.throws(() => validateTunnel({ ...profile, host: '-oProxyCommand=bad' }));
  assert.throws(() => validateTunnel({ ...profile, username: 'alice;bad' }));
  assert.throws(() => validateTunnel({ ...profile, remote_port: 0 }));
});

test('a tunnel starts a missing remote service and closes only its local forward', async () => {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { child.killed = true; };
  const starts = [];
  let probes = 0;
  const manager = new TunnelManager(undefined, () => assert.fail('planned disconnect was reported as failure'), {
    allocatePort: async () => 49100,
    forwardListening: async () => true,
    startForward(command, args) { starts.push({ command, args }); return child; },
    async executeRemote(selected, command) { starts.push({ selected, command }); },
  });
  manager.serviceReady = async () => ++probes > 1;
  manager.requireJobsApi = async () => {};
  const active = await manager.connect(profile);
  assert.equal(active.url, 'http://127.0.0.1:49100/');
  assert.match(starts[0].args.join(' '), /-L 127\.0\.0\.1:49100:127\.0\.0\.1:9090/);
  assert.match(starts[1].command, /tmux new-session/);
  assert.equal(manager.disconnect(), true);
  assert.equal(child.killed, true);
  assert.equal(manager.active, undefined);
});

test('an unexpected SSH exit clears the active tunnel', async () => {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {};
  const losses = [];
  const manager = new TunnelManager(undefined, (error) => losses.push(error.message), {
    allocatePort: async () => 49100,
    forwardListening: async () => true,
    startForward: () => child,
  });
  manager.serviceReady = async () => true;
  manager.requireJobsApi = async () => {};
  await manager.connect(profile);
  child.stderr.emit('data', 'connection lost');
  child.emit('exit', 255);
  assert.equal(manager.active, undefined);
  assert.match(losses[0], /connection lost/);
});

test('a remote server without the jobs API is rejected before activation', async () => {
  const manager = new TunnelManager(async () => ({ status: 404 }));
  await assert.rejects(manager.requireJobsApi('http://127.0.0.1:49100/'), /without --jobs-api/);
});

test('service capability metadata avoids a full jobs request', async () => {
  const manager = new TunnelManager(async () => { assert.fail('must not fetch full jobs'); });
  await manager.requireJobsApi('http://127.0.0.1:49100/', { jobs_api_enabled: true });
  await assert.rejects(manager.requireJobsApi('http://127.0.0.1:49100/', { jobs_api_enabled: false }), /without --jobs-api/);
});

test('a slow legacy jobs probe keeps the SSH tunnel open for sidebar polling', async () => {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { child.killed = true; };
  const manager = new TunnelManager(async () => {
    throw new DOMException('This operation was aborted', 'AbortError');
  }, () => {}, {
    allocatePort: async () => 49100,
    forwardListening: async () => true,
    startForward: () => child,
  });
  manager.serviceReady = async () => ({ schema_version: '1.0' });
  const active = await manager.connect(profile);
  assert.equal(active.name, profile.name);
  assert.equal(child.killed, undefined);
  manager.disconnect();
});

test('legacy jobs loading is accepted while real HTTP failures are explained', async () => {
  let cancelled = 0;
  const manager = new TunnelManager(async () => ({
    status: 503, ok: false, body: { cancel: async () => { cancelled += 1; } },
  }));
  await manager.requireJobsApi('http://127.0.0.1:49100/');
  assert.equal(cancelled, 1);
  manager.fetch = async () => ({ status: 500, ok: false });
  await assert.rejects(manager.requireJobsApi('http://127.0.0.1:49100/'), /SSH connected.*HTTP 500.*api\/v1\/jobs/);
});

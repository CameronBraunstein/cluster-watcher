'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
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

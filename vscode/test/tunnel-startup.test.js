'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const { renderStatus } = require('../renderers');

test('tunnel loading resolves the local backend before publishing both service toggles', async () => {
  const calls = [];
  const tunnel = { name: 'workstation', host: 'wks-24-0306', username: 'alice', port: 22, remote_port: 8080 };
  const originalLoad = Module._load;
  let ServiceController;
  try {
    Module._load = function load(request, parent, isMain) {
      if (request === 'vscode') return { workspace: { getConfiguration: () => ({
        get: (key, fallback) => key === 'executable' ? '/missing/remote/cluster-watcher' : fallback,
      }) } };
      const actual = originalLoad.call(this, request, parent, isMain);
      if (request === './service' && parent.filename.endsWith('/service-controller.js')) {
        return { ...actual, runCli: async (settings, args) => {
          calls.push('cli');
          assert.equal(settings.executable, '/local/bin/cluster-watcher');
          assert.deepEqual(args, ['tunnels', '--json']);
          return { code: 0, stdout: JSON.stringify({ schema_version: 1, tunnels: [tunnel] }) };
        } };
      }
      return actual;
    };
    ({ ServiceController } = require('../extension'));
  } finally { Module._load = originalLoad; }
  let service;
  const controller = new ServiceController({}, () => {}, {
    ensureAvailable: async () => { calls.push('resolve'); return '/local/bin/cluster-watcher'; },
  }, { updateServer: (state) => { service = state; } });
  await controller.loadTunnels();
  assert.deepEqual(calls, ['resolve', 'cli']);
  const html = renderStatus({ clusters: [] }, {}, {}, { service });
  assert.match(html, /local server/);
  assert.match(html, /Tunnel to wks-24-0306/);
});

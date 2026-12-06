'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  ServiceResponseError, backgroundLoginArguments, cliArguments, cliCommand,
  cliTerminalOptions, configFileExists, inspectionState, jobsApiDisabled, persistentServiceCommand, responseError, serviceArguments, serviceCommand, serviceHealth,
  shellQuote, validateBackgroundCredentialSupport, validateExecutable, validatePersistentServiceSupport,
} = require('../service');
const manifest = require('../package.json');

test('transient service timeouts retain the attached view, but hard failures do not', () => {
  const timeout = { status: 'rejected', reason: new Error('Cluster Watcher service request timed out (/api/v1/service)') };
  const failedInventory = { status: 'rejected', reason: new Error('session request timed out') };
  assert.deepEqual(serviceHealth(timeout, failedInventory, 'attached', 0),
    { reachable: false, holdPrevious: true, timeouts: 1 });
  assert.deepEqual(serviceHealth(timeout, failedInventory, 'attached', 1),
    { reachable: false, holdPrevious: true, timeouts: 2 });
  assert.deepEqual(serviceHealth(timeout, failedInventory, 'attached', 2),
    { reachable: false, holdPrevious: false, timeouts: 3 });
  assert.deepEqual(serviceHealth(timeout, { status: 'fulfilled', value: {} }, 'attached', 2),
    { reachable: true, holdPrevious: false, timeouts: 0 });
  assert.deepEqual(serviceHealth({ status: 'rejected', reason: new Error('connect ECONNREFUSED') }, failedInventory, 'attached', 0),
    { reachable: false, holdPrevious: false, timeouts: 0 });
});

test('service command enables jobs API and preserves paths containing spaces', () => {
  const command = serviceCommand({
    executable: '/opt/Cluster Watcher/cluster-watcher',
    configPath: '/home/alice/My Clusters.toml',
    backendUrl: 'http://127.0.0.1:8123/',
    sshTimeoutSeconds: 20,
    refreshSeconds: 30,
  });

  assert.match(command, /^'\/opt\/Cluster Watcher\/cluster-watcher'/);
  assert.match(command, /'--config' '\/home\/alice\/My Clusters.toml'/);
  assert.match(command, /'--host' '127.0.0.1' '--port' '8123'/);
  assert.match(command, /'--jobs-api' '--no-browser'$/);
  assert.deepEqual(serviceArguments({
    executable: 'ignored', configPath: '', backendUrl: 'http://127.0.0.1:8123/',
    sshTimeoutSeconds: 20, refreshSeconds: 30,
  }), [
    'serve', '--host', '127.0.0.1', '--port', '8123', '--timeout', '20',
    '--refresh', '30', '--jobs-api', '--no-browser',
  ]);
});

test('persistent service starts without SSH prompts while retaining the jobs API', () => {
  const command = persistentServiceCommand({
    executable: '/opt/Cluster Watcher/cluster-watcher',
    configPath: '/home/alice/My Clusters.toml',
    backendUrl: 'http://127.0.0.1:8123/',
    sshTimeoutSeconds: 20,
    refreshSeconds: 30,
  });
  assert.match(command, /'--jobs-api' '--no-browser' '--skip-login'$/);
  assert.match(command, /'--config' '\/home\/alice\/My Clusters.toml'/);
  assert.doesNotMatch(command, /credential-stdin-json/);
});

test('service command refuses a non-loopback or TLS endpoint', () => {
  const settings = {
    executable: 'cluster-watcher', configPath: '', sshTimeoutSeconds: 15, refreshSeconds: 15,
  };
  assert.throws(() => serviceCommand({ ...settings, backendUrl: 'http://dashboard.example:8080/' }), /loopback/);
  assert.throws(() => serviceCommand({ ...settings, backendUrl: 'https://127.0.0.1:8080/' }), /loopback/);
});

test('setup visibility uses the selected TOML and never treats inspection errors as missing', async () => {
  const calls = [];
  const resolve = async () => { calls.push('resolve'); return '/default/clusters.toml'; };
  const file = { isFile: () => true };
  assert.equal(await configFileExists({ configPath: '/chosen/clusters.toml' }, resolve, async (path) => {
    calls.push(path);
    return file;
  }), true);
  assert.deepEqual(calls, ['/chosen/clusters.toml']);

  assert.equal(await configFileExists({ configPath: '' }, resolve, async (path) => {
    assert.equal(path, '/default/clusters.toml');
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  }), false);
  assert.deepEqual(calls, ['/chosen/clusters.toml', 'resolve']);
  await assert.rejects(
    configFileExists({ configPath: '/private/clusters.toml' }, resolve, async () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }),
    /denied/,
  );
  assert.equal(await configFileExists({ configPath: '/directory' }, resolve, async () => ({ isFile: () => false })), false);
});

test('background login opts into stdin credentials without a shell command', () => {
  const settings = {
    executable: 'cluster-watcher', configPath: '/home/alice/clusters.toml',
    backendUrl: 'http://127.0.0.1:8080/', sshTimeoutSeconds: 15, refreshSeconds: 15,
  };
  assert.deepEqual(backgroundLoginArguments(settings, 'cluster_a'), [
    'login', 'cluster_a', '--only', '--timeout', '15', '--credential-stdin-json',
  ]);
  assert.deepEqual(backgroundLoginArguments(settings, 'cluster_a', true), [
    'login', 'cluster_a', '--timeout', '15', '--credential-stdin-json',
  ]);
  assert.deepEqual(cliArguments(settings, backgroundLoginArguments(settings, 'cluster_a')).slice(0, 2), [
    '--config', '/home/alice/clusters.toml',
  ]);
});

test('background authentication rejects a legacy executable before login starts', async () => {
  const settings = { executable: '/opt/cluster-watcher', configPath: '' };
  await validateBackgroundCredentialSupport(settings, 5000, async () => ({
    code: 0,
    stdout: '{"schema_version":1,"capabilities":["credential-stdin-json"]}\n',
    stderr: '',
  }));
  await assert.rejects(
    validateBackgroundCredentialSupport(settings, 5000, async () => ({
      code: 2, stdout: '', stderr: 'error: invalid choice: capabilities',
    })),
    (error) => error.name === 'ExecutableValidationError'
      && error.message.includes('too old')
      && error.message.includes('./install.sh --from-source --add-to-path')
      && error.message.includes('Manage Backend Installation'),
  );
});

test('persistent startup checks both backend capabilities before opening tmux', async () => {
  const settings = { executable: '/opt/cluster-watcher', configPath: '' };
  await validatePersistentServiceSupport(settings, 5000, async () => ({
    code: 0,
    stdout: '{"schema_version":1,"capabilities":["credential-stdin-json","serve-skip-login"]}\n',
    stderr: '',
  }));
  await assert.rejects(
    validatePersistentServiceSupport(settings, 5000, async () => ({
      code: 0, stdout: '{"schema_version":1,"capabilities":["credential-stdin-json"]}', stderr: '',
    })),
    /too old for persistent tmux startup/,
  );
});

test('shell quoting cannot split a configured executable argument', () => {
  assert.equal(shellQuote("it's safe"), "'it'\\''s safe'");
  assert.equal(shellQuote("it's safe", 'win32'), "'it''s safe'");
});

test('extension runs beside the workspace so remote sessions remain reusable', () => {
  assert.deepEqual(manifest.extensionKind, ['workspace']);
  assert.equal(
    manifest.contributes.configuration.properties['clusterWatcher.executable'].default,
    'cluster-watcher',
  );
  const views = new Map(manifest.contributes.views.clusterWatcher.map((view) => [view.id, view]));
  assert.equal(views.size, 4);
  assert.deepEqual(manifest.contributes.views.clusterWatcher.map((view) => view.id), [
    'clusterWatcher.status', 'clusterWatcher.jobs',
    'clusterWatcher.statusOffline', 'clusterWatcher.jobsOffline',
  ]);
  for (const kind of ['jobs', 'status']) {
    assert.equal(views.get(`clusterWatcher.${kind}`).when, 'clusterWatcher.serviceAvailable');
    assert.deepEqual(
      { when: views.get(`clusterWatcher.${kind}Offline`).when, visibility: views.get(`clusterWatcher.${kind}Offline`).visibility },
      { when: '!clusterWatcher.serviceAvailable', visibility: 'collapsed' },
    );
  }
  // viewContainer/title is a proposed API that published extensions cannot use.
  assert.equal(manifest.contributes.menus['viewContainer/title'], undefined);
  assert.deepEqual(manifest.contributes.menus['view/title'], [
    { command: 'clusterWatcher.refreshJobs', when: 'view == clusterWatcher.jobs && !clusterWatcher.refreshingJobs', group: 'navigation@1' },
    { command: 'clusterWatcher.refreshJobsBusy', when: 'view == clusterWatcher.jobs && clusterWatcher.refreshingJobs', group: 'navigation@1' },
    { command: 'clusterWatcher.refreshStatus', when: 'view == clusterWatcher.status && !clusterWatcher.refreshingStatus', group: 'navigation@1' },
    { command: 'clusterWatcher.refreshStatusBusy', when: 'view == clusterWatcher.status && clusterWatcher.refreshingStatus', group: 'navigation@1' },
  ]);
  assert.deepEqual(manifest.contributes.menus.commandPalette, [
    { command: 'clusterWatcher.refreshJobsBusy', when: 'false' },
    { command: 'clusterWatcher.refreshStatusBusy', when: 'false' },
  ]);
  assert.match(manifest.contributes.menus['editor/title'][0].when, /cluster-watcher-log/);
  const commands = new Map(manifest.contributes.commands.map((command) => [command.command, command]));
  assert.ok(commands.has('clusterWatcher.runSetup'));
  assert.equal(commands.get('clusterWatcher.refresh').icon, '$(refresh)');
  assert.equal(commands.get('clusterWatcher.refreshJobs').icon, '$(refresh)');
  assert.equal(commands.get('clusterWatcher.refreshJobsBusy').icon, '$(sync~spin)');
  assert.equal(commands.get('clusterWatcher.refreshStatus').icon, '$(refresh)');
  assert.equal(commands.get('clusterWatcher.refreshStatusBusy').icon, '$(sync~spin)');
  assert.equal(commands.has('clusterWatcher.refreshServer'), false);
  assert.equal(commands.has('clusterWatcher.refreshServerBusy'), false);
  assert.equal(commands.get('clusterWatcher.startService').icon, '$(play)');
  assert.equal(commands.get('clusterWatcher.stopService').title, 'Cluster Watcher: Stop Service');
  const extensionSource = readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8')
    + readFileSync(path.join(__dirname, '..', 'service-controller.js'), 'utf8');
  assert.match(extensionSource, /this\.view\.description = undefined/);
  assert.match(extensionSource, /renderStatus\(this\.payload, this\.disclosures, this\.freshness\(\), server\)/);
  assert.doesNotMatch(extensionSource, /renderServerStatus|ServerSidebarProvider|clusterWatcher\.server/);
  assert.match(extensionSource, /new ClusterStatusStatePublisher\(statusProvider, offlineStatusProvider\)/);
  assert.match(extensionSource, /registerWebviewViewProvider\('clusterWatcher\.jobsOffline', offlineJobsProvider\)/);
  assert.match(extensionSource, /registerWebviewViewProvider\('clusterWatcher\.statusOffline', offlineStatusProvider\)/);
  assert.match(extensionSource, /setContext', 'clusterWatcher\.serviceAvailable', available/);
  assert.match(extensionSource, /view\.onDidDispose\(\(\) => \{\s*if \(this\.view === view\) this\.view = undefined;\s*this\.sessionDialogOpen = false;\s*\}\)/);
  assert.match(extensionSource, /coordinator\.refreshJobs\(\)/);
  assert.match(extensionSource, /coordinator\.refreshStatus\(\)/);
  assert.match(extensionSource, /Promise\.all\(\[coordinator\.refreshStatus\(\), coordinator\.refreshServer\(\)\]\)/);
  assert.match(extensionSource, /if \(!wasReachable && \['running', 'attached'\]\.includes\(this\.lifecycle\.state\)\) this\.onReachable\(\)/);
  assert.match(extensionSource, /statusStatePublisher,\s*\(\) => coordinator\.serviceReachable\(\), setServiceAvailable/);
  assert.match(extensionSource, /client\.post\('\/api\/v1\/shutdown', \{\}, 5000\)/);
  assert.match(extensionSource, /this\.client\.serviceInfo\(\)/);
  assert.match(extensionSource, /this\.client\.sessionInfo\(\)/);
  assert.doesNotMatch(extensionSource, /clusterWatcher\.viewSessions|sessionQuickPickItems/);
  assert.match(extensionSource, /message\?\.type === 'sessionsDialog'/);
  assert.match(extensionSource, /if \(!message\.open\) this\.renderCurrent\(\)/);
  assert.doesNotMatch(extensionSource, /copySessions/);
  assert.doesNotMatch(extensionSource, /runCli\(settings, \['sessions'/);
  assert.match(extensionSource, /serviceInfo\.started_at/);
  assert.match(extensionSource, /Other dashboards and clients using it will be disconnected/);
  assert.match(extensionSource, /await startOrRecoverServiceSession\(/);
  assert.match(extensionSource, /await this\.login\(undefined, false\)/);
  assert.match(extensionSource, /this\.disposed = true;\s*this\.cancelLogin\(\);\s*this\.tunnelManager\?\.dispose\(\);\s*}/);
  assert.match(extensionSource, /await validatePersistentServiceSupport\(settings\);/);
  assert.match(extensionSource, /await validateBackgroundCredentialSupport\(settings\);/);
});

test('offline service suppresses redundant SSH session fetch errors', () => {
  const failed = { status: 'rejected', reason: new Error('fetch failed') };
  assert.deepEqual(inspectionState(false, failed), { sessions: undefined, error: undefined });
  assert.equal(inspectionState(true, failed).error, 'fetch failed');
  const inventory = { machines: [{ name: 'alpha' }] };
  assert.deepEqual(
    inspectionState(true, { status: 'fulfilled', value: inventory }),
    { sessions: inventory, error: undefined },
  );
});

test('executable validation accepts a program and explains a missing setting', async () => {
  await validateExecutable(process.execPath);
  await assert.rejects(
    validateExecutable('/definitely/missing/cluster-watcher'),
    (error) => error.name === 'ExecutableValidationError'
      && error.message.includes('clusterWatcher.executable')
      && error.message.includes('settings.json'),
  );
});

test('the original project icon carries its CC0 notice', () => {
  const notice = readFileSync(path.join(__dirname, '..', 'media', 'LICENSE.txt'), 'utf8');
  assert.match(notice, /SPDX-License-Identifier: CC0-1\.0/);
  assert.match(notice, /cluster-watcher\.svg/);
});

test('CLI helper commands reuse the configured executable and config path', () => {
  const settings = { executable: 'cluster-watcher', configPath: '/home/a b/clusters.toml' };
  assert.equal(cliCommand(settings, ['setup']), "'cluster-watcher' '--config' '/home/a b/clusters.toml' 'setup'");
  assert.equal(cliCommand({ ...settings, configPath: '' }, ['config', '--path']), "'cluster-watcher' 'config' '--path'");
  assert.deepEqual(cliTerminalOptions('Setup', settings, ['setup']), {
    name: 'Setup',
    shellPath: 'cluster-watcher',
    shellArgs: ['--config', '/home/a b/clusters.toml', 'setup'],
  });
});

test('manifest declares license, icon, new settings, and no redundant activation events', () => {
  assert.equal(manifest.license, 'GPL-3.0-or-later');
  assert.equal(manifest.icon, 'media/icon.png');
  assert.equal(manifest.activationEvents, undefined);
  const properties = manifest.contributes.configuration.properties;
  assert.deepEqual(properties['clusterWatcher.notifications'].enum, ['all', 'failures', 'off']);
  assert.equal(properties['clusterWatcher.statusBar'].default, true);
  const commands = manifest.contributes.commands.map((command) => command.command);
  for (const command of ['clusterWatcher.runSetup', 'clusterWatcher.editConfig', 'clusterWatcher.openSettings']) {
    assert.ok(commands.includes(command), command);
  }
  assert.ok(commands.includes('clusterWatcher.manageBackend'));
  assert.ok(!commands.includes('clusterWatcher.refreshServer'));
  assert.ok(!manifest.contributes.views.clusterWatcher.some((view) => view.id === 'clusterWatcher.server'));
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
  assert.match(manifest.scripts.package, /vsce package --no-dependencies/);
  assert.match(manifest.scripts.publish, /vsce publish --no-dependencies/);
});

test('a running service without --jobs-api is told apart from other failures', () => {
  const disabled = responseError(404, { error: 'The personal jobs API is disabled; restart with --jobs-api' });
  assert.ok(disabled instanceof ServiceResponseError);
  assert.equal(disabled.status, 404);
  assert.equal(jobsApiDisabled(disabled), true);
  assert.equal(jobsApiDisabled(responseError(404, { error: 'Log file does not exist yet' })), false);
  assert.equal(jobsApiDisabled(new Error('fetch failed')), false);
});

test('a plain-text 404 suggests upgrading an older service', () => {
  assert.match(responseError(404, null).message, /older version.*installer for this platform/);
  assert.equal(responseError(502, null).message, 'Cluster Watcher returned HTTP 502');
  assert.equal(responseError(400, { error: 'bad id' }).message, 'bad id');
});

test('login is allowlisted and dispatched through the background controller', () => {
  const commands = manifest.contributes.commands.map((command) => command.command);
  assert.ok(commands.includes('clusterWatcher.login'));
  const extensionSource = readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8')
    + readFileSync(path.join(__dirname, '..', 'service-controller.js'), 'utf8');
  assert.match(extensionSource, /'clusterWatcher\.refresh', 'clusterWatcher\.login'/);
  assert.match(extensionSource, /controller\.login\(machine, includeCredentialGroup\)/);
  assert.doesNotMatch(extensionSource, /createTerminal\([^)]*Login/);
});

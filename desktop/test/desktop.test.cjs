'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Settings, localEndpoint } = require('../settings.cjs');
const { allowedApi, trustedSender, proxyApi } = require('../protocol.cjs');
const { DesktopBackend } = require('../backend.cjs');
const { CancellationTokenSource } = require('../ui.cjs');

test('desktop release metadata stays aligned with the backend/extension release', () => {
  const manifest = require('../package.json');
  const lock = require('../package-lock.json');
  assert.equal(manifest.version, require('../../vscode/package.json').version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(manifest.build.linux.syncDesktopName, true);
  assert.equal(manifest.desktopName, `${manifest.build.appId}.desktop`);
});

test('desktop preferences survive reopening and reject remote or credential-bearing API URLs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-watcher-desktop-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');
  const store = new Settings(file);
  store.set('executable', '/opt/cluster-watcher');
  store.set('backendUrl', 'http://127.0.0.1:8123/');
  assert.equal(new Settings(file).values.executable, '/opt/cluster-watcher');
  assert.equal(new Settings(file).values.backendUrl, 'http://127.0.0.1:8123/');
  for (const url of ['https://example.org/', 'http://example.org/', 'http://user:password@localhost/', 'http://localhost/api/', 'file:///tmp/server']) {
    assert.throws(() => localEndpoint(url));
  }
  assert.throws(() => store.set('password', 'secret'));
  assert.equal(localEndpoint('http://[::1]:8080/'), 'http://[::1]:8080/');
});

test('native privileges are restricted to the bundled top-level document', () => {
  const frame = { url: 'cluster-watcher://app/' };
  const contents = { mainFrame: frame };
  assert.equal(trustedSender({ sender: contents, senderFrame: frame }, contents), true);
  assert.equal(trustedSender({ sender: contents, senderFrame: { ...frame } }, contents), false);
  frame.url = 'https://example.org/';
  assert.equal(trustedSender({ sender: contents, senderFrame: frame }, contents), false);
});

test('API proxy forwards only dashboard operations and drops browser authority headers', async () => {
  assert.equal(allowedApi('POST', '/api/v1/jobs/a/1.2/hold'), true);
  assert.equal(allowedApi('GET', '/api/v1/jobs/a/1.2/hold'), false);
  for (const [method, route] of [['POST', '/api/v1/commands'], ['POST', '/api/v1/shutdown'], ['PUT', '/etc/passwd'], ['GET', '/api/v1/jobs/a/b/cancel']]) {
    assert.equal(allowedApi(method, route), false);
  }
  let call;
  const response = await proxyApi(new Request('cluster-watcher://app/api/v1/config', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': 'etag', Origin: 'https://evil.example' }, body: '{"content":"test"}',
  }), 'http://127.0.0.1:8123/', async (url, options) => {
    call = { url: String(url), options };
    return Response.json({ saved: true }, { headers: { ETag: 'new-tag' } });
  });
  assert.equal(call.url, 'http://127.0.0.1:8123/api/v1/config');
  assert.equal(call.options.redirect, 'error');
  assert.equal(call.options.headers.origin, undefined);
  assert.equal(call.options.headers['if-match'], 'etag');
  assert.equal(response.headers.get('etag'), 'new-tag');
  assert.deepEqual(await response.json(), { saved: true });
  assert.equal((await proxyApi(new Request('cluster-watcher://app/api/v1/jobs'), 'http://127.0.0.1/', async () => new Response('<script>bad</script>', { headers: { 'Content-Type': 'text/html' } }))).status, 502);
});

test('desktop backend reuses a saved valid executable without reopening a picker', async () => {
  const settings = { values: { executable: process.execPath }, set: () => assert.fail('unchanged choice') };
  const manager = new DesktopBackend(settings, () => assert.fail('unexpected picker'));
  assert.deepEqual(await Promise.all([manager.ensureAvailable(), manager.ensureAvailable()]), [process.execPath, process.execPath]);
});

test('desktop secret dialogs support cancellation and listener disposal', () => {
  const source = new CancellationTokenSource();
  let calls = 0;
  source.token.onCancellationRequested(() => { calls += 1; });
  const removed = source.token.onCancellationRequested(() => assert.fail('disposed listener'));
  removed.dispose();
  source.cancel();
  assert.equal(calls, 1);
  assert.equal(source.token.isCancellationRequested, true);
  source.dispose();
});

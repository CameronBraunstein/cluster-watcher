'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const { validateEntries } = require('../bundle');
const { installBackend } = require('../backend');
const runtime = '.cluster-watcher-runtime-' + 'a'.repeat(32);
const executable = 'cluster-watcher-linux-x86_64';

test('bundle paths reject traversal, links, duplicate names and unexpected roots', () => {
  const valid = `${executable}\n${runtime}/\n${runtime}/library\n`;
  assert.equal(validateEntries(valid, '-file\nddir\n-file\n', executable), runtime);
  for (const bad of ['../outside', '/absolute', `${runtime}/../outside`, `${runtime}/dir\\file`, executable, 'unrelated']) {
    assert.throws(() => validateEntries(valid + bad, '-file\nddir\n-file\n-file', executable));
  }
  assert.throws(() => validateEntries(valid, '-file\nddir\nl link', executable), /links/);
});

test('managed bundle installation preserves older libraries and rolls back a failed upgrade', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-bundle-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stage = path.join(root, 'stage');
  await fs.mkdir(path.join(stage, runtime), { recursive: true });
  await fs.writeFile(path.join(stage, runtime, 'library'), 'library');
  await fs.writeFile(path.join(stage, executable), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const archive = path.join(root, 'bundle.tar.gz');
  await run('tar', ['-czf', archive, '-C', stage, executable, runtime]);
  const bytes = await fs.readFile(archive);
  const manifest = { schema_version: 1, version: '0.2.5', base_url: 'https://example.org/', targets: [{
    system: 'linux', architecture: 'x86_64', format: 'tar.gz', executable,
    artifact: `${executable}.tar.gz`, size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  }] };
  const layout = { root: path.join(root, 'install'), binDir: path.join(root, 'install/bin'),
    executable: path.join(root, 'install/bin/cluster-watcher'), manifest: path.join(root, 'install/install-manifest.json') };
  const options = { releaseManifest: manifest, extensionVersion: '0.2.5', layout,
    platform: 'linux', architecture: 'x64', fetchImpl: async () => new Response(bytes) };
  await installBackend(options);
  assert.equal(await fs.readFile(path.join(layout.binDir, runtime, 'library'), 'utf8'), 'library');
  const old = await fs.readFile(layout.executable);
  await assert.rejects(installBackend({ ...options, beforeReplace: async () => { throw new Error('cancelled'); } }), /cancelled/);
  assert.deepEqual(await fs.readFile(layout.executable), old);
  await installBackend(options); // Identical immutable runtime can be reused.
  await fs.writeFile(path.join(layout.binDir, runtime, 'library'), 'changed');
  await assert.rejects(installBackend(options), /differs/);
  assert.deepEqual(await fs.readFile(layout.executable), old);
});

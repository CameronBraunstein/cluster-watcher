'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const { pruneArtifacts } = require('../../scripts/prune-artifacts.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-cleanup-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(path.join(root, '.gitignore'), 'vscode/.vscode-test/\ndesktop/dist/\nclusters.toml\n');
  fs.writeFileSync(path.join(root, 'clusters.toml'), 'personal config');
  const old = new Date(Date.now() - 3 * 86400000);
  function artifact(name, directory = false) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (directory) {
      fs.mkdirSync(file); fs.writeFileSync(path.join(file, 'fixture'), 'test');
      if (name.includes('/vscode-linux-')) fs.writeFileSync(path.join(file, 'is-complete'), '');
    }
    else fs.writeFileSync(file, 'test');
    fs.utimesSync(file, old, old);
    return file;
  }
  return { root, artifact };
}

test('cleanup keeps newest runtime per platform using numeric versions and previews by default', (t) => {
  const { root, artifact } = fixture(t);
  const old = artifact('vscode/.vscode-test/vscode-linux-x64-1.9.0', true);
  artifact('vscode/.vscode-test/vscode-linux-x64-1.10.0', true);
  artifact('vscode/.vscode-test/vscode-linux-arm64-1.8.0', true);
  artifact('vscode/.vscode-test/user-data', true);
  const result = pruneArtifacts(root, { inspect: () => [] });
  assert.deepEqual(result.removed, ['vscode/.vscode-test/vscode-linux-x64-1.9.0']);
  assert.ok(fs.existsSync(old));
  pruneArtifacts(root, { apply: true, inspect: () => [] });
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(path.join(root, 'clusters.toml')));
});

test('cleanup preserves active, recent, tracked, unknown and symlink targets', (t) => {
  const { root, artifact } = fixture(t);
  const active = artifact('vscode/.vscode-test/vscode-linux-x64-1.1.0', true);
  const tracked = artifact('vscode/.vscode-test/vscode-linux-x64-1.2.0', true);
  const recent = artifact('vscode/.vscode-test/vscode-linux-x64-1.3.0', true);
  fs.utimesSync(recent, new Date(), new Date());
  artifact('vscode/.vscode-test/vscode-linux-x64-1.4.0', true);
  const link = path.join(root, 'vscode/.vscode-test/vscode-linux-x64-1.0.0');
  fs.symlinkSync(active, link, 'dir');
  execFileSync('git', ['-C', root, 'add', '-f', path.relative(root, path.join(tracked, 'fixture'))]);
  assert.equal(pruneArtifacts(root, { apply: true, inspect: () => [path.join(active, 'code')] }).removed.length, 0);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
});

test('cleanup fails closed when process inspection is unavailable', (t) => {
  const { root, artifact } = fixture(t);
  const old = artifact('vscode/.vscode-test/vscode-linux-x64-1.1.0', true);
  artifact('vscode/.vscode-test/vscode-linux-x64-1.2.0', true);
  assert.equal(pruneArtifacts(root, { apply: true, inspect: () => null }).removed.length, 0);
  assert.ok(fs.existsSync(old));
});

test('desktop retains newest installer per format and removes only backed-up old unpacked bundles', (t) => {
  const { root, artifact } = fixture(t);
  const old = artifact('desktop/dist/cluster-watcher-desktop-0.2.4-linux-amd64.deb');
  artifact('desktop/dist/cluster-watcher-desktop-0.2.5-linux-amd64.deb');
  const image = artifact('desktop/dist/cluster-watcher-desktop-0.2.4-linux-x86_64.AppImage');
  const bundle = artifact('desktop/dist/linux-unpacked', true);
  const arm = artifact('desktop/dist/linux-arm64-unpacked', true);
  const unknown = artifact('desktop/dist/important-notes.txt');
  pruneArtifacts(root, { apply: true, inspect: () => [] });
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(bundle));
  for (const file of [image, arm, unknown]) assert.ok(fs.existsSync(file));
});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// Exercise the tar API resolved by the packaging tool, not a separate test dependency.
const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'));
const tar = builderRequire('tar');

/** Give each archive test isolated input and output directories. */
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-watcher-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'input');
  const output = path.join(root, 'output');
  fs.mkdirSync(input);
  fs.mkdirSync(output);
  return { root, input, output, file: path.join(root, 'tool.tar.gz') };
}

test('packager tar override round-trips compressed tool archives and safe symlinks', { timeout: 5000 }, async (t) => {
  const { input, output, file } = fixture(t);
  fs.writeFileSync(path.join(input, 'tool'), 'tool contents');
  fs.chmodSync(path.join(input, 'tool'), 0o755);
  fs.symlinkSync('tool', path.join(input, 'alias'));
  await tar.create({ file, cwd: input, gzip: true, portable: true, prefix: 'package' }, ['tool', 'alias']);
  await tar.extract({ file, cwd: output, strip: 1 });
  assert.equal(fs.readFileSync(path.join(output, 'alias'), 'utf8'), 'tool contents');
  assert.equal(fs.readlinkSync(path.join(output, 'alias')), 'tool');
  assert.ok(fs.statSync(path.join(output, 'tool')).mode & 0o100);
});

test('packager tar refuses extraction through an archive symlink', { timeout: 5000 }, async (t) => {
  const { root, input, output, file } = fixture(t);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync('../outside', path.join(input, 'escape'));
  await tar.create({ file, cwd: input, portable: true }, ['escape']);
  // Append a file below the symlink without traversing it during archive creation.
  fs.unlinkSync(path.join(input, 'escape'));
  fs.mkdirSync(path.join(input, 'escape'));
  fs.writeFileSync(path.join(input, 'escape', 'payload'), 'must not escape');
  await tar.replace({ file, cwd: input }, ['escape/payload']);
  const warnings = [];
  await tar.extract({ file, cwd: output, onwarn: (code) => warnings.push(code) });
  assert.equal(fs.existsSync(path.join(outside, 'payload')), false);
  assert.ok(warnings.length > 0, 'unsafe archive entries should be reported');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { findUpdate, download } = require('../update.cjs');

const data = Buffer.from('package contents');
const spec = { size: data.length, digest: 'sha256:' + createHash('sha256').update(data).digest('hex') };
const assets = ['amd64.deb', 'x86_64.AppImage'].map(suffix => ({
  ...spec, name: 'cluster-watcher-desktop-0.2.10-linux-' + suffix,
}));
const lookup = async () => Response.json({ tag_name: 'v0.2.10', assets });

test('check compares numeric versions and selects the installed Linux package format', async () => {
  for (const [image, asset] of [[false, assets[0]], [true, assets[1]]]) {
    const update = await findUpdate('0.2.9', 'linux', 'x64', image, lookup);
    assert.equal(update.name, asset.name);
    assert.ok(update.url.endsWith('/v0.2.10/' + asset.name));
  }
  assert.equal(await findUpdate('0.2.10', 'linux', 'x64', false, lookup), null);
  await assert.rejects(findUpdate('0.2.8', 'linux', 'arm64', false, lookup), /no desktop installer/);
});

test('accepts verified downloads and deletes corrupt or incomplete packages', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-update-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'package');
  const get = async () => new Response(data);
  for (const bad of [{ size: data.length + 1 }, { size: 2 }, { digest: 'incorrect' }]) {
    await assert.rejects(download({ ...spec, ...bad }, file, () => {}, get));
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  }
  await download(spec, file, () => {}, get);
  assert.deepEqual(await fs.readFile(file), data);
});

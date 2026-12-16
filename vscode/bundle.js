'use strict';

/** Validate and unpack a verified standalone archive without following links. */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const RUNTIME = /^\.cluster-watcher-runtime-[a-f0-9]{32}$/;

/** Require one executable and one immutable runtime, with portable unique paths. */
function validateEntries(listing, types, executable) {
  if (!/^cluster-watcher-[a-z0-9_-]+(?:\.exe)?$/.test(executable)) throw new Error('Invalid bundle executable');
  const names = listing.trim().split(/\r?\n/).map(name => name.replace(/\/$/, ''));
  const seen = new Set(), runtimes = new Set();
  for (const name of names) {
    const parts = name.split('/');
    if (!/^[A-Za-z0-9._/-]+$/.test(name) || parts.some(p => !p || p === '.' || p === '..') || seen.has(name.toLowerCase())) {
      throw new Error('Unsafe or duplicate bundle path');
    }
    seen.add(name.toLowerCase());
    if (parts[0] !== executable && !RUNTIME.test(parts[0])) throw new Error('Unexpected bundle path');
    if (parts[0] === executable && parts.length !== 1) throw new Error('Invalid bundle executable path');
    if (RUNTIME.test(parts[0])) runtimes.add(parts[0]);
  }
  if (!seen.has(executable.toLowerCase()) || runtimes.size !== 1) throw new Error('Incomplete standalone bundle');
  if (types.trim().split(/\r?\n/).some(line => !/^[-d]/.test(line))) throw new Error('Bundle contains links or special files');
  return [...runtimes][0];
}

/** Extract only after both path and type listings have passed validation. */
async function extractBundle(archive, directory, executable) {
  const options = { timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true };
  const listing = await run('tar', ['-tzf', archive], options);
  const types = await run('tar', ['-tvzf', archive], options);
  const runtime = validateEntries(listing.stdout, types.stdout, executable);
  await fs.mkdir(directory, { mode: 0o700 });
  await run('tar', ['-xzf', archive, '-C', directory], options);
  const stat = await fs.lstat(path.join(directory, executable));
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Bundle executable is not a regular file');
  return { executable: path.join(directory, executable), runtime };
}

/** Fingerprint regular files recursively, rejecting pre-existing symlink tricks. */
async function inventory(directory, prefix = '') {
  const result = [];
  for (const name of (await fs.readdir(directory)).sort()) {
    const filename = path.join(directory, name), relative = `${prefix}${name}`;
    const stat = await fs.lstat(filename);
    if (stat.isSymbolicLink()) throw new Error('Unexpected link in installed runtime');
    if (stat.isDirectory()) result.push(...await inventory(filename, `${relative}/`));
    else if (stat.isFile()) result.push([relative, crypto.createHash('sha256').update(await fs.readFile(filename)).digest('hex')]);
    else throw new Error('Unexpected special file in runtime');
  }
  return result;
}

/** Reuse an identical runtime; never overwrite a runtime a process may be using. */
async function installRuntime(source, destination) {
  try {
    const stat = await fs.lstat(destination);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe runtime destination');
    if (JSON.stringify(await inventory(source)) !== JSON.stringify(await inventory(destination))) {
      throw new Error('Existing runtime differs; it was preserved without overwriting');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.rename(source, destination);
  }
}

module.exports = { extractBundle, installRuntime, validateEntries };

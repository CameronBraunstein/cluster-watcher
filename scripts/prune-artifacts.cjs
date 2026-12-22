'use strict';

/** Prune superseded test runtimes/packages, retaining sources and active files. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);
const version = (value) => value.split('.').map(Number);
const compare = (a, b) => {
  const left = version(a), right = version(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  }
  return 0;
};

/** Collect only paths, never print process arguments; fail closed on inspection errors. */
function activePaths(root, onError = () => {}) {
  if (process.platform !== 'linux') return null;
  const paths = [];
  // These privileged desktop/session daemons hide their cwd/exe even from the
  // owning user. They are not VS Code/Electron test runtimes or build tools.
  const sessionHelpers = new Set(['systemd', '(sd-pam)', 'ssh-agent', 'kwin_wayland', 'polkit-kde-auth', 'sshd-session', 'speech-dispatch']);
  try {
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      let stat;
      try { stat = fs.statSync(`/proc/${pid}`); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (stat.uid !== process.getuid()) continue;
      let helper = false;
      try {
        const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
        paths.push(...args.filter((arg) => path.isAbsolute(arg) && inside(root, arg)));
        helper = sessionHelpers.has(fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim());
        for (const link of ['exe', 'cwd', ...fs.readdirSync(`/proc/${pid}/fd`).map((fd) => `fd/${fd}`)]) {
          try {
            const target = fs.readlinkSync(`/proc/${pid}/${link}`).replace(/ \(deleted\)$/, '');
            paths.push(target);
            if (link === 'exe' && target.includes('/.mount_')) {
              const appImage = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').match(/(?:^|\0)APPIMAGE=([^\0]+)/);
              if (appImage) paths.push(appImage[1]);
            }
          }
          catch (error) { if (!['ENOENT', 'ESRCH', 'EINVAL'].includes(error.code)) throw error; }
        }
      } catch (error) {
        if (helper && ['EACCES', 'EPERM'].includes(error.code)) continue;
        if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
      }
    }
    return paths;
  } catch (error) { onError(error); return null; }
}

/** Return known disposable candidates; newest versions are kept per platform/format. */
function candidates(root, now = Date.now()) {
  const removals = [];
  for (const [relative, kind] of [['vscode/.vscode-test', 'vscode'], ['desktop/dist', 'desktop']]) {
    const directory = path.join(root, relative);
    if (!fs.existsSync(directory) || fs.lstatSync(directory).isSymbolicLink()
        || fs.realpathSync(directory) !== directory) continue;
    const entries = fs.readdirSync(directory).map((name) => {
      const file = path.join(directory, name);
      return { name, file, stat: fs.lstatSync(file) };
    }).filter((entry) => !entry.stat.isSymbolicLink());
    const families = new Map();
    for (const entry of entries) {
      const match = kind === 'vscode'
        ? entry.name.match(/^(vscode-[a-z0-9-]+)-(\d+\.\d+\.\d+)$/)
        : entry.name.match(/^cluster-watcher-desktop-(\d+\.\d+\.\d+)-([a-z0-9-]+\.(?:deb|AppImage|zip|dmg|exe)(?:\.blockmap)?)$/);
      if (!match || (kind === 'vscode' ? !entry.stat.isDirectory() : !entry.stat.isFile())) continue;
      if (kind === 'vscode' && !fs.existsSync(path.join(entry.file, 'is-complete'))) continue;
      const family = kind === 'vscode' ? match[1] : match[2];
      entry.version = kind === 'vscode' ? match[2] : match[1];
      if (!families.has(family)) families.set(family, []);
      families.get(family).push(entry);
    }
    for (const family of families.values()) {
      family.sort((a, b) => compare(b.version, a.version));
      removals.push(...family.slice(1));
    }
    if (kind === 'desktop') {
      // Linux expanded bundles can be regenerated; keep them unless an installer
      // from the same architecture exists and the bundle is at least a day old.
      for (const entry of entries) {
        const unpacked = entry.name.match(/^linux(?:-(arm64|armv7l))?-unpacked$/);
        if (!unpacked || !entry.stat.isDirectory() || now - entry.stat.mtimeMs < 86400000) continue;
        const arch = unpacked[1] || '(?:x64|x86_64|amd64)';
        const installer = new RegExp(`^cluster-watcher-desktop-\\d+\\.\\d+\\.\\d+-linux-${arch}\\.(?:deb|AppImage)$`);
        if (entries.some((other) => other.stat.isFile() && installer.test(other.name)
          && other.stat.mtimeMs >= entry.stat.mtimeMs)) removals.push(entry);
      }
    }
  }
  return removals;
}

/** Only delete ignored, known artifacts after successful tests/builds; previews are default. */
function pruneArtifacts(root, { apply = false, now = Date.now(), inspect = activePaths } = {}) {
  root = fs.realpathSync(root);
  const removed = [], skipped = [];
  const planned = candidates(root, now);
  let protectedPaths;
  try {
    // Include untracked source too. Ignored config is never an allowlisted target.
    protectedPaths = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }).split('\0').filter(Boolean)
      .map((item) => path.join(root, item));
  } catch (_) { return { removed, skipped: ['Cannot verify source files; cleanup skipped.'], planned: [] }; }
  for (const entry of planned) {
    const relative = path.relative(root, entry.file);
    if (protectedPaths.some((file) => inside(entry.file, file))) { skipped.push(relative); continue; }
    const active = inspect(root);
    if (active === null || active.some((file) => inside(entry.file, file))) { skipped.push(relative); continue; }
    // Do not race a download/build that has touched the target recently.
    if (now - entry.stat.mtimeMs < 3600000) { skipped.push(relative); continue; }
    if (apply) {
      const current = fs.lstatSync(entry.file);
      if (current.isSymbolicLink() || current.ino !== entry.stat.ino || current.mtimeMs !== entry.stat.mtimeMs) {
        skipped.push(relative); continue;
      }
      fs.rmSync(entry.file, { recursive: true, force: false });
    }
    removed.push(relative);
  }
  return { removed, skipped, planned: planned.map((entry) => path.relative(root, entry.file)) };
}

function main() {
  const root = path.resolve(__dirname, '..');
  try {
    const result = pruneArtifacts(root, { apply: process.argv.includes('--apply') });
    for (const file of result.removed) console.log(`${process.argv.includes('--apply') ? 'Removed' : 'Would remove'} ${file}`);
    if (result.skipped.length) console.log(`Kept ${result.skipped.length} protected, active, recent, or unverifiable artifacts.`);
  } catch (error) {
    // Cleanup must never turn a successful test/build into a failure.
    console.warn(`Artifact cleanup skipped: ${error.message}`);
  }
}
if (require.main === module) main();
module.exports = { candidates, pruneArtifacts, activePaths };

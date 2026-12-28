'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { compareVersions } = require('../vscode/backend');

const repository = 'CameronBraunstein/cluster-watcher';
const latest = 'https://api.github.com/repos/' + repository + '/releases/latest';

/** Select only a stable release and the exact package for this installation. */
async function findUpdate(current, platform, arch, appImage, request = fetch) {
  const response = await request(latest, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Release lookup returned HTTP ' + response.status);
  const release = await response.json();
  if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) {
    throw new Error('The latest release has no stable version.');
  }
  const version = release.tag_name.slice(1);
  if (compareVersions(version, current) <= 0) return null;
  const suffix = appImage ? 'x86_64.AppImage' : 'amd64.deb';
  const name = `cluster-watcher-desktop-${version}-linux-${suffix}`;
  const asset = release.assets.find(item => item.name === name);
  if (platform !== 'linux' || arch !== 'x64' || !asset) {
    throw new Error(`Release ${version} has no desktop installer for this installation.`);
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    throw new Error('The desktop installer has no valid release checksum or size.');
  }
  return { version, name, size: asset.size, digest: asset.digest,
    url: `https://github.com/${repository}/releases/download/v${version}/${name}` };
}

/** Stream into a private staging file and verify it before installing or opening it. */
async function download(update, destination, progress, request = fetch) {
  const response = await request(update.url, { signal: AbortSignal.timeout(600000) });
  if (!response.ok) throw new Error('Installer download returned HTTP ' + response.status);
  const digest = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({ transform(chunk, encoding, done) {
    bytes += chunk.length;
    if (bytes > update.size) return done(new Error('Installer exceeds the release size.'));
    digest.update(chunk);
    progress(bytes / update.size);
    done(null, chunk);
  } });
  const file = await fs.open(destination, 'wx', 0o600);
  try {
    await pipeline(response.body, meter, file.createWriteStream());
    if (bytes !== update.size || 'sha256:' + digest.digest('hex') !== update.digest) {
      throw new Error('Installer checksum or size does not match the release.');
    }
  } catch (error) {
    await fs.rm(destination, { force: true });
    throw error;
  } finally { await file.close(); }
}

/** Offer one user-initiated update at a time through the native Application menu. */
function desktopUpdater({ app, dialog, shell }, window) {
  let checking = false;
  const message = (options) => dialog.showMessageBox(window, { title: 'Desktop update', ...options });
  return async () => {
    if (checking) return;
    checking = true;
    let staging;
    try {
      const current = app.getVersion();
      const image = process.env.APPIMAGE;
      const update = await findUpdate(current, process.platform, process.arch, image);
      if (!update) {
        await message({ message: `Cluster Watcher Desktop ${current} is up to date.` });
        return;
      }
      const choice = await message({ message: `Update Cluster Watcher Desktop from ${current} to ${update.version}?`,
        detail: image ? 'The update replaces this AppImage after download. Reopen it to use the new version.'
          : 'Download the Debian package and open it in your system installer to finish the update.',
        buttons: ['Update', 'Cancel'], defaultId: 0, cancelId: 1 });
      if (choice.response !== 0) return;
      const parent = image ? path.dirname(image) : app.getPath('downloads');
      staging = await fs.mkdtemp(path.join(parent, 'cluster-watcher-update-'));
      const installer = path.join(staging, update.name);
      await download(update, installer, fraction => { if (!window.isDestroyed()) window.setProgressBar(fraction); });
      if (image) {
        await fs.chmod(installer, 0o755);
        await fs.rename(installer, image);
        await message({ message: `Installed ${update.version}. Quit and reopen Cluster Watcher Desktop.` });
      } else {
        staging = undefined; // Keep the verified package for the system installer.
        const error = await shell.openPath(installer);
        await message({ message: error ? 'Open the downloaded package to install the update.' : 'Finish the update in your package installer.',
          detail: installer + '\nThen quit and reopen Cluster Watcher Desktop.' });
      }
    } catch (error) {
      if (!window.isDestroyed()) await message({ type: 'error', message: 'Desktop update failed', detail: error.message });
    } finally {
      checking = false;
      if (!window.isDestroyed()) window.setProgressBar(-1);
      if (staging) await fs.rm(staging, { recursive: true, force: true });
    }
  };
}

module.exports = { findUpdate, download, desktopUpdater };

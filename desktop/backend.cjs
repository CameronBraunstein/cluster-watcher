'use strict';

const { smokeTestExecutable, standaloneCommandPath } = require('../vscode/backend');

/** Reuse backend validation/discovery while keeping desktop choices independent of VS Code. */
class DesktopBackend {
  constructor(settings, chooseFile, beforeChange = async () => {}) {
    this.settings = settings;
    this.chooseFile = chooseFile;
    this.beforeChange = beforeChange;
  }

  async select(filename) {
    await smokeTestExecutable(filename);
    await this.beforeChange();
    this.settings.set('executable', filename);
    return filename;
  }

  /** Share one discovery/picker when startup and user actions overlap. */
  async ensureAvailable() {
    if (!this.pending) this.pending = this.discover().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  async discover() {
    const candidates = [...new Set([this.settings.values.executable, standaloneCommandPath(), 'cluster-watcher'].filter(Boolean))];
    for (const candidate of candidates) {
      try {
        await smokeTestExecutable(candidate);
        if (candidate !== this.settings.values.executable) this.settings.set('executable', candidate);
        return candidate;
      } catch (_error) { /* Try the next installed command before prompting. */ }
    }
    const filename = await this.chooseFile();
    if (!filename) throw new Error('Install the Cluster Watcher backend, then use Application → Choose backend executable. You can still attach to a running local service.');
    return this.select(filename);
  }
}

module.exports = { DesktopBackend };

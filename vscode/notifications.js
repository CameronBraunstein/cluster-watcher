'use strict';

const { notificationMessage } = require('./events');
const { isFailureGroup, jobKey } = require('./renderers');

/** Show one finished job with direct log actions and a global clear-all action. */
async function showJobNotification(vscode, transition, isCurrent, onCloseAll = () => {}) {
  const show = isFailureGroup(transition.group) ? vscode.window.showWarningMessage.bind(vscode.window)
    : vscode.window.showInformationMessage.bind(vscode.window);
  const choice = await show(notificationMessage(transition),
    'Open .out', 'Open .err', 'Close all alerts');
  if (!choice || !isCurrent()) return;
  if (choice === 'Close all alerts') {
    // VS Code exposes a global clear command, not per-extension dismissal.
    await vscode.commands.executeCommand('notifications.clearAll');
    onCloseAll();
    return;
  }
  if (choice !== 'Open .out' && choice !== 'Open .err') return;
  await vscode.commands.executeCommand('clusterWatcher.openLog', transition.job.cluster,
    String(transition.job.job_id || transition.job.id), choice === 'Open .out' ? 'out' : 'err');
}

/**
 * Present each completion immediately without batching or waiting for older
 * native notifications. Unresolved alerts cannot block subsequent jobs. Track
 * their identities to avoid duplicates and invalidate log actions on service
 * changes, disposal, or a successful user-requested clear-all.
 */
class JobNotifications {
  constructor(present, onError) {
    Object.assign(this, { present, onError });
    this.active = new Map();
    this.generation = 0;
    this.disposed = false;
  }

  add(transitions) {
    if (this.disposed) return;
    for (const transition of transitions) {
      const key = jobKey(transition.job);
      if (!this.active.has(key)) void this.show(transition, key);
    }
  }

  /** Observe each promise separately, preserving later alerts if one fails. */
  async show(transition, key) {
    const generation = this.generation;
    const token = {};
    this.active.set(key, token);
    const isCurrent = () => !this.disposed && this.generation === generation;
    try {
      await this.present(transition, isCurrent, () => { if (isCurrent()) this.reset(); });
    } catch (error) {
      if (isCurrent()) this.onError(error);
    } finally {
      if (this.active.get(key) === token) this.active.delete(key);
    }
  }

  reset() {
    this.generation += 1;
    this.active.clear();
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }
}

module.exports = { JobNotifications, showJobNotification };

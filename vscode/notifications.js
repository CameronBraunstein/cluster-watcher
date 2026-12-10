'use strict';

const { notificationMessage } = require('./events');
const { isFailureGroup, jobKey } = require('./renderers');

/** Summarise a batch without making a native notification grow with every job. */
function notificationSummary(transitions) {
  if (transitions.length === 1) return notificationMessage(transitions[0]);
  const counts = { completed: 0, failed: 0, cancelled: 0 };
  for (const { group } of transitions) {
    counts[group === 'COMPLETED' ? 'completed' : group === 'CANCELLED' ? 'cancelled' : 'failed'] += 1;
  }
  return `${transitions.length} jobs finished: ${Object.entries(counts)
    .filter(([, count]) => count).map(([outcome, count]) => `${count} ${outcome}`).join(', ')}.`;
}

/** Show one native alert; a batch picker retains each job's identity and log actions. */
async function showJobNotification(vscode, transitions, isCurrent) {
  const failure = transitions.some(({ group }) => isFailureGroup(group));
  const show = failure ? vscode.window.showWarningMessage.bind(vscode.window)
    : vscode.window.showInformationMessage.bind(vscode.window);
  const single = transitions.length === 1;
  const choice = await show(notificationSummary(transitions), ...(single ? ['Open .out', 'Open .err'] : ['Review Jobs']));
  if (!choice || !isCurrent()) return;
  let transition = transitions[0];
  let stream = choice === 'Open .out' ? 'out' : 'err';
  if (!single) {
    const picked = await vscode.window.showQuickPick(transitions.map((item) => ({
      label: `${item.job.name || item.job.job_id || item.job.id} (${item.job.job_id || item.job.id})`,
      description: `${item.job.cluster} · ${item.job.state}`,
      detail: notificationMessage(item), transition: item,
    })), { title: 'Finished jobs', placeHolder: 'Choose a job to open its output or error log', matchOnDescription: true });
    if (!picked || !isCurrent()) return;
    transition = picked.transition;
    const log = await vscode.window.showQuickPick(['Open .out', 'Open .err'], { title: `Job ${transition.job.job_id || transition.job.id}` });
    if (!log || !isCurrent()) return;
    stream = log === 'Open .out' ? 'out' : 'err';
  }
  await vscode.commands.executeCommand('clusterWatcher.openLog', transition.job.cluster,
    String(transition.job.job_id || transition.job.id), stream);
}

/**
 * Coalesce nearby refreshes and serialize native alerts, whose text VS Code
 * cannot replace in place. Pending updates wait until the current alert and
 * its log picker are dismissed. Endpoint changes invalidate old log actions.
 */
class JobNotificationQueue {
  constructor(present, onError, { delay = 500, schedule = setTimeout, cancel = clearTimeout } = {}) {
    Object.assign(this, { present, onError, delay, schedule, cancel });
    this.pending = new Map();
    this.active = null;
    this.timer = null;
    this.generation = 0;
    this.disposed = false;
  }

  add(transitions) {
    if (this.disposed) return;
    for (const transition of transitions) {
      const key = jobKey(transition.job);
      if (this.active?.generation === this.generation && this.active.keys.has(key)) continue;
      this.pending.set(key, transition);
    }
    this.arm();
  }

  arm() {
    if (this.disposed || this.active || this.timer !== null || !this.pending.size) return;
    this.timer = this.schedule(() => { this.timer = null; void this.flush(); }, this.delay);
  }

  async flush() {
    if (this.disposed || this.active || !this.pending.size) return;
    const batch = [...this.pending.values()];
    const generation = this.generation;
    this.active = { generation, keys: new Set(this.pending.keys()) };
    this.pending.clear();
    try {
      await this.present(batch, () => !this.disposed && this.generation === generation);
    } catch (error) {
      if (!this.disposed && this.generation === generation) this.onError(error);
    } finally {
      this.active = null;
      this.arm();
    }
  }

  reset() {
    this.generation += 1;
    this.pending.clear();
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }
}

module.exports = { JobNotificationQueue, notificationSummary, showJobNotification };

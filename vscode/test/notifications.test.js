'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { JobNotifications, showJobNotification } = require('../notifications');
const { MessageDialog } = require('../message-dialog');

const transition = (id, group = 'COMPLETED', cluster = 'inf') => ({
  job: { job_id: id, name: `job${id}`, cluster, state: group, submit_at: '2026-12-08T10:00:00Z' }, group,
});

/** Leave native alert promises unresolved to simulate the notification center. */
function notificationHarness() {
  const shown = [], errors = [];
  const notifications = new JobNotifications((item, isCurrent, onCloseAll) => new Promise((resolve, reject) => {
    shown.push({ item, isCurrent, onCloseAll, resolve, reject });
  }), error => errors.push(error));
  return { notifications, shown, errors };
}

test('every job gets its own immediate notification, including multiple jobs in one refresh', () => {
  const { notifications, shown } = notificationHarness();
  notifications.add([transition('1'), transition('2', 'FAILED_EARLY'), transition('3', 'CANCELLED')]);
  assert.deepEqual(shown.map(({ item }) => item.job.job_id), ['1', '2', '3']);
  notifications.add([transition('4')]);
  assert.equal(shown.length, 4, 'Unresolved old messages must not delay new completions');
  notifications.dispose();
  shown.forEach(item => item.resolve());
});

test('duplicate active events are ignored without conflating clusters or submissions', () => {
  const { notifications, shown } = notificationHarness();
  notifications.add([transition('1'), transition('1')]);
  notifications.add([transition('1'), transition('1', 'COMPLETED', 'viper')]);
  const reused = transition('1');
  reused.job.submit_at = '2026-12-09T10:00:00Z';
  notifications.add([reused]);
  assert.equal(shown.length, 3);
  notifications.dispose(); shown.forEach(item => item.resolve());
});

test('service changes invalidate old actions without waiting for old notifications', async () => {
  const { notifications, shown } = notificationHarness();
  notifications.add([transition('1')]);
  notifications.reset();
  notifications.add([transition('1')]);
  assert.equal(shown[0].isCurrent(), false);
  assert.equal(shown[1].isCurrent(), true);
  shown[0].resolve(); await Promise.resolve();
  notifications.add([transition('1')]);
  assert.equal(shown.length, 2, 'An old promise must not remove the newer identity');
  notifications.dispose(); shown[1].resolve();
});

test('notification failures are isolated and do not interrupt other jobs', async () => {
  const { notifications, shown, errors } = notificationHarness();
  notifications.add([transition('1'), transition('2')]);
  const error = new Error('dialog failed');
  shown[0].reject(error); await Promise.resolve();
  notifications.add([transition('3')]);
  assert.deepEqual(errors, [error]);
  assert.equal(shown.length, 3);
  notifications.dispose(); shown[1].resolve(); shown[2].resolve();
});

test('synchronous presentation failures also allow the remaining jobs to notify', () => {
  const errors = [], seen = [];
  const notifications = new JobNotifications(item => {
    seen.push(item.job.job_id);
    if (item.job.job_id === '1') throw new Error('failed');
  }, error => errors.push(error));
  notifications.add([transition('1'), transition('2')]);
  assert.deepEqual(seen, ['1', '2']);
  assert.equal(errors.length, 1);
  notifications.dispose();
});

test('dispose invalidates outstanding actions and ignores new events or late failures', async () => {
  const { notifications, shown, errors } = notificationHarness();
  notifications.add([transition('1')]);
  notifications.dispose();
  shown[0].reject(new Error('late error')); await Promise.resolve();
  notifications.add([transition('2')]);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].isCurrent(), false);
  assert.deepEqual(errors, []);
});

test('each alert names its job, uses its own severity, and offers direct logs plus close all', async () => {
  const calls = [];
  const vscode = { window: {
    showInformationMessage: async (...args) => { calls.push(['info', ...args]); return 'Open .out'; },
    showWarningMessage: async (...args) => { calls.push(['warning', ...args]); return 'Open .err'; },
  }, commands: { executeCommand: async (...args) => calls.push(args) } };
  await showJobNotification(vscode, transition('1'), () => true);
  await showJobNotification(vscode, transition('2', 'FAILED_TIMEOUT', 'viper'), () => true);
  assert.deepEqual(calls, [
    ['info', 'Job "job1" (1) on inf completed.', 'Open .out', 'Open .err', 'Close all alerts'],
    ['clusterWatcher.openLog', 'inf', '1', 'out'],
    ['warning', 'Job "job2" (2) on viper failed (FAILED_TIMEOUT).', 'Open .out', 'Open .err', 'Close all alerts'],
    ['clusterWatcher.openLog', 'viper', '2', 'err'],
  ]);
});

test('dismissed, stale, and unexpected notification actions never open a log', async () => {
  for (const [choice, current] of [[undefined, true], ['Open .out', false], ['Close all alerts', false], ['unexpected', true]]) {
    const vscode = { window: { showInformationMessage: async () => choice },
      commands: { executeCommand: () => assert.fail('Unexpected command') } };
    await showJobNotification(vscode, transition('1'), () => current, () => assert.fail('Unexpected reset'));
  }
});

test('close all clears globally for both successful and failed jobs without a log picker', async () => {
  for (const item of [transition('1'), transition('2', 'FAILED_EARLY')]) {
    const calls = [];
    const choose = async (_message, ...actions) => {
      assert.deepEqual(actions, ['Open .out', 'Open .err', 'Close all alerts']);
      return 'Close all alerts';
    };
    const vscode = { window: { showInformationMessage: choose, showWarningMessage: choose },
      commands: { executeCommand: async (...args) => calls.push(args) } };
    await showJobNotification(vscode, item, () => true, () => calls.push(['reset']));
    assert.deepEqual(calls, [['notifications.clearAll'], ['reset']]);
  }
});

test('failed global dismissal reports the failure without invalidating other alerts', async () => {
  const vscode = { window: { showInformationMessage: async () => 'Close all alerts' },
    commands: { executeCommand: async () => { throw new Error('Command unavailable'); } } };
  await assert.rejects(showJobNotification(vscode, transition('1'), () => true,
    () => assert.fail('Cannot reset when clear-all fails')), /Command unavailable/);
});

test('close all invalidates previous actions while future completions still notify', async () => {
  const { notifications, shown } = notificationHarness();
  notifications.add([transition('1'), transition('2')]);
  shown[0].onCloseAll();
  assert.equal(shown[0].isCurrent(), false);
  assert.equal(shown[1].isCurrent(), false);
  notifications.add([transition('3')]);
  shown[0].onCloseAll();
  assert.equal(shown[2].isCurrent(), true, 'An old callback must not reset newer alerts');
  shown[0].resolve(); shown[1].resolve(); await Promise.resolve();
  assert.equal(shown.length, 3);
  notifications.dispose(); shown[2].resolve();
});
test('browser and desktop messages accumulate safely in one dialog without resetting scroll', () => {
  let close, opens = 0;
  const dialog = { open: false, addEventListener: (_event, callback) => { close = callback; },
    showModal() { this.open = true; opens++; } };
  const title = {}, body = { scrollTop: 10 };
  const messages = new MessageDialog(dialog, title, body);
  messages.show('First', '<script>literal text</script>');
  messages.show('Second', 'More information');
  messages.show('Second', 'More information');
  assert.equal(opens, 1);
  assert.equal(title.textContent, 'Cluster Watcher — 2 updates');
  assert.equal(body.textContent, 'First\n<script>literal text</script>\n\nSecond\nMore information');
  assert.equal(body.scrollTop, 10);
  dialog.open = false; close();
  messages.show('New', 'Fresh batch');
  assert.equal(opens, 2);
  assert.equal(body.textContent, 'Fresh batch');
  // A delayed close event from the previous opening must not clear the new one.
  close(); messages.show('Newer', 'Still here');
  assert.match(body.textContent, /Fresh batch/);
});

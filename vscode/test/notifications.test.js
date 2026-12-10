'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { JobNotificationQueue, notificationSummary, showJobNotification } = require('../notifications');
const { MessageDialog } = require('../message-dialog');

const transition = (id, group = 'COMPLETED', cluster = 'inf') => ({
  job: { job_id: id, name: `job${id}`, cluster, state: group, submit_at: '2026-12-08T10:00:00Z' }, group,
});

/** Controllable timers avoid real delays and exercise refresh/notification races. */
function queueHarness() {
  const timers = new Map(), shown = [], errors = [];
  let next = 0;
  const queue = new JobNotificationQueue((batch, isCurrent) => new Promise((resolve, reject) => {
    shown.push({ batch, isCurrent, resolve, reject });
  }), (error) => errors.push(error), {
    schedule: (callback) => { timers.set(++next, callback); return next; },
    cancel: (id) => timers.delete(id),
  });
  const tick = () => {
    for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
  };
  return { queue, shown, errors, timers, tick };
}

test('nearby refreshes share one compact notification with warning counts', () => {
  const { queue, shown, tick, timers } = queueHarness();
  queue.add([transition('1'), transition('2', 'FAILED_EARLY')]);
  queue.add([transition('3', 'CANCELLED'), transition('1'), transition('1', 'COMPLETED', 'viper')]);
  assert.equal(timers.size, 1);
  tick();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].batch.length, 4);
  assert.equal(notificationSummary(shown[0].batch), '4 jobs finished: 2 completed, 1 failed, 1 cancelled.');
  queue.dispose();
  shown[0].resolve();
});

test('an active alert prevents overlap and its dismissal releases one queued batch', async () => {
  const { queue, shown, tick, timers } = queueHarness();
  queue.add([transition('1')]); tick();
  queue.add([transition('1'), transition('2')]);
  queue.add([transition('3')]); tick();
  assert.equal(shown.length, 1);
  assert.equal(timers.size, 0);
  shown[0].resolve(); await Promise.resolve();
  tick();
  assert.deepEqual(shown[1].batch.map(({ job }) => job.job_id), ['2', '3']);
  queue.dispose(); shown[1].resolve();
});

test('endpoint switches discard pending events and invalidate old log actions without overlapping alerts', async () => {
  const { queue, shown, tick } = queueHarness();
  queue.add([transition('1')]); tick();
  queue.add([transition('2')]);
  queue.reset();
  assert.equal(shown[0].isCurrent(), false);
  queue.add([transition('1')]); tick();
  assert.equal(shown.length, 1);
  shown[0].resolve(); await Promise.resolve(); tick();
  assert.deepEqual(shown[1].batch.map(({ job }) => job.job_id), ['1']);
  assert.equal(shown[1].isCurrent(), true);
  queue.dispose(); shown[1].resolve();
});

test('dispose cancels timers and no new alert appears after an outstanding dialog settles', async () => {
  const { queue, shown, tick, timers } = queueHarness();
  queue.add([transition('1')]); tick(); queue.add([transition('2')]);
  queue.dispose(); shown[0].resolve(); await Promise.resolve(); tick();
  queue.add([transition('3')]);
  assert.equal(timers.size, 0);
  assert.equal(shown.length, 1);
  const pending = queueHarness();
  pending.queue.add([transition('4')]); pending.queue.dispose(); pending.tick();
  assert.equal(pending.shown.length, 0);
});

test('a failed notification reports its error and does not strand queued updates', async () => {
  const { queue, shown, tick, errors } = queueHarness();
  queue.add([transition('1')]); tick(); queue.add([transition('2')]);
  const error = new Error('dialog failed');
  shown[0].reject(error); await Promise.resolve(); tick();
  assert.deepEqual(errors, [error]);
  assert.equal(shown.length, 2);
  queue.dispose(); shown[1].resolve();
});

test('batch review uses warning severity for failures and opens the selected cluster/job log', async () => {
  const batch = [transition('1'), transition('2', 'FAILED_TIMEOUT', 'viper')];
  const calls = [];
  let picker = 0;
  const vscode = { window: {
    showWarningMessage: async (...args) => { calls.push(args); return 'Review Jobs'; },
    showInformationMessage: () => assert.fail('failure batch must warn'),
    showQuickPick: async (items) => {
      if (picker++ === 0) {
        assert.match(items[1].detail, /viper failed/);
        return items[1];
      }
      return 'Open .err';
    },
  }, commands: { executeCommand: async (...args) => calls.push(args) } };
  await showJobNotification(vscode, batch, () => true);
  assert.deepEqual(calls, [
    ['2 jobs finished: 1 completed, 1 failed.', 'Review Jobs'],
    ['clusterWatcher.openLog', 'viper', '2', 'err'],
  ]);
});

test('single jobs retain direct log actions; stale or dismissed alerts do nothing', async () => {
  const calls = [];
  const vscode = { window: {
    showInformationMessage: async (message, ...actions) => {
      assert.match(message, /Job "job1" \(1\) on inf completed/);
      assert.deepEqual(actions, ['Open .out', 'Open .err']);
      return 'Open .out';
    },
  }, commands: { executeCommand: async (...args) => calls.push(args) } };
  await showJobNotification(vscode, [transition('1')], () => false);
  assert.equal(calls.length, 0);
  await showJobNotification(vscode, [transition('1')], () => true);
  assert.deepEqual(calls, [['clusterWatcher.openLog', 'inf', '1', 'out']]);
  vscode.window.showInformationMessage = async () => undefined;
  await showJobNotification(vscode, [transition('1')], () => true);
  assert.equal(calls.length, 1);
});

test('a service change while choosing a batch job prevents opening its logs', async () => {
  let current = true;
  const vscode = { window: {
    showInformationMessage: async () => 'Review Jobs',
    showQuickPick: async (items) => { current = false; return items[0]; },
  }, commands: { executeCommand: () => assert.fail('stale log action') } };
  await showJobNotification(vscode, [transition('1'), transition('2')], () => current);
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

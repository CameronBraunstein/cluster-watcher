'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { requestJobHold } = require('../job-actions');
const { renderJobs } = require('../renderers');

test('hold confirmation carries running consent and cancellation sends no request', async () => {
  const calls = [];
  const client = { post: async (...args) => calls.push(args) };
  assert.equal(await requestJobHold(client, async () => false, 'a', '1', 'job', true), false);
  assert.equal(calls.length, 0);
  await requestJobHold(client, async (_message, detail) => { assert.match(detail, /stops the current execution/); return true; }, 'a b', '1.2', 'job', true);
  assert.deepEqual(calls.pop(), ['/api/v1/jobs/a%20b/1.2/hold', { stop_running: true }]);
  await requestJobHold(client, async (_message, detail) => { assert.match(detail, /Dependencies remain/); return true; }, 'a', '1', '', false);
  assert.deepEqual(calls.pop(), ['/api/v1/jobs/a/1/hold', { stop_running: false }]);
  await assert.rejects(() => requestJobHold({ post: async () => { throw new Error('now running'); } }, async () => true, 'a', '1', '', false), /now running/);
});

test('hold is before End on running, pending and depending cards for both schedulers', () => {
  for (const scheduler of ['slurm', 'condor']) {
    for (const [state, reason] of [['RUNNING', ''], ['PENDING', 'Resources'], ['PENDING', 'Dependency']]) {
      const job = { scheduler, cluster: 'a', job_id: '1', name: 'job', state, reason };
      const html = renderJobs({ jobs: [job] });
      const card = html.slice(html.indexOf('<details class="card"'));
      assert.match(card, /data-command="clusterWatcher.holdJob"/);
      assert.ok(card.indexOf('>Hold</button>') < card.indexOf('>End</a>'));
      assert.match(card, state === 'RUNNING' ? /Stop and hold: stops current execution/ : /Hold: prevent this job from starting/);
      const archived = renderJobs({ jobs: [], archived_jobs: [job] });
      assert.doesNotMatch(archived, /data-command="clusterWatcher.holdJob"/);
    }
  }
});

test('held, finished, disconnected and direct jobs do not offer Hold', () => {
  for (const fields of [{ state: 'HELD' }, { state: 'COMPLETED' }, { state: 'PENDING', reason: 'JobHeldUser' },
    { state: 'RUNNING', refresh_error: 'offline' }, { state: 'RUNNING', scheduler: 'direct' }]) {
    const html = renderJobs({ jobs: [{ cluster: 'a', job_id: '1', ...fields }] });
    assert.doesNotMatch(html, /data-command="clusterWatcher.holdJob"/);
  }
});

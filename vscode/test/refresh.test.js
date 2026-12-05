'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { RefreshCoordinator, RefreshFeedback, clusterOverviewFromJobs, initialCollectionPending, retainJobsOnFailure, refreshResultMessage } = require('../refresh');

/** Build a coordinator whose collaborators record every observable update. */
function harness(poll, refreshServer, options = {}) {
  const jobsProvider = {
    cancelling: new Set(),
    updates: [],
    checks: [],
    errors: [],
    loadings: 0,
    loading() { this.loadings += 1; },
    update(payload, checkedAt) { this.updates.push({ payload, checkedAt }); },
    checked(checkedAt) { this.checks.push(checkedAt); },
    error(error) { this.errors.push(error); },
    jobsApiDisabled() {},
  };
  const statusProvider = {
    hasSuccessfulData: false,
    payload: undefined,
    overviewUpdates: [],
    updates: [],
    checks: [],
    errors: [],
    refreshErrors: [],
    loadings: 0,
    loading() { this.loadings += 1; },
    update(payload, checkedAt) { this.payload = payload; this.hasSuccessfulData = true; this.updates.push({ payload, checkedAt }); },
    updateOverview(payload, checkedAt) { this.payload = payload; this.hasSuccessfulData = true; this.overviewUpdates.push({ payload, checkedAt }); },
    checked(checkedAt) { this.checks.push(checkedAt); },
    error(error) { this.errors.push(error); },
    refreshError(error) { this.refreshErrors.push(error); },
  };
  const monitor = {
    updates: [],
    checks: [],
    loadings: 0,
    loading() { this.loadings += 1; },
    update(payload, cancelling, checkedAt) { this.updates.push({ payload, cancelling, checkedAt }); },
    checked(checkedAt) { this.checks.push(checkedAt); },
    jobsApiDisabled() {},
    offline() {},
  };
  const coordinator = new RefreshCoordinator(
    { poll }, jobsProvider, statusProvider, monitor,
    { jobsApiDisabled: () => false, refreshSeconds: () => 15, refreshServer, ...options },
  );
  return { coordinator, jobsProvider, statusProvider, monitor };
}

test('early cluster overview counts active job groups in configuration order', () => {
  const overview = clusterOverviewFromJobs({
    clusters: [{ name: 'alpha', reachable: true }, { name: 'beta', reachable: false, error: 'Timed out' }, { name: 'empty', reachable: true }],
    jobs: [
      { cluster: 'alpha', state: 'RUNNING' },
      { cluster: 'alpha', state: 'PENDING', reason: 'Priority' },
      { cluster: 'alpha', state: 'PENDING', dependency: 'afterok:42(unfulfilled)' },
      { cluster: 'alpha', state: 'PENDING', reason: 'DependencyNeverSatisfied',
        dependency: 'afterok:41(failed)' },
      { cluster: 'alpha', state: 'HELD', scheduler: 'condor', reason: 'Missing input' },
      { cluster: 'alpha', state: 'COMPLETED' },
      { cluster: 'beta', state: 'RUNNING' },
    ],
  });

  assert.equal(overview.overview_only, true);
  assert.deepEqual(overview.clusters.map((cluster) => cluster.name), ['alpha', 'beta', 'empty']);
  assert.deepEqual(overview.clusters[0].user_jobs,
    { running: 1, pending: 1, depending: 1, held: 1, failed_dependency: 1 });
  assert.deepEqual(overview.clusters[1].user_jobs,
    { running: 1, pending: 0, depending: 0, held: 0, failed_dependency: 0 });
  assert.equal(overview.clusters[1].error, 'Timed out');
  assert.deepEqual(overview.clusters[2].user_jobs,
    { running: 0, pending: 0, depending: 0, held: 0, failed_dependency: 0 });
});

test('switching services discards in-flight responses and endpoint ETags', async () => {
  let release;
  const first = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const { coordinator, jobsProvider, monitor } = harness(async (path, etag) => {
    calls.push({ path, etag });
    return calls.length === 1 ? first : { payload: { jobs: [] }, etag: 'remote-tag' };
  });
  const stale = coordinator.refreshJobs();
  coordinator.switchEndpoint();
  const fresh = await coordinator.refreshJobs();
  release({ payload: { jobs: [{ job_id: 'old', state: 'RUNNING' }] }, etag: 'local-tag' });
  assert.equal((await stale).outcome, 'superseded');
  assert.equal(fresh.outcome, 'updated');
  assert.deepEqual(calls.map((entry) => entry.etag), [undefined, undefined]);
  assert.equal(jobsProvider.updates.length, 1);
  assert.deepEqual(monitor.updates[0].payload.jobs, []);
});

test('a failed cluster retains only its own prior jobs until it recovers', () => {
  const previous = { generated_at: '2026-11-13T10:00:00Z',
    clusters: [{ name: 'down' }, { name: 'up' }],
    jobs: [{ cluster: 'down', job_id: '1', state: 'RUNNING' },
      { cluster: 'up', job_id: '2', state: 'PENDING' }] };
  const partial = retainJobsOnFailure(previous, {
    generated_at: '2026-11-13T10:01:00Z',
    clusters: [{ name: 'down', error: 'SSH timed out', last_success_at: '2026-11-13T10:00:00Z' },
      { name: 'up' }],
    jobs: [{ cluster: 'up', job_id: '3', state: 'RUNNING' }],
  });
  assert.deepEqual(partial.jobs.map((job) => job.job_id).sort(), ['1', '3']);
  assert.equal(partial.jobs.find((job) => job.job_id === '1').refresh_error, 'SSH timed out');
  assert.equal(partial.jobs.find((job) => job.job_id === '1').last_success_at, '2026-11-13T10:00:00Z');
  assert.equal(partial.jobs.find((job) => job.job_id === '3').refresh_error, undefined);

  const recovered = retainJobsOnFailure(partial, {
    clusters: [{ name: 'down' }, { name: 'up' }], jobs: [{ cluster: 'down', job_id: '4' }],
  });
  assert.deepEqual(recovered.jobs.map((job) => job.job_id), ['4']);
  assert.equal(recovered.jobs[0].refresh_error, undefined);
});

test('a jobs API connection error keeps the existing cards with warnings', async () => {
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 2) throw new Error('connection refused');
    return { payload: { generated_at: '2026-11-13T10:00:00Z',
      clusters: [{ name: 'alpha' }], jobs: [{ cluster: 'alpha', job_id: '7', state: 'RUNNING' }] },
    etag: `jobs-${calls}` };
  });

  await state.coordinator.refreshJobs();
  assert.equal((await state.coordinator.refreshJobs()).outcome, 'error');
  assert.equal(state.jobsProvider.errors.length, 0);
  assert.equal(state.jobsProvider.updates[1].payload.jobs[0].job_id, '7');
  assert.match(state.jobsProvider.updates[1].payload.jobs[0].refresh_error, /connection refused/);
  await state.coordinator.refreshJobs();
  assert.equal(state.jobsProvider.updates[2].payload.jobs[0].refresh_error, undefined);
});

test('jobs show collapsed cluster summaries before status arrives, then status replaces them', async () => {
  let finishStatus;
  const state = harness((path) => path === '/api/v1/jobs'
    ? Promise.resolve({ payload: { clusters: [{ name: 'alpha' }], jobs: [{ cluster: 'alpha', state: 'RUNNING' }] }, etag: 'jobs-1' })
    : new Promise((resolve) => { finishStatus = resolve; }));

  const refresh = state.coordinator.refresh();
  await state.coordinator.refreshJobs();
  assert.equal(state.statusProvider.overviewUpdates.length, 1);
  assert.equal(state.statusProvider.payload.overview_only, true);
  assert.equal(state.statusProvider.payload.clusters[0].user_jobs.running, 1);
  assert.equal(state.statusProvider.updates.length, 0);

  const full = { clusters: [{ name: 'alpha', partitions: [{ name: 'gpu' }] }] };
  finishStatus({ payload: full, etag: 'status-1' });
  await refresh;
  assert.equal(state.statusProvider.payload, full);
  assert.equal(state.statusProvider.updates.length, 1);

  await state.coordinator.refreshJobs();
  assert.equal(state.statusProvider.overviewUpdates.length, 1);
  assert.equal(state.statusProvider.payload, full);
});

test('a reachable service immediately replaces stale offline indicators with loading', () => {
  const state = harness(async () => ({ payload: {}, etag: 'ready' }));

  state.coordinator.serviceReachable();

  assert.equal(state.jobsProvider.loadings, 1);
  assert.equal(state.statusProvider.loadings, 1);
  assert.equal(state.monitor.loadings, 1);
});

test('a snapshot timeout retains previously loaded Cluster Status', async () => {
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 2) throw new Error('Cluster Watcher service request timed out (/api/v1/snapshot?detail=summary)');
    return { payload: { clusters: [{ name: 'alpha' }] }, etag: `snapshot-${calls}` };
  });

  await state.coordinator.refreshStatus();
  assert.equal((await state.coordinator.refreshStatus()).outcome, 'degraded');
  assert.equal(state.statusProvider.errors.length, 0);
  assert.equal(state.statusProvider.refreshErrors.length, 1);
  assert.equal(state.statusProvider.updates.length, 1);
  assert.equal((await state.coordinator.refreshStatus()).outcome, 'updated');
  assert.equal(state.statusProvider.updates.length, 2);
});

test('a first snapshot timeout stays in loading and retries after five seconds', async () => {
  const delays = [];
  const state = harness(async () => { throw new Error('Cluster Watcher service request timed out'); },
    undefined, { setTimeout: (_callback, delay) => { delays.push(delay); return 1; } });

  assert.equal((await state.coordinator.refreshStatus()).outcome, 'loading');
  assert.equal(state.statusProvider.loadings, 1);
  assert.equal(state.statusProvider.errors.length, 0);
  assert.deepEqual(delays, [5000]);
});

test('the initial-collection 503 is loading and retries promptly without an offline state', async () => {
  const retryCallbacks = [];
  const delays = [];
  const requests = [];
  const available = [];
  const pending = Object.assign(new Error('The first cluster status collection has not completed'), { status: 503 });
  const state = harness(async (path) => {
    requests.push(path);
    if (requests.length <= 2) throw pending;
    return { payload: { source: path }, etag: path };
  }, undefined, {
    onServiceAvailable: () => available.push(true),
    setTimeout: (callback, delay) => { retryCallbacks.push(callback); delays.push(delay); return retryCallbacks.length; },
    clearTimeout: () => {},
  });

  const first = await state.coordinator.refresh();
  assert.deepEqual(first.map((result) => result.outcome), ['loading', 'loading']);
  assert.deepEqual(delays, [1000, 1000]);
  assert.deepEqual(available, [true, true]);
  assert.equal(state.monitor.loadings, 1);
  assert.equal(state.jobsProvider.loadings, 1);
  assert.equal(state.statusProvider.loadings, 1);
  assert.equal(state.monitor.updates.length, 0);
  assert.equal(state.jobsProvider.errors.length, 0);
  assert.equal(state.statusProvider.errors.length, 0);

  retryCallbacks.forEach((callback) => callback());
  await state.coordinator.refresh();
  assert.equal(state.jobsProvider.updates.length, 1);
  assert.equal(state.statusProvider.updates.length, 1);
});

test('partial startup status retries until every cluster has responded', async () => {
  const retryCallbacks = [];
  let polls = 0;
  const state = harness(async () => {
    polls += 1;
    return { payload: { clusters: [{ name: 'fast', collecting: false },
      { name: 'slow', collecting: polls === 1 }] }, etag: `status-${polls}` };
  }, undefined, {
    setTimeout: (callback, delay) => {
      assert.equal(delay, 1000);
      retryCallbacks.push(callback);
      return retryCallbacks.length;
    },
    clearTimeout: () => {},
  });

  assert.equal((await state.coordinator.refreshStatus()).outcome, 'updated');
  assert.equal(state.statusProvider.updates.length, 1);
  assert.equal(retryCallbacks.length, 1);
  retryCallbacks[0]();
  await state.coordinator.refreshStatus();
  assert.equal(state.statusProvider.updates.length, 2);
  assert.equal(retryCallbacks.length, 1);
});

test('a pre-start request failure cannot restore offline after the service becomes reachable', async () => {
  let rejectJobs;
  let rejectStatus;
  const callbacks = [];
  const state = harness((path) => new Promise((_resolve, reject) => {
    if (path === '/api/v1/jobs') rejectJobs = reject;
    else rejectStatus = reject;
  }), undefined, {
    setTimeout: (callback) => { callbacks.push(callback); return callbacks.length; },
    clearTimeout: () => {},
  });

  const first = state.coordinator.refresh();
  state.coordinator.serviceReachable();
  rejectJobs(new Error('Connection refused before startup'));
  rejectStatus(new Error('Connection refused before startup'));
  assert.deepEqual((await first).map((result) => result.outcome), ['loading', 'loading']);
  assert.equal(callbacks.length, 2);
  assert.equal(state.jobsProvider.errors.length, 0);
  assert.equal(state.statusProvider.errors.length, 0);
});

test('unrelated server errors do not enter first-load retry', async () => {
  const unexpected = Object.assign(new Error('Database unavailable'), { status: 503 });
  assert.equal(initialCollectionPending(unexpected), false);
  const state = harness(async () => { throw unexpected; }, undefined, {
    setTimeout: () => { throw new Error('should not retry'); },
  });

  const result = await state.coordinator.refreshJobs();
  assert.equal(result.outcome, 'error');
  assert.equal(state.monitor.loadings, 0);
  assert.equal(state.jobsProvider.errors.length, 1);
});

test('disposing the coordinator cancels a scheduled first-load retry', async () => {
  const cleared = [];
  const pending = Object.assign(new Error('The first cluster status collection has not completed'), { status: 503 });
  const state = harness(async () => { throw pending; }, undefined, {
    setTimeout: () => 7,
    clearTimeout: (handle) => cleared.push(handle),
  });

  await state.coordinator.refreshJobs();
  state.coordinator.dispose();

  assert.deepEqual(cleared, [7]);
});

test('My Jobs refresh polls and updates only the jobs endpoint', async () => {
  const calls = [];
  const state = harness(async (path, etag) => {
    calls.push({ path, etag });
    return { payload: { jobs: ['job-1'] }, etag: 'jobs-1' };
  });

  const first = await state.coordinator.refreshJobs();
  const second = await state.coordinator.refreshJobs();

  assert.deepEqual(calls, [
    { path: '/api/v1/jobs', etag: undefined },
    { path: '/api/v1/jobs', etag: 'jobs-1' },
  ]);
  assert.equal(state.jobsProvider.updates.length, 2);
  assert.equal(state.statusProvider.updates.length, 0);
  assert.equal(state.monitor.updates.length, 2);
  assert.equal(first.outcome, 'updated');
  assert.equal(second.outcome, 'updated');
});

test('Cluster Status refresh polls and updates only the snapshot endpoint', async () => {
  const calls = [];
  const state = harness(async (path, etag) => {
    calls.push({ path, etag });
    return { payload: { clusters: ['alpha'] }, etag: 'status-1' };
  });

  const first = await state.coordinator.refreshStatus();
  const second = await state.coordinator.refreshStatus();

  assert.deepEqual(calls, [
    { path: '/api/v1/snapshot?detail=summary', etag: undefined },
    { path: '/api/v1/snapshot?detail=summary', etag: 'status-1' },
  ]);
  assert.equal(state.statusProvider.updates.length, 2);
  assert.equal(state.jobsProvider.updates.length, 0);
  assert.equal(state.monitor.updates.length, 0);
  assert.equal(first.outcome, 'updated');
  assert.equal(second.outcome, 'updated');
});

test('combined refresh continues to poll both endpoints', async () => {
  const calls = [];
  const state = harness(async (path) => {
    calls.push(path);
    return { payload: { source: path }, etag: path };
  });

  await state.coordinator.refresh();

  assert.deepEqual(calls.sort(), ['/api/v1/jobs', '/api/v1/snapshot?detail=summary']);
  assert.equal(state.jobsProvider.updates.length, 1);
  assert.equal(state.statusProvider.updates.length, 1);
});

test('a successful API poll reveals live views before server inventory completes', async () => {
  const available = [];
  let finishServer;
  const state = harness(
    async (path) => ({ payload: { source: path }, etag: path }),
    () => new Promise((resolve) => { finishServer = resolve; }),
    { onServiceAvailable: () => available.push(true) },
  );

  const combined = state.coordinator.refresh();
  await Promise.all([state.coordinator.refreshJobs(), state.coordinator.refreshStatus()]);
  assert.deepEqual(available, [true, true]);
  finishServer({ outcome: 'updated', checkedAt: Date.now() });
  await combined;
});

test('combined and server-only refreshes include the local service inventory', async () => {
  const serverCalls = [];
  const state = harness(
    async (path) => ({ payload: { source: path }, etag: path }),
    async () => { serverCalls.push('server'); return { outcome: 'updated', checkedAt: 1 }; },
  );

  await state.coordinator.refresh();
  await state.coordinator.refreshServer();

  assert.deepEqual(serverCalls, ['server', 'server']);
});

test('overlapping refreshes share the request for each endpoint', async () => {
  const resolvers = new Map();
  const calls = [];
  const state = harness((path) => {
    calls.push(path);
    return new Promise((resolve) => resolvers.set(path, resolve));
  });

  const jobsOnly = state.coordinator.refreshJobs();
  const combined = state.coordinator.refresh();
  assert.deepEqual(calls.sort(), ['/api/v1/jobs', '/api/v1/snapshot?detail=summary']);

  resolvers.get('/api/v1/jobs')({ payload: { jobs: [] }, etag: 'jobs' });
  resolvers.get('/api/v1/snapshot?detail=summary')({ payload: { clusters: [] }, etag: 'status' });
  await Promise.all([jobsOnly, combined]);

  assert.equal(calls.filter((path) => path === '/api/v1/jobs').length, 1);
  assert.equal(calls.filter((path) => path === '/api/v1/snapshot?detail=summary').length, 1);
});

test('an unchanged jobs check updates the status-bar refresh time', async () => {
  const state = harness(async () => ({ notModified: true }));

  const result = await state.coordinator.refreshJobs();

  assert.equal(state.monitor.checks.length, 1);
  assert.equal(state.jobsProvider.checks.length, 1);
  assert.equal(state.monitor.updates.length, 0);
  assert.equal(result.outcome, 'unchanged');
});

test('manual refresh feedback spins for a perceptible minimum duration', async () => {
  let now = 1000;
  const contexts = [];
  const delays = [];
  const feedback = new RefreshFeedback(
    async (key, value) => contexts.push([key, value]),
    {
      minimumMilliseconds: 550,
      now: () => now,
      delay: async (milliseconds) => { delays.push(milliseconds); now += milliseconds; },
    },
  );

  await feedback.run('clusterWatcher.refreshingJobs', async () => { now += 75; });

  assert.deepEqual(contexts, [
    ['clusterWatcher.refreshingJobs', true],
    ['clusterWatcher.refreshingJobs', false],
  ]);
  assert.deepEqual(delays, [475]);
});

test('manual refresh messages distinguish changed and unchanged responses', () => {
  const timestamp = '08.10.2026 15:42:17';
  assert.equal(
    refreshResultMessage({ outcome: 'updated' }, timestamp),
    `Refreshed at: ${timestamp}`,
  );
  assert.equal(
    refreshResultMessage({ outcome: 'unchanged' }, timestamp),
    `Checked, but no updates at: ${timestamp}`,
  );
  assert.equal(refreshResultMessage({ outcome: 'error' }, timestamp), undefined);
});

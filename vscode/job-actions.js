'use strict';

/** Confirm a hold with identical semantics in VS Code, browser and desktop. */
async function requestJobHold(client, confirm, cluster, jobId, name, running) {
  const stopRunning = running === true;
  const label = name && name !== jobId ? `"${name}" (${jobId})` : jobId;
  const detail = stopRunning
    ? 'This stops the current execution and holds the job in the queue. Unsaved progress is lost. After release it must be scheduled again; resuming progress requires application checkpoints.'
    : 'This prevents the job from starting until it is released. Dependencies remain in place.';
  if (!await confirm(`Hold job ${label} on ${cluster}?`, detail)) return false;
  await client.post(`/api/v1/jobs/${encodeURIComponent(cluster)}/${encodeURIComponent(jobId)}/hold`, {
    stop_running: stopRunning,
  });
  return true;
}

module.exports = { requestJobHold };

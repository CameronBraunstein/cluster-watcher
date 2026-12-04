'use strict';

/** Preserve cards from clusters whose latest collection failed. */
function retainJobsOnFailure(previous, incoming, connectionError) {
  const oldJobs = previous?.jobs || [];
  const oldClusters = new Map((previous?.clusters || []).map((cluster) => [cluster.name, cluster]));
  const previousClusters = oldClusters.size ? [...oldClusters.values()]
    : [...new Set(oldJobs.map((job) => job.cluster).filter(Boolean))].map((name) => ({ name }));
  const clusters = connectionError
    ? previousClusters.map((cluster) => ({ ...cluster, reachable: false, error: String(connectionError) }))
    : (incoming.clusters || []);
  const failures = new Map(clusters.filter((cluster) => cluster.error || cluster.reachable === false)
    .map((cluster) => [cluster.name, cluster]));
  const fresh = connectionError ? [] : (incoming.jobs || []);
  const jobs = fresh.filter((job) => !failures.has(job.cluster));
  for (const [name, cluster] of failures) {
    const known = oldJobs.filter((job) => job.cluster === name);
    const source = known.length ? known : fresh.filter((job) => job.cluster === name);
    const lastSuccess = cluster.last_success_at || oldClusters.get(name)?.last_success_at
      || known[0]?.last_success_at || previous?.generated_at;
    for (const job of source) jobs.push({ ...job, refresh_error: String(cluster.error || 'Cluster disconnected'),
      last_success_at: lastSuccess });
  }
  return { ...incoming, clusters, jobs, generated_at: connectionError ? previous?.generated_at : incoming.generated_at };
}

module.exports = { retainJobsOnFailure };

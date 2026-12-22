// Honest storage capability + health report (Phase 4.2). Never derives "healthy/durable" from env vars alone and never returns credentials.
// status: not_configured | configured_unreachable | healthy | degraded | failed | local_only | durable_shared
const credsPresent = env => Boolean(env.TASK_STORE === 'turso' ? (env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) : ((env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL) && (env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN)));
const SHARED_KINDS = ['upstash-redis', 'turso-libsql'];
// Never claims missions are paused unless a pause was PERSISTED (evidence comes from quota-pause.js; process-local, so it is labelled as such).
const pauseNote = ev => !ev || (!ev.persisted && !ev.unpersisted) ? ' No mission has been recorded as paused by this server process.' : `${ev.persisted ? ` ${ev.persisted} mission(s) were saved as waiting for the service with their last checkpoint kept.` : ''}${ev.unpersisted ? ` WARNING: ${ev.unpersisted} mission(s) could NOT be saved as paused (the store rejected the write); their stored state is unchanged.` : ''} (counted by this server process only)`;
export async function describeStorage(taskStore, { env = process.env, check = true, pauseEvidence = null } = {}) {
  const a = taskStore.a; const info = taskStore.info; const wantsUpstash = env.TASK_STORE === 'upstash' || env.TASK_STORE === 'turso';
  const caps = { adapter: a.kind, usedByApplication: true, durable: a.durable === true, sharedAcrossInstances: a.sharedAcrossInstances === true ? 'global' : a.sharedAcrossInstances === 'same-host-only' ? 'same-host' : 'process', atomicCompareAndSet: typeof a.compareAndSet === 'function', listing: typeof a.list === 'function', recovery: a.durable === true };
  const configured = { requestedByEnv: wantsUpstash, sharedStoreCredentialsPresent: credsPresent(env) };
  let status; let health = null; let failureClass = null;
  if (SHARED_KINDS.includes(a.kind)) {
    if (check && typeof a.health === 'function') { health = await a.health(); failureClass = health.failureClass; status = health.reachable ? 'durable_shared' : (['storage_auth_failed', 'storage_quota_exhausted'].includes(failureClass) ? 'failed' : 'configured_unreachable'); if (health.reachable && a.lastHealth.failureClass) status = 'degraded'; }
    else status = 'configured_unreachable'; // configured but not yet verified: do NOT claim healthy
  } else if (wantsUpstash) status = 'not_configured'; // requested but the app is not using it
  else status = 'local_only';
  const labels = { not_configured: 'Not configured: shared database requested but not in use.', configured_unreachable: 'Configured, but not verified reachable.', healthy: 'Healthy.', degraded: 'Degraded: recent failures.', failed: failureClass === 'storage_quota_exhausted' ? `Failed: free-plan quota exhausted (as reported by the storage provider). Storage-dependent work cannot continue until the quota resets or the owner changes the plan.${pauseNote(pauseEvidence)}` : 'Failed: credentials rejected or store unusable.', local_only: a.durable ? 'Local-only (durable on this host only).' : 'Local-only (lost on restart).', durable_shared: 'Durable and shared across instances (verified reachable).' };
  return { status, label: labels[status], capabilities: caps, configured, health: health && { reachable: health.reachable, latencyMs: health.latencyMs, lastSuccessAt: health.lastSuccessAt, failureClass }, scope: info.scope, verifiedLive: false /* set by owner-run live test only; this report is not a live-Upstash certification */ };
}

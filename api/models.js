import { requireSession } from './_lib/auth.js';
import { getProviders, discoverProviderStatus } from './_lib/gateway.js';
import { classifyCatalogue, guidance, probeInference, probeJsonMode } from './_lib/provider-diagnosis.js';
import { getTaskStore } from './_lib/task-store.js';
import { recordCatalogue, recordInference, recordCapability } from './_lib/model-registry.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
  if (!(await requireSession(req, res))) return;
  const result = await Promise.all(getProviders().map(async provider => {
    const status = await discoverProviderStatus(provider);
    const cls = provider.keyHints?.configured && !provider.key ? 'key_unusable' : classifyCatalogue(status, provider.models);
    const wantProbe = (req.query?.probe === '1' || req.query?.probe === 'json') && status.models.length;
    const probe = wantProbe ? await probeInference(provider, status.models[0]) : null;
    if (status.catalogParsed && status.models.length) { try { await recordCatalogue(getTaskStore().a, provider.id, status.models.slice(0, 50)); } catch { /* registry write is best-effort */ } }
    if (probe) { try { await recordInference(getTaskStore().a, provider.id, status.models[0], { ok: probe.ok, latencyMs: probe.latencyMs, error: probe.class }); } catch { /* best-effort */ } }
    let jsonProbe = null;
    if (probe?.ok && req.query?.probe === 'json') { jsonProbe = await probeJsonMode(provider, status.models[0]); try { await recordCapability(getTaskStore().a, provider.id, status.models[0], 'json_mode', { ok: jsonProbe.ok, evidence: jsonProbe.evidence }); } catch { /* best-effort */ } }
    return {
      diagnosis: { class: cls, guidance: guidance(cls), keyHints: provider.keyHints, inference: probe || { status: 'NOT_TESTED', note: 'Add ?probe=1 to run one real chat completion.' }, ...(jsonProbe ? { jsonMode: jsonProbe } : {}) },
      id: provider.id,
      name: provider.name,
      configured: true,
      priority: provider.priority,
      models: status.models,
      source: status.source,
      catalogReachable: status.catalogReachable,
      catalogParsed: status.catalogParsed,
      usedLiveCatalogue: status.usedLiveCatalogue,
      catalogueStatus: status.catalogueStatus,
      httpStatus: status.httpStatus,
      verified: status.verified,
      fallbackUsed: status.fallbackUsed,
      fallbackReason: status.fallbackReason,
      inferenceTested: false
    };
  }));
  return res.status(200).json({ providers: result });
}

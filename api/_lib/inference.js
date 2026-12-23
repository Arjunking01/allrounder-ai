import { routeAttempts } from './model-router.js';
import { listRegistry, recordInference, recordUsage } from './model-registry.js';
import { getProviders, requestTimeout, readJsonLimited, discoverProviderStatus, buildProviderAttempts, isProviderWideFailure, extractContent, sanitizeUsage, safeFailureKind } from './gateway.js';

// Shared provider routing used by /api/chat AND /api/core-task. Single implementation: no per-agent provider system.
// MAX_ATTEMPTS bounds UPSTREAM INFERENCE CALLS per request (discovery is separate: one /models call per provider).
const MAX_ATTEMPTS = 4;
const MAX_CANDIDATES = 12;
const respond = (status, body) => ({ status, body });
// Combine caller cancellation with the per-attempt timeout (AbortSignal.any needs Node >= 20.3; fallback keeps Node 18 working).
function withAbort(timeoutMs, signal) {
  const t = AbortSignal.timeout(timeoutMs); if (!signal) return t;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([t, signal]);
  const ac = new AbortController(); const f = () => ac.abort(); t.addEventListener('abort', f, { once: true }); signal.addEventListener('abort', f, { once: true }); if (signal.aborted) ac.abort(); return ac.signal;
}
/**
 * Manual selection check, shared by runInference (chat + CORE agents) and /api/core-task (fail fast, before a task is created).
 * The exact provider+model must exist in that provider's catalogue/allowlist. Nothing is substituted; nothing is sent.
 */
export async function checkManualSelection(providerId, model) {
  const providers = getProviders();
  if (!providers.length) return { ok: false, status: 503, body: { error: 'No AI gateway is configured. Add an authorized gateway URL and credentials in server environment variables.', code: 'not_configured' } };
  const provider = providers.find(item => item.id === providerId);
  if (!provider) return { ok: false, status: 400, body: { error: 'That provider is not configured.', code: 'provider_unavailable' } };
  const status = await discoverProviderStatus(provider);
  if (!status.models.includes(model)) return { ok: false, status: 400, body: { error: 'That model is not available in the selected provider catalogue or configured model allowlist. Nothing was sent and no other model was tried.', code: 'model_unavailable', catalogueStatus: status.catalogueStatus, retryable: true } };
  return { ok: true, attempt: { provider, model, verified: status.verified, source: status.source } };
}
/** Returns { status, body } exactly as /api/chat responds. Manual mode never substitutes another model. */
export async function runInference({ messages, mode, providerId, model, temperature, maxTokens, deadline = Date.now() + 55000, signal, registry = null, requires = [], prefers = [], avoid = [], tier = null, strongModels = [], modelPreferences = [] }) {
  if (signal?.aborted) return respond(499, { error: 'Cancelled before any request was sent.', code: 'cancelled' });
  const providers = getProviders();
  if (!providers.length) return respond(503, { error: 'No AI gateway is configured. Add an authorized gateway URL and credentials in server environment variables.' });

  let attempts = []; let routingDecision = null;
  if (mode === 'manual') {
    const sel = await checkManualSelection(providerId, model);
    if (!sel.ok) return respond(sel.status, sel.body);
    attempts = [sel.attempt];
  } else {
    const discovered = await Promise.all(providers.map(async provider => {
      const status = await discoverProviderStatus(provider);
      return { provider, models: status.models, source: status.source, usedLiveCatalogue: status.usedLiveCatalogue, verified: status.verified };
    }));
    // Prefer live-catalogue providers, then any with models, then priority.
    discovered.sort((a, b) => {
      const aLive = a.usedLiveCatalogue ? 0 : 1;
      const bLive = b.usedLiveCatalogue ? 0 : 1;
      if (aLive !== bLive) return aLive - bLive;
      const aHas = a.models.length > 0 ? 0 : 1;
      const bHas = b.models.length > 0 ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      return (a.provider.priority ?? 50) - (b.provider.priority ?? 50);
    });
    attempts = buildProviderAttempts(discovered, MAX_CANDIDATES);
    if (registry && attempts.length) {
      try { const routed = routeAttempts(attempts, await listRegistry(registry), { requires, prefers, avoid, tier, strongModels, modelPreferences }); if (routed.blocked) return respond(422, { error: routed.blocked.message, code: routed.blocked.code }); attempts = routed.attempts; routingDecision = routed.decision && { ...routed.decision, independent: routed.independent }; }
      catch (re) { if (re?.code === 'storage_quota_exhausted') return respond(503, { error: 'Storage quota is exhausted; no model call was started because its result could not be recorded.', code: 'storage_quota_exhausted', retryable: false }); /* registry unreadable (not quota): fall back to unordered attempts but never claim evidence */ if (requires.length) return respond(422, { error: 'Capability evidence is unavailable, so a capability-dependent task was not routed.', code: 'no_verified_model' }); }
    }
    if (!attempts.length) return respond(503, { error: 'No model IDs are available for automatic routing. Set FREELLMAPI_MODELS / OMNIROUTE_MODELS (or equivalent) in server environment variables, or check each gateway’s /models endpoint. A reachable gateway does not guarantee working inference.', code: 'no_candidates', providers: discovered.map(item => ({ providerId: item.provider.id, source: item.source })), retryable: true });
  }

  const errors = [];
  const skippedProviders = new Set();
  
  let executed = 0;
  for (const attempt of attempts) {
    if (executed >= MAX_ATTEMPTS) break;
    if (signal?.aborted) return respond(499, { error: 'Cancelled.', code: 'cancelled' });
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    const { provider, model: candidate } = attempt;
    if (skippedProviders.has(provider.id)) continue;
    executed++;
    const t0 = Date.now(); const rec = (ok, why) => (registry ? recordInference(registry, provider.id, candidate, { ok, latencyMs: Date.now() - t0, error: why }).catch(() => {}) : null);
    const timeout = Math.min(requestTimeout(), remaining - 500);
    try {
      const response = await fetch(`${provider.base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(provider.key ? { Authorization: `Bearer ${provider.key}` } : {}) },
        body: JSON.stringify({ model: candidate, messages, temperature, ...(Number.isInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}) }),
        signal: withAbort(timeout, signal)
      });
      if (!response.ok) {
        const kind = `http_${response.status}`;
        await response.body?.cancel?.().catch(() => {});
        errors.push({ providerId: provider.id, model: candidate, kind }); await rec(false, typeof kind === 'string' ? kind : 'failed');
        if (mode === 'manual') break;
        if (isProviderWideFailure(kind)) skippedProviders.add(provider.id);
        continue;
      }
      const data = await readJsonLimited(response, 1024 * 1024);
      const content = extractContent(data);
      if (typeof content !== 'string' || !content.trim() || content.length > 120000) {
        errors.push({ providerId: provider.id, model: candidate, kind: typeof content === 'string' && content.length > 120000 ? 'response_too_large' : 'empty_response' }); await rec(false, typeof kind === 'string' ? kind : 'failed');
        if (mode === 'manual') break;
        continue;
      }
      await rec(true); if (registry) await recordUsage(registry, provider.id, candidate, sanitizeUsage(data.usage)).catch(() => {});
      return respond(200, { routingDecision, content, provider: provider.name, providerId: provider.id, model: candidate, usage: sanitizeUsage(data.usage), fallbackCount: errors.length, routing: mode, catalogueVerified: Boolean(attempt.verified), catalogueSource: attempt.source || null, inferenceVerified: true });
    } catch (error) {
      if (signal?.aborted) return respond(499, { error: 'Cancelled.', code: 'cancelled' });
      const kind = safeFailureKind(error);
      errors.push({ providerId: provider.id, model: candidate, kind }); await rec(false, typeof kind === 'string' ? kind : 'failed');
      if (mode === 'manual') break;
      // Network/timeout are not provider-wide permanent; keep trying other models/providers.
    }
  }
  return respond(502, { error: 'All eligible model attempts failed. Your prompt remains in this chat. Check provider quota, model availability, gateway credentials and that ENABLE_VERCEL_AI_GATEWAY is only set when the Vercel gateway is intentionally used.' + (mode === 'manual' ? ' Manual mode: no other model was tried; retry or choose another model.' : ''), code: 'all_attempts_failed', retryable: true, attempts: errors });
}

import { sanitizeKey } from './key-sanitize.js';
const DEFINITIONS = [
  { id: 'vercel', name: 'Vercel AI Gateway', baseEnv: 'AI_GATEWAY_BASE_URL', keyEnv: 'AI_GATEWAY_API_KEY', modelsEnv: 'AI_GATEWAY_MODELS', priorityEnv: 'AI_GATEWAY_PRIORITY', defaultPriority: 9 },
  { id: 'freellmapi', name: 'FreeLLMAPI', baseEnv: 'FREELLMAPI_BASE_URL', keyEnv: 'FREELLMAPI_API_KEY', modelsEnv: 'FREELLMAPI_MODELS', priorityEnv: 'FREELLMAPI_PRIORITY', defaultPriority: 1 },
  { id: 'omniroute', name: 'OmniRoute', baseEnv: 'OMNIROUTE_BASE_URL', keyEnv: 'OMNIROUTE_API_KEY', modelsEnv: 'OMNIROUTE_MODELS', priorityEnv: 'OMNIROUTE_PRIORITY', defaultPriority: 2 },
  { id: 'custom', name: 'Custom gateway', baseEnv: 'CUSTOM_GATEWAY_BASE_URL', keyEnv: 'CUSTOM_GATEWAY_API_KEY', modelsEnv: 'CUSTOM_GATEWAY_MODELS', priorityEnv: 'CUSTOM_GATEWAY_PRIORITY', defaultPriority: 3 }
];

export function availableModelIds(catalog, limit = 30) {
  if (!Array.isArray(catalog?.data)) return [];
  const seen = new Set();
  const ids = [];
  for (const item of catalog.data) {
    if (!item || typeof item !== 'object' || item.available === false) continue;
    const id = item.id;
    if (typeof id !== 'string' || !id.length || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}

export function selectAvailableModels(catalog, configuredModels = []) {
  if (!Array.isArray(configuredModels) || configuredModels.length === 0) return availableModelIds(catalog);
  const available = new Set(availableModelIds(catalog, 1000));
  return [...new Set(configuredModels)].filter(id => available.has(id)).slice(0, 30);
}

/**
 * Catalogue-failure decision matrix (Phase 2.0.7).
 *
 * A /models catalogue is NOT an inference guarantee, and a failing catalogue does not prove
 * inference is down. The matrix below decides whether an explicitly configured allowlist
 * may be offered as UNVERIFIED candidates. Fallback candidates are never labelled live.
 *
 *  condition                      fallback  rationale
 *  ------------------------------ --------- ---------------------------------------------------
 *  network error / timeout        yes       catalogue unreachable; inference path is independent
 *  HTTP 404 / 405 / 501           yes       catalogue route unsupported (common on gateways)
 *  HTTP 408 / 429 / 500-599       yes       transient catalogue outage / rate limit; chat loop
 *                                           classifies the real inference result and is bounded
 *  HTTP 401 / 402 / 403           NO        credentials rejected / forbidden / payment needed;
 *                                           the same bearer key is used for inference
 *  any other non-2xx              NO        ambiguous; do not guess
 *  200 + invalid JSON             NO        provider answered with garbage; never restore config
 *  200 + invalid schema           NO        same
 *  200 + empty catalogue          NO        valid-but-empty must not resurrect stale model IDs
 *  200 + empty intersection       NO        configured IDs are not offered by the live catalogue
 *  response too large             NO        treated as invalid catalogue
 */
export function catalogueFallbackPolicy(kind) {
  if (kind === 'catalogue_timeout' || kind === 'catalogue_network_error') return { allow: true, reason: 'catalogue_unreachable' };
  const match = /^catalogue_http_(\d{3})$/.exec(kind || '');
  if (!match) return { allow: false, reason: 'catalogue_invalid' };
  const status = Number(match[1]);
  if ([404, 405, 501].includes(status)) return { allow: true, reason: 'catalogue_route_unsupported' };
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return { allow: true, reason: 'catalogue_temporarily_unavailable' };
  return { allow: false, reason: 'catalogue_rejected' };
}

export async function discoverProviderStatus(provider, timeoutMs = 4500) {
  const configured = [...new Set(Array.isArray(provider?.models) ? provider.models : [])];
  const result = {
    models: [],
    source: 'none',
    catalogueStatus: 'catalogue_not_checked',
    httpStatus: null,
    catalogReachable: false,
    catalogParsed: false,
    usedLiveCatalogue: false,
    verified: false,
    fallbackUsed: false,
    fallbackReason: null,
    inferenceTested: false
  };
  let failure = null;
  try {
    const response = await fetch(`${provider.base}/models`, {
      headers: provider.key ? { Authorization: `Bearer ${provider.key}` } : {},
      signal: AbortSignal.timeout(timeoutMs)
    });
    result.httpStatus = response.status;
    result.catalogReachable = true;
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      failure = `catalogue_http_${response.status}`;
    } else {
      let data;
      try {
        data = await readJsonLimited(response, 256 * 1024);
      } catch (error) {
        const kind = safeFailureKind(error);
        failure = kind === 'invalid_json' ? 'catalogue_invalid_json'
          : kind === 'response_too_large' ? 'catalogue_response_too_large'
          : kind === 'timeout' ? 'catalogue_timeout' : 'catalogue_network_error';
      }
      if (!failure) {
        const items = data?.data;
        const wellFormed = Array.isArray(items) && (items.length === 0 || items.some(item => item && typeof item === 'object' && typeof item.id === 'string'));
        if (!wellFormed) {
          failure = 'catalogue_invalid_schema';
        } else {
          result.catalogParsed = true;
          const live = selectAvailableModels(data, configured);
          result.catalogueStatus = 'catalogue_ok';
          if (live.length) {
            result.models = live;
            result.source = configured.length ? 'live_intersect_allowlist' : 'live_catalogue';
            result.usedLiveCatalogue = true;
            result.verified = true;
          } else {
            // Valid catalogue with nothing usable: never resurrect stale configured IDs.
            result.source = configured.length && availableModelIds(data, 1).length ? 'live_empty_intersection' : 'live_empty';
          }
          return result;
        }
      }
    }
  } catch (error) {
    failure = safeFailureKind(error) === 'timeout' ? 'catalogue_timeout' : 'catalogue_network_error';
  }
  result.catalogueStatus = failure;
  const policy = catalogueFallbackPolicy(failure);
  if (policy.allow && configured.length) {
    // Explicitly configured models, NOT confirmed by any catalogue. Never labelled live.
    result.models = configured.slice(0, 30);
    result.source = 'configured_allowlist_offline';
    result.fallbackUsed = true;
    result.fallbackReason = policy.reason;
  } else {
    result.source = failure;
  }
  return result;
}

export async function discoverProviderModels(provider, timeoutMs = 4500) {
  const status = await discoverProviderStatus(provider, timeoutMs);
  return status.models;
}

export function isProviderWideFailure(kind) {
  // 401/402 are credential/billing failures; every model on that provider will almost certainly fail.
  // 403 is ambiguous (account-wide vs model-specific), so it is NOT provider-wide.
  return kind === 'http_401' || kind === 'http_402';
}

export function isRetryableFailure(kind) {
  return ['timeout', 'network', 'http_408', 'http_429', 'http_500', 'http_502', 'http_503', 'http_504', 'provider_error'].includes(kind);
}

/**
 * Build a bounded, de-duplicated attempt list.
 * Live-verified providers form tier 0 and always precede unverified configured candidates (tier 1).
 * Within a tier, providers are interleaved round-robin (provider diversity) in the order supplied.
 */
export function buildProviderAttempts(catalogues, limit = 4) {
  const attempts = [];
  const seen = new Set();
  for (const tier of [true, false]) {
    const group = catalogues.filter(item => Boolean(item.verified ?? item.usedLiveCatalogue) === tier);
    const maxModels = Math.max(0, ...group.map(item => item.models.length));
    for (let modelIndex = 0; modelIndex < maxModels && attempts.length < limit; modelIndex++) {
      for (const item of group) {
        const model = item.models[modelIndex];
        const key = `${item.provider.id}\u0000${model}`;
        if (model && !seen.has(key)) {
          seen.add(key);
          attempts.push({ provider: item.provider, model, verified: tier, source: item.source });
        }
        if (attempts.length >= limit) break;
      }
    }
  }
  return attempts.slice(0, limit);
}

export function extractContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content.filter(part => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string').map(part => part.text);
    return parts.length ? parts.join('') : null;
  }
  return null;
}

export function sanitizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const out = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (Number.isFinite(usage[key]) && usage[key] >= 0) out[key] = usage[key];
  }
  return Object.keys(out).length ? out : null;
}

export function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) return null;
    return url.toString().replace(/\/$/, '');
  } catch { return null; }
}

export function getProviders(env = process.env) {
  const gatewayEnabled = env.ENABLE_VERCEL_AI_GATEWAY === 'true';
  return DEFINITIONS.flatMap(def => {
    if (def.id === 'vercel' && !gatewayEnabled) return [];
    let base = env[def.baseEnv];
    if (def.id === 'vercel') base ||= 'https://ai-gateway.vercel.sh/v1';
    base = normalizeBaseUrl(base);
    if (!base) return [];
    const rawPriority = Number(env[def.priorityEnv]);
    const priority = Number.isFinite(rawPriority) && rawPriority >= 0 && rawPriority <= 100 ? rawPriority : def.defaultPriority;
    return [{ id: def.id, name: def.name, base, ...(() => { const sk = sanitizeKey(def.id === 'vercel' ? (env.AI_GATEWAY_API_KEY || env.VERCEL_OIDC_TOKEN || '') : (env[def.keyEnv] || '')); return { key: sk.key, keyHints: sk.hints }; })(), models: String(env[def.modelsEnv] || '').split(',').map(s => s.trim()).filter(Boolean).filter((s, i, arr) => arr.indexOf(s) === i).slice(0, 30), priority }];
  }).sort((a, b) => a.priority - b.priority);
}

export function validateChatInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid request body.' };
  const { messages, mode = 'auto', providerId, model, temperature = 0.7 } = body;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 60) return { error: 'Send between 1 and 60 messages.' };
  let total = 0;
  for (const message of messages) {
    if (!message || typeof message !== 'object' || !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string') return { error: 'Invalid message format.' };
    if (message.content.length > 20000) return { error: 'Each message must be 20,000 characters or fewer.' };
    total += message.content.length;
  }
  if (total > 60000) return { error: 'The combined message content is too large (60,000 characters maximum).' };
  if (!['auto', 'manual'].includes(mode)) return { error: 'Invalid routing mode.' };
  if (mode === 'manual' && (typeof providerId !== 'string' || providerId.length > 40 || typeof model !== 'string' || !model.trim() || model.length > 200)) return { error: 'Choose a configured provider and model.' };
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 1.5) return { error: 'Temperature must be a number between 0 and 1.5.' };
  const cleanMessages = messages.map(({ role, content }) => ({ role, content }));
  return { value: { messages: cleanMessages, mode, providerId, model, temperature } };
}

export async function readJsonLimited(response, maxBytes = 1024 * 1024) {
  let text = '';
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error('Upstream response too large.'), { code: 'response_too_large' });
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally { reader.releaseLock?.(); }
  } else {
    text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw Object.assign(new Error('Upstream response too large.'), { code: 'response_too_large' });
  }
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('Invalid upstream JSON.'), { code: 'invalid_json' }); }
}

export function safeFailureKind(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (error?.code === 'response_too_large') return 'response_too_large';
  if (error?.code === 'invalid_json') return 'invalid_json';
  if (error?.name === 'TypeError') return 'network';
  return 'provider_error';
}

export function requestTimeout(env = process.env) {
  const n = Number(env.AI_TIMEOUT_MS || 12000);
  return Number.isFinite(n) ? Math.min(15000, Math.max(3000, n)) : 12000;
}

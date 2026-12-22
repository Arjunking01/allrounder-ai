// Secret-safe provider diagnosis. Never returns, logs or echoes a key; only shape hints (booleans/length).
import { readJsonLimited, safeFailureKind } from './gateway.js';
import { sanitizeKey } from './key-sanitize.js';
export { sanitizeKey };
const GUIDE = {
  key_unusable: 'FREELLMAPI_API_KEY is set but unusable after cleanup (contains inner whitespace or non-ASCII characters), so NO credential was sent. Re-enter the key in Vercel without spaces or line breaks and redeploy.',
  gateway_unreachable: 'The server could not reach the gateway (DNS, network or the host is down). Check that FreeLLMAPI is running and the URL is correct.',
  tunnel_or_origin_down: 'A Cloudflare tunnel answered but the origin behind it is not responding (typical when Termux/FreeLLMAPI stopped or the Quick Tunnel was restarted and the URL changed). Restart FreeLLMAPI and the tunnel, then update FREELLMAPI_BASE_URL if the URL changed.',
  auth_rejected: 'The gateway rejected the API key (HTTP 401/403). The URL is reachable. Check that FREELLMAPI_API_KEY is the unified key from that FreeLLMAPI instance (not a provider key), that the Vercel value has no extra characters, and that the environment (Production/Preview) actually has it and was redeployed after the change.',
  invalid_catalogue: 'The gateway answered but /models was not a valid OpenAI-style catalogue. Confirm the base URL ends with /v1 and points at FreeLLMAPI.',
  empty_catalogue: 'The gateway answered with an empty model list. Enable models/providers in FreeLLMAPI.',
  allowlist_mismatch: 'The catalogue is valid but none of the models in FREELLMAPI_MODELS appear in it. Fix the allowlist or clear it to use the live catalogue.',
  rate_limited: 'The gateway or its upstream provider is rate limited. Wait and retry.',
  provider_failure: 'The gateway reported a temporary upstream failure.',
  catalogue_ok: 'Catalogue OK. This does NOT prove inference works.',
  inference_ok: 'A real chat completion returned text.',
  inference_failed: 'The catalogue works but a real chat completion failed.'
};
export const guidance = cls => GUIDE[cls] || '';
export function classifyCatalogue(status, configuredModels = []) {
  const s = String(status?.catalogueStatus || ''), http = status?.httpStatus;
  if (s === 'catalogue_ok') { if (status.models?.length) return 'catalogue_ok'; return configuredModels.length ? 'allowlist_mismatch' : 'empty_catalogue'; }
  if (http === 401 || http === 403) return 'auth_rejected';
  if (http === 429) return 'rate_limited';
  if (http === 530 || http === 502 || http === 504 || http === 521 || http === 522 || http === 523 || http === 524) return 'tunnel_or_origin_down';
  if (http >= 500) return 'provider_failure';
  if (s === 'catalogue_invalid_json' || s === 'catalogue_invalid_schema' || http === 404) return 'invalid_catalogue';
  if (s === 'catalogue_timeout' || s === 'catalogue_network_error' || !status?.catalogReachable) return 'gateway_unreachable';
  return 'invalid_catalogue';
}
/** One tiny REAL chat completion (explicit opt-in). Only this proves inference. Sends no user data. */
export async function probeInference(provider, model, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(`${provider.base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(provider.key ? { Authorization: `Bearer ${provider.key}` } : {}) }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 8, temperature: 0 }), signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { await r.body?.cancel?.().catch(() => {}); const cls = r.status === 401 || r.status === 403 ? 'auth_rejected' : r.status === 429 ? 'rate_limited' : r.status >= 500 ? 'provider_failure' : 'inference_failed'; return { ok: false, class: cls, httpStatus: r.status, latencyMs: Date.now() - t0, guidance: GUIDE[cls] }; }
    const data = await readJsonLimited(r, 256 * 1024); const text = data?.choices?.[0]?.message?.content;
    return typeof text === 'string' && text.trim() ? { ok: true, class: 'inference_ok', model, latencyMs: Date.now() - t0, guidance: GUIDE.inference_ok } : { ok: false, class: 'inference_failed', reason: 'empty_or_unparseable_response', latencyMs: Date.now() - t0, guidance: GUIDE.inference_failed };
  } catch (e) { const k = safeFailureKind(e); return { ok: false, class: k === 'timeout' ? 'gateway_unreachable' : 'gateway_unreachable', reason: k, latencyMs: Date.now() - t0, guidance: GUIDE.gateway_unreachable }; }
}

/** Real JSON-mode probe: needs a parseable JSON object with the exact expected key. A plain text answer proves nothing about JSON mode. */
export async function probeJsonMode(provider, model, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  try {
    const r = await fetchImpl(`${provider.base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(provider.key ? { Authorization: `Bearer ${provider.key}` } : {}) }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Return only this JSON object: {"ok":true,"n":7}' }], max_tokens: 24, temperature: 0, response_format: { type: 'json_object' } }), signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { await r.body?.cancel?.().catch(() => {}); return { ok: false, evidence: `HTTP ${r.status} with response_format json_object` }; }
    const data = await readJsonLimited(r, 256 * 1024); const text = data?.choices?.[0]?.message?.content;
    let obj = null; try { obj = JSON.parse(String(text).trim()); } catch { /* not JSON */ }
    return obj && obj.ok === true && obj.n === 7 ? { ok: true, evidence: 'returned exactly {"ok":true,"n":7} as parseable JSON under response_format json_object' } : { ok: false, evidence: 'response was not the expected parseable JSON object' };
  } catch (e) { return { ok: false, evidence: `request failed: ${safeFailureKind(e)}` }; }
}

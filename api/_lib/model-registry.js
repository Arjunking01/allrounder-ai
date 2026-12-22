// Honest model capability registry. Evidence-only: nothing is inferred from a model name. Backed by the shared adapter contract.
// Status ladder: CONFIGURED < CATALOGUE_DISCOVERED < INFERENCE_TESTED < CAPABILITY_VERIFIED ; UNAVAILABLE after a failed test.
export const CAPS = ['json_mode', 'tool_calling', 'vision', 'streaming'];
const key = (p, m) => `modelreg:${String(p).slice(0, 40)}:${String(m).slice(0, 100)}`;
const blank = (p, m) => ({ providerId: p, modelId: m, catalogueSeenAt: null, inference: { status: 'NOT_TESTED', at: null, latencyMs: null, error: null }, capabilities: Object.fromEntries(CAPS.map(c => [c, { status: 'NOT_TESTED', at: null, evidence: null }])), contextLimit: null });
async function update(adapter, p, m, fn) {
  for (let i = 0; i < 4; i++) {
    const cur = await adapter.get(key(p, m)); const next = fn(structuredClone(cur?.value || blank(p, m)));
    const r = cur ? await adapter.compareAndSet(key(p, m), cur.version, next) : await adapter.putIfAbsent(key(p, m), next);
    if (r?.ok) return next;
  }
  throw new Error('model registry update conflict');
}
export const recordCatalogue = (a, p, models, at = Date.now()) => Promise.all(models.map(m => update(a, p, m, e => ({ ...e, catalogueSeenAt: at }))));
export const recordInference = (a, p, m, { ok, latencyMs = null, error = null, at = Date.now() }) => update(a, p, m, e => ({ ...e, inference: { status: ok ? 'PASS' : 'FAIL', at, latencyMs, error: ok ? null : String(error || 'failed').slice(0, 120) } }));
/** Persistent per-model token accounting (durable only as far as the adapter is). Counts only usage the provider actually reported. */
export const recordUsage = (a, p, m, usage) => update(a, p, m, e => { const u = e.usage || { calls: 0, reportedCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }; u.calls += 1; if (usage) { u.reportedCalls += 1; u.promptTokens += usage.prompt_tokens || 0; u.completionTokens += usage.completion_tokens || 0; u.totalTokens += usage.total_tokens || ((usage.prompt_tokens || 0) + (usage.completion_tokens || 0)); } return { ...e, usage: u }; });
/** A capability may only be recorded with concrete evidence from a real probe of THAT capability (a plain text reply never proves tool calling, JSON mode or vision). */
export const recordCapability = async (a, p, m, cap, { ok, evidence, at = Date.now() }) => { if (!CAPS.includes(cap)) throw new Error('unknown capability'); if (!evidence) throw new Error('evidence required'); return update(a, p, m, e => { e.capabilities[cap] = { status: ok ? 'PASS' : 'FAIL', at, evidence: String(evidence).slice(0, 160) }; return e; }); };
export function statusOf(e) {
  if (!e) return 'CONFIGURED';
  if (e.inference.status === 'FAIL') return 'UNAVAILABLE';
  if (e.inference.status === 'PASS') return Object.values(e.capabilities).some(c => c.status === 'PASS') ? 'CAPABILITY_VERIFIED' : 'INFERENCE_TESTED';
  return e.catalogueSeenAt ? 'CATALOGUE_DISCOVERED' : 'CONFIGURED';
}
export async function listRegistry(a) { return (await a.list('modelreg:', 500)).map(r => ({ ...r.value, status: statusOf(r.value) })); }
/** Capability-aware choice: only models with PASS evidence for every required capability AND a passing inference; never guesses. */
export function eligibleModels(entries, requires = []) { return entries.filter(e => e.inference.status === 'PASS' && requires.every(c => e.capabilities[c]?.status === 'PASS')); }

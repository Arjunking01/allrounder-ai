// Evidence-based routing. Reads the model registry; never infers capability from a model name.
// requires = HARD (no verified model → honest block). prefers = SOFT (verified models first; unverified still allowed). avoid = reviewer independence.
const k = (p, m) => `${p}\u0000${m}`;
/** Per-agent needs. Hard needs only where the task cannot work without the capability; JSON output is a soft preference because schemas are validated deterministically afterwards. */
export const AGENT_NEEDS = {
  planning: { prefers: ['json_mode'] }, verification: { prefers: ['json_mode'], independent: true },
  core: {}, research: {}, coding: {}, debugging: {}
};
/** Tier = how a task is routed. strong = owner-declared strong models first (ALLROUNDER_STRONG_MODELS); economical = verified fast non-declared models first. No benchmark is invented: a tier without declaration falls back to evidence ordering. */
export const TIER_NAMES = ['strong', 'economical'];
export const parseStrongModels = (raw = '') => String(raw).split(',').map(x => x.trim()).filter(Boolean).slice(0, 30);
export function routeAttempts(attempts, entries = [], { requires = [], prefers = [], avoid = [], tier = null, strongModels = [], now = Date.now(), failCooldownMs = 5 * 60 * 1000 } = {}) {
  const idx = new Map(entries.map(e => [k(e.providerId, e.modelId), e]));
  const info = attempts.map((a, i) => { const e = idx.get(k(a.provider.id, a.model)); const has = c => e?.capabilities?.[c]?.status === 'PASS';
    return { a, i, e, inferPass: e?.inference?.status === 'PASS', failedRecently: e?.inference?.status === 'FAIL' && now - (e.inference.at || 0) < failCooldownMs, has, lat: e?.inference?.latencyMs ?? Infinity, avoided: avoid.includes(k(a.provider.id, a.model)), declaredStrong: strongModels.includes(a.model) || strongModels.includes(`${a.provider.id}:${a.model}`) }; });
  const tierRank = x => (tier === 'strong' ? (x.declaredStrong ? 0 : 1) : tier === 'economical' ? (x.declaredStrong ? 1 : 0) : 0);
  let pool = info;
  if (requires.length) {
    pool = info.filter(x => x.inferPass && requires.every(x.has));
    if (!pool.length) return { attempts: [], blocked: { code: 'no_verified_model', message: `No configured model has verified evidence for: ${requires.join(', ')}. Run a capability probe first; unverified models are never used for capability-dependent work.` }, decision: null, independent: null };
  }
  let note = null; const healthy = pool.filter(x => !x.failedRecently);
  if (healthy.length) pool = healthy; else if (pool.length) note = 'all candidates failed recently; retrying within the bounded attempt limit';
  const ordered = [...pool].sort((x, y) => (x.avoided - y.avoided) || (y.inferPass - x.inferPass) || (prefers.filter(y.has).length - prefers.filter(x.has).length) || (tierRank(x) - tierRank(y)) || (x.lat - y.lat) || (x.i - y.i));
  const top = ordered[0];
  const reason = top ? [top.inferPass ? 'inference verified' : 'no inference evidence (unknown)', ...(requires.length ? [`verified: ${requires.join(', ')}`] : []), ...prefers.filter(top.has).map(c => `preferred ${c} verified`), tier ? `tier ${tier}${strongModels.length ? (top.declaredStrong ? ' (owner-declared strong model)' : ' (not declared strong)') : ' (no strong models declared: evidence order only)'}` : null, top.lat !== Infinity ? `latency ${top.lat}ms` : null, note].filter(Boolean).join('; ') : null;
  return { attempts: ordered.map(x => x.a), blocked: null, decision: top ? { providerId: top.a.provider.id, model: top.a.model, reason } : null, independent: avoid.length ? !top?.avoided : null };
}

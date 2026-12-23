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
export const DOMAINS = Object.freeze(['coding', 'research', 'outreach_writing', 'study_math', 'design_demo', 'general']);
export const DOMAIN_MODEL_PREFERENCES = Object.freeze({
  coding: Object.freeze({ strong: Object.freeze(['qwen3-coder-480b-a35b-instruct', 'claude-sonnet-4-5', 'deepseek-v4-pro', 'gpt-4.1']), economical: Object.freeze(['qwen3-coder-30b-a3b-instruct', 'deepseek-v4-flash', 'qwen3.8-27b']) }),
  design_demo: Object.freeze({ strong: Object.freeze(['qwen3-coder-480b-a35b-instruct', 'claude-sonnet-4-5', 'deepseek-v4-pro', 'gpt-4.1']), economical: Object.freeze(['qwen3-coder-30b-a3b-instruct', 'deepseek-v4-flash', 'qwen3.8-27b']) }),
  study_math: Object.freeze({ strong: Object.freeze(['deepseek-v4-pro', 'claude-opus-4-5', 'gpt-4.1']), economical: Object.freeze(['gemini-2.5-flash', 'qwen3.8-27b', 'llama-3.3-70b-instruct']) }),
  research: Object.freeze({ strong: Object.freeze(['deepseek-v4-pro', 'claude-opus-4-5', 'gpt-4.1']), economical: Object.freeze(['gemini-2.5-flash', 'qwen3.8-27b', 'llama-3.3-70b-instruct']) }),
  outreach_writing: Object.freeze({ strong: Object.freeze(['claude-sonnet-4-5', 'gpt-4.1', 'claude-opus-4-5']), economical: Object.freeze(['gpt-4.1-mini', 'gemini-2.5-flash', 'mistral-small-3.2-24b-instruct-2506']) }),
  general: Object.freeze({ strong: Object.freeze([]), economical: Object.freeze([]) })
});

export function classifyDomain(goal) {
  const text = String(goal || '').toLowerCase();
  if (/\b(?:equation|algebra|calculus|geometry|math(?:ematics)?|prove|solve|derivative|integral|statistics)\b/.test(text)) return 'study_math';
  if (/\b(?:outreach|whatsapp|follow[- ]?up|client reply|prospect|sales message|cold email|write to a client)\b/.test(text)) return 'outreach_writing';
  if (/\b(?:design|mockup|mock-up|landing page|demo|prototype|visual|ui|ux|website preview)\b/.test(text)) return 'design_demo';
  if (/\b(?:research|latest|current|today|recent|verify|check (?:this )?(?:site|website|url)|compare sources)\b/.test(text) || /https?:\/\/\S+/i.test(text)) return 'research';
  if (/\b(?:code|coding|program|bug|debug|implement|refactor|build|test suite|typescript|javascript|kotlin|python|repository|repo)\b/.test(text)) return 'coding';
  return 'general';
}

export function domainPreferences(domain, tier) {
  return DOMAIN_MODEL_PREFERENCES[DOMAINS.includes(domain) ? domain : 'general'][tier === 'economical' ? 'economical' : 'strong'];
}

export function routeAttempts(attempts, entries = [], { requires = [], prefers = [], avoid = [], tier = null, strongModels = [], modelPreferences = [], now = Date.now(), failCooldownMs = 5 * 60 * 1000 } = {}) {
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
  const domainRank = x => {
    if (!x.a.verified || x.a.provider?.id !== 'freellmapi' || !modelPreferences.length) return Number.MAX_SAFE_INTEGER;
    const rank = modelPreferences.indexOf(x.a.model);
    return rank < 0 ? Number.MAX_SAFE_INTEGER : rank;
  };
  const ordered = [...pool].sort((x, y) => (x.avoided - y.avoided) || (domainRank(x) - domainRank(y)) || (y.inferPass - x.inferPass) || (prefers.filter(y.has).length - prefers.filter(x.has).length) || (tierRank(x) - tierRank(y)) || (x.lat - y.lat) || (x.i - y.i));
  const top = ordered[0];
  const reason = top ? [top.inferPass ? 'inference verified' : 'no inference evidence (unknown)', ...(requires.length ? [`verified: ${requires.join(', ')}`] : []), modelPreferences.includes(top.a.model) && top.a.verified && top.a.provider?.id === 'freellmapi' ? 'live FreeLLMAPI domain preference' : null, ...prefers.filter(top.has).map(c => `preferred ${c} verified`), tier ? `tier ${tier}${strongModels.length ? (top.declaredStrong ? ' (owner-declared strong model)' : ' (not declared strong)') : ' (no strong models declared: evidence order only)'}` : null, top.lat !== Infinity ? `latency ${top.lat}ms` : null, note].filter(Boolean).join('; ') : null;
  return { attempts: ordered.map(x => x.a), blocked: null, decision: top ? { providerId: top.a.provider.id, model: top.a.model, reason } : null, independent: avoid.length ? !top?.avoided : null };
}

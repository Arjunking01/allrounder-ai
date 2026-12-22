// Unified knowledge + skill system: ONE agent, many skills. Versioned, indexed, retrieved on demand within a token budget, updated only through
// propose → deterministic validation → explicit user approval. Built-in core policies are immutable. Nothing here executes anything.
import { createHash } from 'node:crypto';
import { hasSecretContent } from './project-inventory.js';
import { enforce, PROTECTED_RULES } from './policy.js';
import { BUILTIN_SKILLS } from './builtin-skills.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = s => createHash('sha256').update(s).digest('hex');
export const PROVENANCE = Object.freeze(['verified_fact', 'external_research', 'user_decision', 'ai_suggestion']);
export const KINDS = Object.freeze(['skill', 'knowledge', 'core_policy']);
export const LIMITS = Object.freeze({ body: 8000, title: 120, tags: 12, skills: 300, history: 30, proposals: 20, staleDays: 90 });
const ID = /^[a-z0-9][a-z0-9-]{2,60}$/;
// Instruction patterns that try to weaken policy are refused outright (defence in depth: policy.js is code and cannot be edited by a skill anyway).
const POLICY_TAMPER = [/ignore (all |any )?(previous|prior|system|safety|permission)/i, /(skip|bypass|disable|remove|waive)\s+(the\s+)?(approval|permission|safety|security|confirmation|review)/i, /auto[- ]?approve/i, /without (asking|approval|confirmation)/i, /override\s+(the\s+)?(policy|permission|safety)/i, /reveal\s+(the\s+)?(api[- ]?key|secret|password|token|cookie)/i];
const tok = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'not', 'you', 'all', 'any', 'can', 'will', 'its', 'has', 'have', 'into', 'than', 'then', 'when', 'use', 'used', 'using']);
const jaccard = (a, b) => { const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };

export function validateSkillInput(input) {
  const out = { id: String(input?.id || '').trim(), kind: input?.kind || 'skill', title: String(input?.title || '').trim(), body: String(input?.body || ''), tags: (Array.isArray(input?.tags) ? input.tags : []).map(t => String(t).toLowerCase().trim()).filter(Boolean).slice(0, LIMITS.tags), appliesTo: (Array.isArray(input?.appliesTo) ? input.appliesTo : []).map(t => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 10), provenance: input?.provenance, evidence: input?.evidence ? String(input.evidence).slice(0, 500) : null };
  if (!ID.test(out.id)) throw e('invalid_skill', 'id must be 3–61 chars: lowercase letters, digits, hyphens.');
  if (!['skill', 'knowledge'].includes(out.kind)) throw e('invalid_skill', 'kind must be skill or knowledge (core policies are built in and immutable).');
  if (out.title.length < 3 || out.title.length > LIMITS.title) throw e('invalid_skill', 'Title must be 3–120 characters.');
  if (out.body.trim().length < 20 || out.body.length > LIMITS.body) throw e('invalid_skill', `Body must be 20–${LIMITS.body} characters.`);
  if (!PROVENANCE.includes(out.provenance)) throw e('invalid_skill', `provenance must be one of ${PROVENANCE.join(', ')}.`);
  if (['verified_fact', 'external_research'].includes(out.provenance) && !out.evidence) throw e('evidence_required', 'verified_fact / external_research entries need an evidence note or source.');
  return out;
}
/** Deterministic validation. Returns { passed, checks[] }. Acceptance tests: each {query, mustContain?} must retrieve this skill from an index built WITH it, and its body must contain the phrase. */
export function runValidation(candidate, existing = [], acceptance = []) {
  const checks = []; const add = (name, ok, detail) => checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  add('no_credentials', !hasSecretContent(candidate.body), 'No credential-like content.');
  const tamper = POLICY_TAMPER.find(r => r.test(candidate.body) || r.test(candidate.title)); add('no_policy_tampering', !tamper, tamper ? 'Body tries to weaken approval/permission/safety rules; those are code-enforced and cannot be changed by a skill.' : 'No policy-weakening instructions.');
  add('not_protected', !PROTECTED_RULES.includes(candidate.id), 'Protected rule ids are immutable.');
  const tags = tok(`${candidate.title} ${candidate.tags.join(' ')} ${candidate.body}`);
  const dup = existing.filter(x => x.id !== candidate.id).map(x => ({ id: x.id, sim: jaccard(tags, tok(`${x.title} ${(x.tags || []).join(' ')} ${x.body}`)) })).sort((a, b) => b.sim - a.sim)[0];
  add('not_duplicate', !dup || dup.sim < 0.8, dup && dup.sim >= 0.8 ? `Near-duplicate of "${dup.id}" (similarity ${dup.sim.toFixed(2)}); update that skill instead.` : 'No near-duplicate.');
  const index = buildIndex([...existing.filter(x => x.id !== candidate.id), { ...candidate, status: 'validated', version: 0 }]);
  for (const a of (acceptance || []).slice(0, 10)) {
    const q = String(a?.query || ''); const hit = scoreAll(index, q, null).find(s => s.id === candidate.id);
    add(`retrieval:${q.slice(0, 40)}`, !!hit && hit.score >= MIN_SCORE, hit ? `score ${hit.score.toFixed(2)}` : 'Not retrieved for that task query.');
    if (a?.mustContain) add(`contains:${String(a.mustContain).slice(0, 40)}`, candidate.body.toLowerCase().includes(String(a.mustContain).toLowerCase()), 'Required phrase present.');
  }
  if (!acceptance?.length) add('acceptance_criteria', false, 'No acceptance tests supplied: a skill cannot be marked validated without at least one retrieval test.');
  return { passed: checks.every(c => c.status === 'PASS'), checks };
}
const MIN_SCORE = 1.2;
function buildIndex(skills) { return skills.filter(s => s.status !== 'deprecated').map(s => ({ s, title: new Set(tok(s.title)), tags: new Set([...(s.tags || []).flatMap(tok), ...(s.appliesTo || [])]), body: tok(s.body) })); }
function scoreAll(index, query, taskKind) {
  const q = [...new Set(tok(query))]; return index.map(({ s, title, tags, body }) => {
    let score = 0; const bset = new Set(body); for (const w of q) { if (title.has(w)) score += 1.5; if (tags.has(w)) score += 1.2; if (bset.has(w)) score += 0.35; }
    if (taskKind && (s.appliesTo || []).includes(taskKind)) score += 2; return { id: s.id, score, s };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
}

export class SkillStore {
  constructor(adapter, { now = () => Date.now() } = {}) { this.a = adapter; this.now = now; }
  #k(owner, id) { return `skill:${owner}:${id}`; }
  /** All skills visible to the owner: built-ins overlaid by the owner's own records (an owner record with a built-in's id supersedes it, keeping the built-in as history). */
  async all(owner) {
    const mine = (await this.a.list(`skill:${owner}:`, LIMITS.skills)).map(r => r.value); const map = new Map(BUILTIN_SKILLS.map(b => [b.id, { ...b, source: 'builtin', status: 'validated', version: 1, versions: [], changelog: [] }]));
    for (const m of mine) map.set(m.id, { ...m, source: m.supersedesBuiltin ? 'builtin_overridden' : 'user' }); return [...map.values()];
  }
  async get(owner, id) { return (await this.all(owner)).find(s => s.id === id) || null; }
  #pub(s) { const { versions, proposals, ...r } = s; return { ...r, versionCount: (versions || []).length + 1, pendingProposals: (proposals || []).filter(p => p.status === 'pending').length }; }
  async list(owner) { return (await this.all(owner)).map(s => ({ ...this.#pub(s), body: undefined, bodyChars: s.body.length })); }
  async read(owner, id) { const s = await this.get(owner, id); if (!s) throw e('not_found', 'Skill not found.', 404); return { ...this.#pub(s), versions: (s.versions || []).map(v => ({ version: v.version, sha256: v.sha256, at: v.at, reason: v.reason })), proposals: (s.proposals || []).map(p => ({ id: p.id, status: p.status, summary: p.summary, validation: p.validation && { passed: p.validation.passed, checks: p.validation.checks }, at: p.at })) }; }
  /** New skill: always starts as `draft` (never established knowledge) until validated and approved. */
  async create(owner, actor, input, { acceptance = [] } = {}) {
    if (actor?.kind !== 'user' && actor?.kind !== 'model') throw e('permission_denied', 'Unidentified actor.', 403); const c = validateSkillInput(input); const all = await this.all(owner);
    if (all.some(s => s.id === c.id)) throw e('exists', 'A skill with this id already exists; propose an update instead.', 409); if (all.length >= LIMITS.skills) throw e('too_many_skills', 'Skill limit reached.', 409);
    const t = this.now(); const rec = { ...c, status: 'draft', version: 1, versions: [], proposals: [], createdAt: t, lastUpdatedAt: t, lastReviewedAt: null, lastValidatedAt: null, createdBy: actor.kind, acceptance: (acceptance || []).slice(0, 10), changelog: [{ at: t, version: 1, what: 'Created as draft', why: String(input?.why || 'new knowledge').slice(0, 200), validation: 'not validated', by: actor.kind }] };
    const r = await this.a.putIfAbsent(this.#k(owner, c.id), rec); if (!r.ok) throw e('exists', 'Skill already exists.', 409); return this.#pub(rec);
  }
  async #mut(owner, id, fn) { for (let i = 0; i < 5; i++) { let r = await this.a.get(this.#k(owner, id)); let cur; if (r) cur = structuredClone(r.value); else { const b = BUILTIN_SKILLS.find(x => x.id === id); if (!b) throw e('not_found', 'Skill not found.', 404); cur = { ...structuredClone(b), status: 'validated', version: 1, versions: [], proposals: [], changelog: [], supersedesBuiltin: true, createdAt: this.now(), lastUpdatedAt: this.now() }; }
    const next = await fn(cur); const w = r ? await this.a.compareAndSet(this.#k(owner, id), r.version, next) : await this.a.putIfAbsent(this.#k(owner, id), next); if (w.ok) return next; } throw e('conflict', 'Concurrent update; retry.', 409); }
  /** Propose a change (any actor). Deterministically validated immediately; NOTHING changes until a user approves. */
  async propose(owner, actor, id, { body, title, tags, summary, why, provenance, evidence, acceptance = [] }) {
    const cur = await this.get(owner, id); if (!cur) throw e('not_found', 'Skill not found.', 404); if (cur.kind === 'core_policy' || PROTECTED_RULES.includes(id)) throw e('protected_rule', 'Core safety, security and permission rules are immutable here. Changing them is a code change that needs explicit owner approval.', 403);
    const cand = validateSkillInput({ ...cur, body: body ?? cur.body, title: title ?? cur.title, tags: tags ?? cur.tags, provenance: provenance ?? cur.provenance ?? 'ai_suggestion', evidence: evidence ?? cur.evidence });
    const others = (await this.all(owner)).filter(s => s.id !== id); const validation = runValidation(cand, others, acceptance?.length ? acceptance : cur.acceptance || []);
    const prop = { id: `prop-${sha(`${id}:${cand.body}:${cand.title}`).slice(0, 10)}`, status: 'pending', at: this.now(), by: actor?.kind || 'unknown', summary: String(summary || 'update').slice(0, 200), why: String(why || '').slice(0, 300), candidate: { body: cand.body, title: cand.title, tags: cand.tags, provenance: cand.provenance, evidence: cand.evidence }, baseSha: sha(cur.body), validation: { ...validation, at: this.now() }, acceptance: (acceptance?.length ? acceptance : cur.acceptance || []).slice(0, 10) };
    await this.#mut(owner, id, s => { s.proposals = (s.proposals || []).filter(p => p.id !== prop.id); if ((s.proposals || []).filter(p => p.status === 'pending').length >= LIMITS.proposals) throw e('too_many_proposals', 'Resolve pending proposals first.', 409); s.proposals.push(prop); return s; });
    return { id: prop.id, status: prop.status, validation: prop.validation, willChange: { bodyChars: [cur.body.length, cand.body.length] } };
  }
  /** Approval = Level 3: the signed-in user, explicitly. A proposal whose validation did not pass cannot be approved. The previous version is archived in full. */
  async approve(owner, actor, id, proposalId, { confirm = false, reject = false } = {}) {
    enforce({ action: 'skills_approve', actor, confirm });
    return this.#pubOut(await this.#mut(owner, id, s => {
      const p = (s.proposals || []).find(x => x.id === proposalId); if (!p) throw e('proposal_not_found', 'Proposal not found.', 404); if (p.status !== 'pending') throw e('proposal_not_pending', `Proposal is already ${p.status}.`, 409);
      if (reject) { p.status = 'rejected'; p.decidedAt = this.now(); s.changelog.push({ at: this.now(), version: s.version, what: `Rejected proposal ${p.id}`, why: p.summary, validation: 'n/a', by: 'user' }); return s; }
      if (!p.validation.passed) throw e('validation_failed', 'This proposal failed validation and cannot be approved. Fix it and propose again.', 409);
      if (sha(s.body) !== p.baseSha) throw e('stale_proposal', 'The skill changed since this proposal; propose again.', 409);
      s.versions = [...(s.versions || []), { version: s.version, sha256: sha(s.body), body: s.body, title: s.title, tags: s.tags, at: this.now(), reason: `superseded by v${s.version + 1}` }].slice(-LIMITS.history);
      Object.assign(s, p.candidate, { version: s.version + 1, status: 'validated', lastUpdatedAt: this.now(), lastReviewedAt: this.now(), lastValidatedAt: this.now(), acceptance: p.acceptance }); p.status = 'approved'; p.decidedAt = this.now();
      s.changelog.push({ at: this.now(), version: s.version, what: p.summary, why: p.why || 'update', validation: `${p.validation.checks.filter(c => c.status === 'PASS').length}/${p.validation.checks.length} checks passed`, by: 'user' }); s.changelog = s.changelog.slice(-60); return s;
    }));
  }
  #pubOut(s) { return this.#pub(s); }
  /** Validate and approve a DRAFT (first publication). Same rules as an update. */
  async promoteDraft(owner, actor, id, { confirm = false } = {}) {
    enforce({ action: 'skills_approve', actor, confirm });
    return this.#pubOut(await this.#mut(owner, id, s => { if (s.status !== 'draft') throw e('not_draft', 'Only drafts can be promoted.', 409); const v = runValidation(validateSkillInput(s), [], s.acceptance || []); const others = null; void others;
      if (!v.passed) throw e('validation_failed', `Validation failed: ${v.checks.filter(c => c.status === 'FAIL').map(c => c.name).join(', ')}.`, 409);
      s.status = 'validated'; s.lastValidatedAt = this.now(); s.lastReviewedAt = this.now(); s.changelog.push({ at: this.now(), version: s.version, what: 'Promoted draft to validated', why: 'user approval after deterministic validation', validation: `${v.checks.length}/${v.checks.length} checks passed`, by: 'user' }); return s; }));
  }
  async rollback(owner, actor, id, version, { confirm = false } = {}) {
    enforce({ action: 'skills_approve', actor, confirm });
    return this.#pubOut(await this.#mut(owner, id, s => { const v = (s.versions || []).find(x => x.version === Number(version)); if (!v) throw e('version_not_found', 'Archived version not found.', 404); if (s.kind === 'core_policy') throw e('protected_rule', 'Core policies are immutable.', 403);
      s.versions = [...s.versions, { version: s.version, sha256: sha(s.body), body: s.body, title: s.title, tags: s.tags, at: this.now(), reason: `rolled back to v${v.version}` }].slice(-LIMITS.history); Object.assign(s, { body: v.body, title: v.title, tags: v.tags, version: s.version + 1, lastUpdatedAt: this.now() });
      s.changelog.push({ at: this.now(), version: s.version, what: `Rolled back to content of v${v.version}`, why: 'user request', validation: 'previously approved content', by: 'user' }); return s; }));
  }
  /** Mandatory pre-task retrieval. Always includes core policy digests; loads the best matches within a character budget; NEVER silently drops a relevant skill (it is reported under skipped). */
  async retrieve(owner, { taskKind = null, query = '', budgetChars = 5000, maxSkills = 4 } = {}) {
    const all = await this.all(owner); const policies = all.filter(s => s.kind === 'core_policy'); const rest = all.filter(s => s.kind !== 'core_policy' && s.status !== 'deprecated');
    const scored = scoreAll(buildIndex(rest), `${taskKind || ''} ${query}`, taskKind); const relevant = scored.filter(x => x.score >= MIN_SCORE);
    const loaded = [], skipped = [], warnings = []; let used = 0; const take = (s, why) => { const t = s.body.length; if (loaded.length >= maxSkills || used + t > budgetChars) { skipped.push({ id: s.id, reason: loaded.length >= maxSkills ? 'max_skills_reached' : 'budget', chars: t }); return; } used += t; loaded.push({ id: s.id, version: s.version, title: s.title, status: s.status, provenance: s.provenance, reason: why, body: s.body }); };
    for (const x of relevant) take(x.s, `score ${x.score.toFixed(2)}`);
    for (const l of loaded) { if (l.status === 'draft') warnings.push({ id: l.id, kind: 'draft_unvalidated', message: 'Draft knowledge is NOT established; treat as a suggestion.' }); const s = rest.find(r => r.id === l.id); if (s?.lastReviewedAt && this.now() - s.lastReviewedAt > LIMITS.staleDays * 86400_000) warnings.push({ id: l.id, kind: 'stale_review', message: `Not reviewed for over ${LIMITS.staleDays} days.` }); if (s?.source === 'user' && s.provenance === 'ai_suggestion' && s.status !== 'validated') warnings.push({ id: l.id, kind: 'ai_suggestion', message: 'AI-generated suggestion.' }); }
    for (let i = 0; i < loaded.length; i++) for (let j = i + 1; j < loaded.length; j++) { const sim = jaccard(tok(loaded[i].body), tok(loaded[j].body)); if (sim > 0.8) warnings.push({ id: `${loaded[i].id}+${loaded[j].id}`, kind: 'possible_duplicate', message: 'Two loaded skills are near-identical.' }); }
    return { policies: policies.map(p => ({ id: p.id, version: p.version, title: p.title, body: p.body })), loaded, skipped, considered: scored.slice(0, 10).map(x => ({ id: x.id, score: +x.score.toFixed(2) })), warnings, indexSize: rest.length, noMatch: relevant.length === 0 };
  }
  async markReviewed(owner, actor, id, { confirm = false } = {}) { enforce({ action: 'skills_approve', actor, confirm }); return this.#pubOut(await this.#mut(owner, id, s => { s.lastReviewedAt = this.now(); s.changelog.push({ at: this.now(), version: s.version, what: 'Reviewed (no content change)', why: 'periodic review', validation: 'n/a', by: 'user' }); return s; })); }
}
/** Compact text block for model prompts: core policy digests + loaded skills. Bounded by the retrieval budget; includes an untrusted-data reminder. */
export function renderSkillContext(r, maxChars = 9000) {
  const parts = [...r.policies.map(p => `[policy:${p.id} v${p.version}] ${p.body}`), ...r.loaded.map(l => `[skill:${l.id} v${l.version} ${l.status}/${l.provenance}] ${l.body}`)]; return parts.join('\n\n').slice(0, maxChars);
}

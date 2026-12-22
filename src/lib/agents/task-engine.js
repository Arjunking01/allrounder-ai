// Shared task engine: identity, state machine, budgets, bounded retries, cancellation, duplicate prevention.
export const STATES = ['created', 'planned', 'awaiting_approval', 'running', 'verifying', 'completed', 'blocked', 'failed', 'cancelled', 'requires_user_input'];
const NEXT = {
  created: ['planned', 'cancelled', 'failed', 'requires_user_input'],
  planned: ['awaiting_approval', 'running', 'cancelled', 'blocked', 'requires_user_input'],
  awaiting_approval: ['running', 'cancelled', 'blocked'],
  running: ['verifying', 'awaiting_approval', 'blocked', 'failed', 'cancelled', 'requires_user_input'],
  verifying: ['completed', 'failed', 'blocked', 'cancelled', 'requires_user_input'],
  requires_user_input: ['planned', 'cancelled'], blocked: ['cancelled'], completed: [], failed: [], cancelled: []
};
export class TaskEngine {
  #tasks = new Map(); #keys = new Map();
  create({ request, category, risk, agents, plan, budgetTokens, idempotencyKey }) {
    const key = idempotencyKey || `${category}:${request}`;
    if (this.#keys.has(key)) { const t = this.#tasks.get(this.#keys.get(key)); if (!['failed', 'cancelled', 'completed'].includes(t.state)) return { task: t, duplicate: true }; }
    const task = { id: `task-${globalThis.crypto.randomUUID()}`, createdAt: Date.now(), request, category, risk, agents, plan, state: 'created', budget: { total: budgetTokens, used: 0 }, toolCalls: [], approvals: [], results: [], verification: [], finalOutput: null, history: [], controller: new AbortController() };
    this.#tasks.set(task.id, task); this.#keys.set(key, task.id);
    return { task, duplicate: false };
  }
  /** Rehydrate a persisted snapshot (new AbortController). Used when resuming after approval. */
  adopt(snapshot) { const task = { toolCalls: [], approvals: [], results: [], verification: [], history: [], ...structuredClone(snapshot), controller: new AbortController() }; this.#tasks.set(task.id, task); return task; }
  get(id) { return this.#tasks.get(id); }
  list() { return [...this.#tasks.values()]; }
  transition(task, to, note = '') {
    if (!NEXT[task.state].includes(to)) throw new Error(`Illegal transition ${task.state} → ${to}`);
    task.history.push({ from: task.state, to, note: String(note).slice(0, 200) }); task.state = to; return task;
  }
  charge(task, tokens) {
    task.budget.used += Math.max(0, Number(tokens) || 0);
    if (task.budget.used > task.budget.total) { const e = new Error('Token budget exhausted.'); e.code = 'budget_exhausted'; throw e; }
  }
  remaining(task) { return Math.max(0, task.budget.total - task.budget.used); }
  cancel(task) { if (['completed', 'failed', 'cancelled'].includes(task.state)) return task; task.controller.abort(); task.history.push({ from: task.state, to: 'cancelled', note: 'user' }); task.state = 'cancelled'; return task; }
}
/** Run fn with timeout + cancellation; bounded retries only for errors flagged retryable. NEVER retry non-idempotent/sensitive calls. */
export async function runBounded(fn, { signal, timeoutMs, retries = 0, retryable = () => false }) {
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error('Task cancelled.'), { code: 'cancelled' });
    const ac = new AbortController(); const onAbort = () => ac.abort(); signal?.addEventListener('abort', onAbort);
    let timer;
    try {
      return await Promise.race([fn(ac.signal), new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(Object.assign(new Error('Agent timed out.'), { code: 'timeout' })); }, timeoutMs); })]);
    } catch (e) {
      if (signal?.aborted) throw Object.assign(new Error('Task cancelled.'), { code: 'cancelled' });
      if (attempt >= retries || !retryable(e)) throw e; attempt++;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
  }
}

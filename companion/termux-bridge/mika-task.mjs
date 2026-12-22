import { containsSecret, redactDeep } from '../../src/lib/agents/guardian.js';

const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled', 'waiting_for_answer', 'waiting_on_phone']);
const MAX_SUMMARY_LENGTH = 1000;

function cliInvocation(env, args) {
  const rawUrl = String(env.MIKA_URL || '').trim();
  const tokenFile = String(env.MIKA_TOKEN_FILE || '').trim();
  const cliPath = String(env.MIKA_CLI_PATH || 'mika').trim();
  if (!rawUrl || !tokenFile || !cliPath) throw new Error('Mika CLI configuration is incomplete.');

  let url;
  try { url = new URL(rawUrl); } catch { throw new Error('Mika CLI configuration is invalid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Mika CLI configuration is invalid.');
  }

  const connectionArgs = ['--url', url.toString().replace(/\/$/, ''), '--token-file', tokenFile];
  if (cliPath.toLowerCase().endsWith('.py')) {
    return { command: 'python3', args: [cliPath, ...connectionArgs, ...args] };
  }
  return { command: cliPath, args: [...connectionArgs, ...args] };
}

function truncate(value, limit = MAX_SUMMARY_LENGTH) {
  const safe = String(redactDeep(value ?? ''));
  const chars = Array.from(safe);
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : safe;
}

function parseJson(stdout, message) {
  try {
    const result = JSON.parse(String(stdout || ''));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid');
    return result;
  } catch {
    throw new Error(message);
  }
}

function validateTaskId(taskId) {
  const id = String(taskId || '');
  if (!TASK_ID.test(id)) throw new Error('Mika task ID is invalid.');
  return id;
}

function boundedTimeout(timeoutSec) {
  if (!Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 90) {
    throw new Error('Mika wait timeout must be 10–90 seconds.');
  }
  return timeoutSec;
}

async function invokeMika(args, { runFile, env = process.env, timeout = 30_000, maxBuffer = 32 * 1024 } = {}) {
  if (typeof runFile !== 'function') throw new Error('Mika CLI runner is unavailable.');
  const invocation = cliInvocation(env, args);
  try {
    return await runFile(invocation.command, invocation.args, { timeout, maxBuffer });
  } catch {
    throw new Error('Mika CLI command failed.');
  }
}

export async function checkMikaHealth({ runFile, env = process.env } = {}) {
  try {
    const { stdout } = await invokeMika(['doctor', '--json'], { runFile, env, timeout: 15_000 });
    const result = parseJson(stdout, 'Mika CLI health response was invalid.');
    const reachable = result.connection === 'ok';
    return {
      ok: reachable,
      reachable,
      summary: reachable ? 'Mika is reachable.' : 'Mika did not confirm a connection.'
    };
  } catch {
    return { ok: false, reachable: false, summary: 'Mika health check failed.' };
  }
}

export async function waitMikaTask(taskId, { runFile, env = process.env, timeoutSec = 45 } = {}) {
  const id = validateTaskId(taskId);
  let remaining = boundedTimeout(timeoutSec);
  let result;

  do {
    const slice = Math.min(remaining, 50);
    const startedAt = Date.now();
    const { stdout } = await invokeMika(
      ['task', 'wait', id, '--timeout', String(slice), '--json'],
      { runFile, env, timeout: (slice + 5) * 1000, maxBuffer: 128 * 1024 }
    );
    result = parseJson(stdout, 'Mika task wait response was invalid.');
    if (result.task_id !== id || typeof result.status !== 'string') {
      throw new Error('Mika task wait response was invalid.');
    }
    remaining = Math.max(0, remaining - Math.max(1, Math.ceil((Date.now() - startedAt) / 1000)));
  } while (remaining > 0 && !TERMINAL_STATUSES.has(result.status));

  const output = result.output ?? result.reply ?? result.result ?? result.summary ?? result.message ?? '';
  return {
    taskId: id,
    status: truncate(result.status, 80),
    output: truncate(typeof output === 'string' ? output : JSON.stringify(redactDeep(output)))
  };
}

export async function exportMikaTaskLog(taskId, { runFile, env = process.env } = {}) {
  const id = validateTaskId(taskId);
  const { stdout } = await invokeMika(
    ['task', 'export', id, '--json'],
    { runFile, env, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }
  );
  const result = redactDeep(parseJson(stdout, 'Mika task export response was invalid.'));
  if (!Array.isArray(result.events) || typeof result.partial !== 'boolean') {
    throw new Error('Mika task export response was invalid.');
  }

  const events = result.events.slice(0, 40).map(event => {
    const summary = event?.summary ?? event?.message ?? event?.name ?? event?.tool ?? event?.step ?? event?.type ?? '';
    return {
      type: truncate(event?.type || 'event', 80),
      at: typeof event?.at === 'string' || typeof event?.at === 'number' ? event.at : null,
      summary: truncate(typeof summary === 'string' ? summary : JSON.stringify(summary), 240)
    };
  });

  return {
    task_id: truncate(result.task_id || id, 128),
    conversation_id: typeof result.conversation_id === 'string' ? truncate(result.conversation_id, 128) : null,
    run_id: typeof result.run_id === 'string' ? truncate(result.run_id, 128) : null,
    partial: result.partial,
    events
  };
}

export async function submitMikaTask(goal, { runFile, env = process.env, waitForResult = false, timeoutSec = 45 } = {}) {
  const cleanGoal = String(goal || '').trim();
  if (!cleanGoal || cleanGoal.length > 2000) throw new Error('Mika task must be 1–2000 characters.');
  if (containsSecret(cleanGoal)) throw new Error('Secret-like content cannot be sent to Mika.');
  if (typeof runFile !== 'function') throw new Error('Mika CLI runner is unavailable.');
  if (typeof waitForResult !== 'boolean') throw new Error('Mika wait option must be a boolean.');
  const waitTimeout = waitForResult ? boundedTimeout(timeoutSec) : 45;

  const { stdout } = await invokeMika(
    ['task', 'run', '--goal', cleanGoal, '--json'],
    { runFile, env, timeout: 30_000 }
  );
  const result = parseJson(stdout, 'Mika CLI returned an unreadable task receipt.');
  const taskId = typeof result.task_id === 'string' ? result.task_id : '';
  if (!TASK_ID.test(taskId) || typeof result.status !== 'string' || !result.status) {
    throw new Error('Mika CLI returned an invalid task receipt.');
  }

  if (waitForResult) {
    const waited = await waitMikaTask(taskId, { runFile, env, timeoutSec: waitTimeout });
    return { ...waited, taskId };
  }
  return { taskId, status: truncate(result.status, 80), output: '' };
}

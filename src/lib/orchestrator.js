import { TOOL_REGISTRY, createToolRun } from './tool-engine.js';

const MAX_GOAL = 240;
const MAX_AGENT_INPUT = 50000;
const MAX_STEPS = 4;
const toolById = new Map(TOOL_REGISTRY.map(tool => [tool.id, tool]));

function normaliseGoal(value) {
  const goal = String(value || '').trim().replace(/\s+/g, ' ');
  if (!goal) throw new Error('Describe what you want the agent to do.');
  if (goal.length > MAX_GOAL) throw new Error(`Goal is too long. Maximum: ${MAX_GOAL} characters.`);
  return goal;
}

function detectPlan(goal) {
  const text = goal.toLowerCase();
  const wantsBullets = /\b(bullet|bullets|organis[ez]|structure|tidy|clean up notes)\b/.test(text);
  const wantsAnalysis = /\b(analy[sz]e|analysis|word count|count words|statistics|stats)\b/.test(text);
  const wantsJson = /\b(json|validate|validation|parse json)\b/.test(text);
  const wantsCsv = /\b(csv|spreadsheet|table data|inspect data)\b/.test(text);

  if (wantsJson) return [{ toolId: 'json.validate', inputSource: 'original', purpose: 'Validate the JSON document and inspect its top-level structure.' }];
  if (wantsCsv) return [{ toolId: 'csv.inspect', inputSource: 'original', purpose: 'Inspect the CSV header, row count and a bounded preview.' }];
  if (wantsBullets && wantsAnalysis) return [
    { toolId: 'text.to_bullets', inputSource: 'original', purpose: 'Convert the supplied notes into a clean Markdown bullet list.' },
    { toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Measure the generated bullet list and report its structure.' }
  ];
  if (wantsBullets) return [{ toolId: 'text.to_bullets', inputSource: 'original', purpose: 'Convert the supplied notes into a clean Markdown bullet list.' }];
  if (wantsAnalysis) return [{ toolId: 'text.analyze', inputSource: 'original', purpose: 'Count words, characters and lines, and detect Markdown headings.' }];
  return [];
}

export function planAgentTask({ goal, input, now = Date.now(), id = globalThis.crypto?.randomUUID?.() || `agent-${now}` }) {
  const cleanGoal = normaliseGoal(goal);
  if (typeof input !== 'string' || !input.trim()) throw new Error('Provide the text or data the local agent should work on.');
  if (input.length > MAX_AGENT_INPUT) throw new Error(`Agent input is too large. Maximum: ${MAX_AGENT_INPUT.toLocaleString()} characters.`);
  const detected = detectPlan(cleanGoal);
  if (!detected.length) throw new Error('I cannot safely map that goal to a registered local tool yet. Try asking to analyze text, convert notes to bullets, validate JSON or inspect CSV.');
  const steps = detected.slice(0, MAX_STEPS).map((step, index) => {
    const tool = toolById.get(step.toolId);
    if (!tool) throw new Error('Planner selected an unavailable tool.');
    return { id: `${id}-step-${index + 1}`, toolId: tool.id, toolName: tool.name, purpose: step.purpose, inputSource: step.inputSource, status: 'pending', result: null, error: '' };
  });
  return { id, goal: cleanGoal, input, status: 'awaiting_approval', steps, currentStep: 0, events: [{ id: `${id}-event-1`, type: 'plan_created', message: `${steps.length} bounded step(s) proposed. No operation has run yet.`, createdAt: now }], createdAt: now, updatedAt: now, completedAt: null };
}

function addEvent(run, type, message, now) {
  const events = [...(Array.isArray(run.events) ? run.events : []), { id: `${run.id}-event-${now}-${(run.events || []).length + 1}`, type, message: String(message).slice(0, 240), createdAt: now }].slice(-50);
  return { ...run, events, updatedAt: now };
}

export function approveAgentRun(run, now = Date.now()) {
  if (!run || run.status !== 'awaiting_approval') return run;
  return addEvent({ ...run, status: 'approved' }, 'approved', 'User approved this bounded local execution plan.', now);
}

export function executeNextAgentStep(run, now = Date.now()) {
  if (!run || run.status !== 'approved') throw new Error('Approve the plan before executing it.');
  const index = Number.isInteger(run.currentStep) ? run.currentStep : 0;
  const step = run.steps?.[index];
  if (!step) throw new Error('There is no pending step to execute.');
  if (!toolById.has(step.toolId)) throw new Error('The plan references an unavailable tool.');
  const previous = index > 0 ? run.steps[index - 1] : null;
  const input = step.inputSource === 'previous_text' ? previous?.result?.text : run.input;
  if (typeof input !== 'string' || !input.trim()) throw new Error('The previous step did not produce text required by this step.');
  const toolRun = createToolRun(step.toolId, input, now, `${run.id}-tool-${index + 1}-${now}`);
  const steps = run.steps.map((item, itemIndex) => itemIndex === index ? { ...item, status: toolRun.status, result: toolRun.status === 'completed' ? toolRun.output : null, error: toolRun.error || '', toolRunId: toolRun.id, completedAt: now } : item);
  if (toolRun.status === 'failed') {
    const failed = addEvent({ ...run, steps, status: 'failed' }, 'step_failed', `${step.toolName} failed: ${toolRun.error}`, now);
    return { run: failed, toolRun };
  }
  const nextIndex = index + 1;
  const completed = nextIndex >= steps.length;
  const updated = addEvent({ ...run, steps, currentStep: nextIndex, status: completed ? 'completed' : 'approved', completedAt: completed ? now : null }, completed ? 'execution_completed' : 'step_completed', completed ? 'All planned local operations succeeded.' : `${step.toolName} succeeded. A checkpoint was saved; the next step is ready.`, now);
  return { run: updated, toolRun };
}

export function retryFailedAgentStep(run, now = Date.now()) {
  if (!run || run.status !== 'failed') return run;
  const index = run.steps.findIndex(step => step.status === 'failed');
  if (index < 0) return run;
  const steps = run.steps.map((step, i) => i === index ? { ...step, status: 'pending', error: '', result: null, toolRunId: null, completedAt: null } : step);
  return addEvent({ ...run, steps, currentStep: index, status: 'approved', completedAt: null }, 'retry_approved', 'Failed step reset. The user may run it again.', now);
}

export function getAgentRunProgress(run) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const completed = steps.filter(step => step.status === 'completed').length;
  return { completed, total: steps.length, percent: steps.length ? Math.round(completed / steps.length * 100) : 0 };
}

export function restoreAgentRun(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const allowedStatuses = ['awaiting_approval', 'approved', 'failed', 'completed'];
  const goal = String(raw.goal || '').slice(0, MAX_GOAL);
  const input = String(raw.input || '').slice(0, MAX_AGENT_INPUT);
  if (!goal.trim() || !input.trim() || !Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > MAX_STEPS) return null;
  const steps = raw.steps.map((step, index) => {
    if (!step || !toolById.has(step.toolId)) return null;
    const importedStatus = ['pending', 'completed', 'failed'].includes(step.status) ? step.status : 'pending';
    const status = importedStatus === 'failed' ? 'pending' : importedStatus;
    const safeData = step.result?.data && typeof step.result.data === 'object' && JSON.stringify(step.result.data).length <= 10000 ? step.result.data : undefined;
    return { id: String(step.id || `restored-step-${index}`).slice(0, 120), toolId: step.toolId, toolName: toolById.get(step.toolId).name, purpose: String(step.purpose || '').slice(0, 240), inputSource: step.inputSource === 'previous_text' ? 'previous_text' : 'original', status, result: status === 'completed' && step.result && typeof step.result === 'object' ? { summary: String(step.result.summary || '').slice(0, 240), text: typeof step.result.text === 'string' ? step.result.text.slice(0, 12000) : undefined, data: safeData } : null, error: status === 'failed' ? String(step.error || '').slice(0, 240) : '', toolRunId: step.toolRunId ? String(step.toolRunId).slice(0, 120) : null, completedAt: Number(step.completedAt) || null };
  });
  if (steps.some(step => !step)) return null;
  const status = allowedStatuses.includes(raw.status) ? raw.status : 'awaiting_approval';
  const completedCount = steps.filter(step => step.status === 'completed').length;
  const failedIndex = steps.findIndex(step => step.status === 'failed');
  const currentStep = Math.max(0, Math.min(steps.length, Number(raw.currentStep) || 0));
  return { id: String(raw.id || `restored-${Date.now()}`).slice(0, 120), goal, input, status: status === 'completed' && completedCount === steps.length ? 'completed' : 'awaiting_approval', steps, currentStep: failedIndex >= 0 ? failedIndex : currentStep, events: (Array.isArray(raw.events) ? raw.events : []).slice(-50).filter(event => event && typeof event === 'object').map((event, index) => ({ id: String(event.id || `restored-event-${index}`).slice(0, 120), type: String(event.type || 'imported').slice(0, 40), message: String(event.message || '').slice(0, 240), createdAt: Number(event.createdAt) || Date.now() })), planningMode: raw.planningMode === 'ai_assisted' ? 'ai_assisted' : 'deterministic', planningProvider: String(raw.planningProvider || '').slice(0, 80), planningModel: String(raw.planningModel || '').slice(0, 120), createdAt: Number(raw.createdAt) || Date.now(), updatedAt: Date.now(), completedAt: status === 'completed' && completedCount === steps.length ? Number(raw.completedAt) || Date.now() : null };
}

/** Build a reviewable run from a server-validated, allowlisted AI plan. */
export function createAgentRunFromPlan({ goal, input, steps, summary = '', now = Date.now(), id = globalThis.crypto?.randomUUID?.() || `agent-${now}` }) {
  const cleanGoal = normaliseGoal(goal);
  if (typeof input !== 'string' || !input.trim()) throw new Error('Provide the text or data the local agent should work on.');
  if (input.length > MAX_AGENT_INPUT) throw new Error(`Agent input is too large. Maximum: ${MAX_AGENT_INPUT.toLocaleString()} characters.`);
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) throw new Error('The AI plan must contain between 1 and 4 supported steps.');
  let previousProducesText = false;
  const safeSteps = steps.map((raw, index) => {
    const tool = toolById.get(raw?.toolId);
    const inputSource = raw?.inputSource;
    if (!tool || !['original', 'previous_text'].includes(inputSource) || (inputSource === 'previous_text' && !previousProducesText)) throw new Error('The AI plan contains an unsupported tool or input dependency.');
    const purpose = typeof raw.purpose === 'string' ? raw.purpose.trim().slice(0, 240) : '';
    if (!purpose) throw new Error('The AI plan contains a step without a purpose.');
    previousProducesText = tool.id === 'text.to_bullets';
    return { id: `${id}-step-${index + 1}`, toolId: tool.id, toolName: tool.name, purpose, inputSource, status: 'pending', result: null, error: '' };
  });
  const message = String(summary || 'AI-assisted plan prepared for review.').slice(0, 240);
  return { id, goal: cleanGoal, input, status: 'awaiting_approval', steps: safeSteps, currentStep: 0, events: [{ id: `${id}-event-1`, type: 'plan_created', message: `AI-assisted plan prepared: ${message} No operation has run yet.`, createdAt: now }], createdAt: now, updatedAt: now, completedAt: null, planningMode: 'ai_assisted' };
}

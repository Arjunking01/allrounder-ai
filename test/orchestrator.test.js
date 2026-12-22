import test from 'node:test';
import assert from 'node:assert/strict';
import { planAgentTask, createAgentRunFromPlan, approveAgentRun, executeNextAgentStep, retryFailedAgentStep, getAgentRunProgress, restoreAgentRun } from '../src/lib/orchestrator.js';

test('planner creates a pending plan without executing tools', () => {
  const run = planAgentTask({ goal: 'Analyze this text', input: 'one two three', now: 10, id: 'plan-a' });
  assert.equal(run.status, 'awaiting_approval');
  assert.equal(run.steps[0].toolId, 'text.analyze');
  assert.equal(run.steps[0].status, 'pending');
  assert.equal(run.currentStep, 0);
  assert.match(run.events[0].message, /No operation has run/);
});

test('planner rejects unsupported goals and invalid payloads', () => {
  assert.throws(() => planAgentTask({ goal: 'Deploy my website', input: 'x' }), /cannot safely map/);
  assert.throws(() => planAgentTask({ goal: 'Analyze text', input: '' }), /Provide the text/);
  assert.throws(() => planAgentTask({ goal: 'Analyze text', input: 'x'.repeat(50001) }), /too large/);
  assert.throws(() => planAgentTask({ goal: '', input: 'x' }), /Describe what/);
});

test('planner builds a two-step bullet and analysis pipeline', () => {
  const run = planAgentTask({ goal: 'Organize my notes into bullets and analyze them', input: 'First\nSecond', now: 1, id: 'pipeline' });
  assert.deepEqual(run.steps.map(step => step.toolId), ['text.to_bullets', 'text.analyze']);
  assert.equal(run.steps[1].inputSource, 'previous_text');
});

test('execution requires approval and runs one checkpointed step at a time', () => {
  let run = planAgentTask({ goal: 'Convert these notes to bullets', input: 'Alpha\nBeta', now: 1, id: 'run-b' });
  assert.throws(() => executeNextAgentStep(run, 2), /Approve the plan/);
  run = approveAgentRun(run, 3);
  const result = executeNextAgentStep(run, 4);
  assert.equal(result.toolRun.status, 'completed');
  assert.equal(result.run.status, 'completed');
  assert.equal(result.run.steps[0].result.text, '- Alpha\n- Beta');
  assert.equal(getAgentRunProgress(result.run).percent, 100);
});

test('multi-step execution preserves checkpoint and passes prior text forward', () => {
  let run = approveAgentRun(planAgentTask({ goal: 'Make bullets and analyze the notes', input: 'Alpha\nBeta', now: 1, id: 'chain' }), 2);
  const first = executeNextAgentStep(run, 3);
  assert.equal(first.run.status, 'approved');
  assert.equal(first.run.currentStep, 1);
  const second = executeNextAgentStep(first.run, 4);
  assert.equal(second.run.status, 'completed');
  assert.equal(second.run.steps[1].result.data.words, 4);
});

test('failed step stops the run and can be explicitly retried', () => {
  let run = approveAgentRun(planAgentTask({ goal: 'Validate this JSON', input: '{bad}', now: 1, id: 'retry' }), 2);
  const failed = executeNextAgentStep(run, 3);
  assert.equal(failed.run.status, 'failed');
  assert.equal(failed.toolRun.status, 'failed');
  const retried = retryFailedAgentStep(failed.run, 4);
  assert.equal(retried.status, 'approved');
  assert.equal(retried.steps[0].status, 'pending');
  assert.equal(retried.currentStep, 0);
});

test('restoration rejects unknown tools and bounds imported plans', () => {
  const valid = planAgentTask({ goal: 'Analyze text', input: 'safe', now: 1, id: 'restore' });
  assert.equal(restoreAgentRun(valid).id, 'restore');
  const approvedImport = restoreAgentRun({ ...valid, status: 'approved' });
  assert.equal(approvedImport.status, 'awaiting_approval', 'an imported unfinished plan must be approved again');
  const failedImport = restoreAgentRun({ ...valid, status: 'failed', steps: [{ ...valid.steps[0], status: 'failed' }] });
  assert.equal(failedImport.steps[0].status, 'pending');
  assert.equal(restoreAgentRun({ ...valid, steps: [{ ...valid.steps[0], toolId: 'system.shell' }] }), null);
  assert.equal(restoreAgentRun({ ...valid, input: '' }), null);
});

test('AI-assisted plans are revalidated against the local tool registry before becoming runs', async () => {
  const run = createAgentRunFromPlan({ goal: 'Format and analyze', input: 'one\ntwo', summary: 'Safe local pipeline', steps: [
    { toolId: 'text.to_bullets', inputSource: 'original', purpose: 'Format the notes.' },
    { toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Analyze the formatted notes.' }
  ], now: 100 });
  assert.equal(run.status, 'awaiting_approval');
  assert.equal(run.planningMode, 'ai_assisted');
  assert.equal(run.steps.length, 2);
  assert.throws(() => createAgentRunFromPlan({ goal: 'Run a command', input: 'x', steps: [{ toolId: 'shell.exec', inputSource: 'original', purpose: 'Run it' }] }), /unsupported tool or input dependency/);
  assert.throws(() => createAgentRunFromPlan({ goal: 'Invalid dependency', input: 'x', steps: [{ toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Analyze prior output' }] }), /unsupported tool or input dependency/);
});

test('restored AI-assisted run retains planner provenance but returns to approval state', () => {
  const restored = restoreAgentRun({ id: 'imported-ai', goal: 'Analyze', input: 'some text', status: 'approved', planningMode: 'ai_assisted', planningProvider: 'FreeLLMAPI', planningModel: 'demo-model', steps: [{ id: 's1', toolId: 'text.analyze', status: 'pending', inputSource: 'original', purpose: 'Analyze input.' }] });
  assert.equal(restored.status, 'awaiting_approval');
  assert.equal(restored.planningMode, 'ai_assisted');
  assert.equal(restored.planningProvider, 'FreeLLMAPI');
  assert.equal(restored.planningModel, 'demo-model');
});

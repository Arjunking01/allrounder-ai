import test from 'node:test';
import assert from 'node:assert/strict';
import { createMission, missionProgress, toggleMissionStep, setMissionPaused, sortMissions } from '../src/lib/missions.js';

test('mission creation trims input, bounds steps and rejects empty plans', () => {
  const mission = createMission({ id: 'm1', now: 10, title: '  Build workspace  ', objective: '  Make progress ', steps: [' Inspect source ', '', 'Add tests'] });
  assert.equal(mission.title, 'Build workspace');
  assert.equal(mission.objective, 'Make progress');
  assert.equal(mission.steps.length, 2);
  assert.throws(() => createMission({ title: 'No steps', steps: [] }), /at least one/);
  assert.throws(() => createMission({ title: '  ', steps: ['step'] }), /needs a title/);
});

test('step completion updates progress and closes/reopens a mission accurately', () => {
  const initial = createMission({ id: 'm2', now: 10, title: 'Test', steps: ['One', 'Two'] });
  const first = toggleMissionStep(initial, 'm2-step-1', 20);
  assert.deepEqual(missionProgress(first), { done: 1, total: 2, percent: 50 });
  assert.equal(first.status, 'active');
  const complete = toggleMissionStep(first, 'm2-step-2', 30);
  assert.equal(complete.status, 'completed');
  assert.equal(complete.completedAt, 30);
  const reopened = toggleMissionStep(complete, 'm2-step-1', 40);
  assert.equal(reopened.status, 'active');
  assert.equal(reopened.completedAt, null);
});

test('pause/resume does not alter completed missions and sorting prioritises active work', () => {
  const active = createMission({ id: 'a', now: 1, title: 'Active', steps: ['x'] });
  const paused = setMissionPaused(active, true, 2);
  assert.equal(paused.status, 'paused');
  assert.equal(setMissionPaused(paused, false, 3).status, 'active');
  const completed = { ...active, status: 'completed' };
  assert.equal(setMissionPaused(completed, true), completed);
  assert.deepEqual(sortMissions([completed, paused, active]).map(m => m.status), ['active', 'paused', 'completed']);
});

test('mission activity log records lifecycle events and keeps a bounded history', async () => {
  const { appendMissionEvent } = await import('../src/lib/missions.js');
  const created = createMission({ id: 'audit', now: 100, title: 'Audit trail', steps: ['First', 'Second'] });
  assert.equal(created.events.length, 1);
  assert.equal(created.events[0].type, 'mission_created');
  const first = toggleMissionStep(created, 'audit-step-1', 110);
  assert.equal(first.events.at(-1).type, 'step_completed');
  assert.equal(first.events.at(-1).details.stepText, 'First');
  const paused = setMissionPaused(first, true, 120);
  assert.equal(paused.events.at(-1).type, 'mission_paused');
  const resumed = setMissionPaused(paused, false, 130);
  assert.equal(resumed.events.at(-1).type, 'mission_resumed');
  const complete = toggleMissionStep(resumed, 'audit-step-2', 140);
  assert.equal(complete.events.at(-1).type, 'mission_completed');
  const reopened = toggleMissionStep(complete, 'audit-step-2', 150);
  assert.equal(reopened.events.at(-1).type, 'step_reopened');
  let bounded = reopened;
  for (let i = 0; i < 110; i++) bounded = appendMissionEvent(bounded, 'test_event', { note: 'x'.repeat(500) }, 200 + i);
  assert.equal(bounded.events.length, 100);
  assert.equal(bounded.events.at(-1).details.note.length, 240);
});

test('unknown step IDs do not mutate a mission or add misleading events', () => {
  const mission = createMission({ id: 'safe', now: 1, title: 'Safe', steps: ['Known'] });
  assert.equal(toggleMissionStep(mission, 'not-a-step', 2), mission);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMission, toggleMissionStep, stepCapability, stepStatus, attachStepEvidence, missionReport, exportMissionsJson } from '../src/lib/missions.js';
const m = () => createMission({ title: 'Leads', steps: ['Open Grok and find the automation', 'Send messages to new members', 'Analyze the notes', 'Update the Google Sheet', 'Think about pricing'], id: 'm1' });
test('messaging and Android steps are integration_missing, never "available"', () => {
  const s = m().steps; assert.equal(stepCapability(s[0]).capability, 'integration_missing'); assert.equal(stepCapability(s[1]).capability, 'integration_missing');
  assert.equal(stepCapability(s[2]).capability, 'available_tool'); assert.equal(stepCapability(s[3]).capability, 'approval_required'); assert.equal(stepCapability(s[4]).capability, 'manual');
});
test('ticking a step is completed_unverified, not verified', () => {
  let x = m(); x = toggleMissionStep(x, x.steps[4].id); assert.equal(stepStatus(x.steps[4]), 'completed_unverified'); assert.equal(missionReport(x).verified, 0);
});
test('only evidence flagged verified yields verified; unverified evidence does not', () => {
  let x = m(); x = attachStepEvidence(x, x.steps[2].id, { taskId: 't1', verified: false }); assert.notEqual(stepStatus(x.steps[2]), 'verified');
  x = attachStepEvidence(x, x.steps[2].id, { taskId: 't1', verified: true, summary: 'ok' }); assert.equal(stepStatus(x.steps[2]), 'verified');
});
test('legacy missions (steps without capability fields) still load; report is device-local and executedByCore=false', () => {
  const legacy = { id: 'old', title: 't', status: 'active', steps: [{ id: 's', text: 'Do thing', done: false }], events: [] };
  assert.equal(stepStatus(legacy.steps[0]), 'manual'); const r = missionReport(legacy); assert.equal(r.executedByCore, false); assert.match(r.persistence, /device-local/);
  assert.equal(JSON.parse(exportMissionsJson([legacy])).missions.length, 1);
});

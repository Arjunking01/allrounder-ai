// COMPONENT-LEVEL harness: the real RunPanel + ConfirmDialog in a real browser, with an in-page FAKE api. Not a full-stack test.
import React from 'react'; import { createRoot } from 'react-dom/client';
import RunPanel from '../../../src/RunPanel.jsx'; import '../../../src/style.css';
const params = new URLSearchParams(location.search); const warnMode = params.get('warn') || 'none';
let state = 'planned'; const log = (window.__calls = []);
const mkRun = () => ({ id: 'run-1', title: 'Harness run', state, subtasks: [{ id: 't1', title: 'Edit a.js', tier: 'economical', state: 'pending', dependsOn: [], attempts: [], checks: null, review: null, issues: [] }], plan: { summary: 'S', architecture: 'A', plannedBy: { provider: 'P', model: 'm' } }, usage: { calls: 1, maxCalls: 10, tokens: { total: 12 }, unreportedCalls: 0, byModel: {} }, calls: [], reviews: [], skills: null, verification: null, applied: null, waiting: null, error: null, workspaceId: 'w1' });
const api = { act: async b => { log.push(b.action); await new Promise(r => setTimeout(r, 20));
  if (b.action === 'run_list') return { runs: [mkRun()] };
  if (b.action === 'run_step') return { run: mkRun(), ...(warnMode === 'persist' || warnMode === 'once' ? { linkWarning: { code: 'mission_link_failed', message: 'link failed (store_down)' } } : {}) };
  if (b.action === 'run_reconcile') { if (warnMode === 'persist') return { reconciled: true, runs: 1, repaired: [], failed: ['run-1'] }; return { reconciled: true, runs: 1, repaired: ['run-1'], failed: [] }; }
  if (b.action === 'run_cancel') { state = 'cancelled'; return { run: mkRun() }; }
  return { run: mkRun() }; } };
createRoot(document.getElementById('root')).render(<RunPanel api={api} missionId="m1" wsId="w1" plan={{ id: 'p1', summary: 'Plan', scope: ['src/a.js'] }}/>);

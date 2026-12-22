// Builds the secret-free health snapshot the Maintenance agent diagnoses. Names/flags/counts only: never values.
import { getProviders, discoverProviderStatus } from './gateway.js';
import { publicSheetsStatus } from './sheets.js';
export async function buildSnapshot({ store, sid, env = process.env }) {
  const providers = await Promise.all(getProviders(env).map(async p => { try { const s = await discoverProviderStatus(p, 3000); return { id: p.id, models: s.models, verified: s.verified, catalogueStatus: s.catalogueStatus }; } catch { return { id: p.id, models: [], verified: false, catalogueStatus: 'error' }; } }));
  const tasks = (await store.listTasks(sid, 30)).map(t => ({ id: t.id, state: t.state, category: t.category, ageMs: Date.now() - (t.createdAt || Date.now()), failedAgents: (t.results || []).filter(r => !['ok', 'skipped_dependency'].includes(r.status)).map(r => r.agent) }));
  const now = Date.now(); const staleApprovals = (await store.listTasks(sid, 30)).reduce((n, t) => n + (t.state === 'awaiting_approval' ? (t.approvals || []).filter(a => a.status === 'pending' && a.expiresAt <= now).length : 0), 0);
  const missingRequired = ['SESSION_SECRET', 'APP_PASSWORD'].filter(k => !env[k]);
  return { providers, storage: store.info, recentTasks: tasks, staleApprovals, config: { missingRequired }, sheets: publicSheetsStatus(env) };
}

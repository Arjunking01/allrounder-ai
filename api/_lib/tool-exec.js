// Single dispatcher for every executable tool. Called ONLY after the permission gateway allowed the call (auto-run for level <= 1,
// or after a verified, single-use approval). Returns a result object; throws coded errors that are shown (redacted) and never leak secrets.
import { inspectWorkspace } from './workspace-inspector.js';
import { readRange, writeRange } from './sheets.js';
import { MemoryService } from '../../src/lib/knowledge.js';

export const memoryFor = store => new MemoryService(store.a);
export async function executeTool(toolId, args, { env = process.env, signal, store, provenance = {} } = {}) {
  if (toolId.startsWith('workspace.')) return inspectWorkspace(toolId, args, { env, signal });
  if (toolId === 'sheets.read_range') return readRange(args, { env, signal });
  if (toolId === 'sheets.write_range') return writeRange(args, { env, signal, adapter: store?.a });
  if (toolId === 'memory.save' || toolId === 'memory.forget') {
    const m = memoryFor(store); const pj = { project: args.project };
    const r = toolId === 'memory.save' ? await m.save(args, { replace: args.replace === true, provenance }) : await m.forget(args.project, args.topic, { provenance });
    if (!r.ok) throw Object.assign(new Error(r.code === 'conflict' ? `Conflict: "${r.existing.topic}" is already saved with a different value. Nothing was changed.` : `Memory change refused: ${r.code}`), { code: r.code });
    const check = toolId === 'memory.save' ? (await m.list(args.project)).some(e => e.topic.toLowerCase() === args.topic.toLowerCase() && e.value === args.value) : !(await m.list(args.project)).some(e => e.topic.toLowerCase() === args.topic.toLowerCase());
    return { tool: toolId, ok: check, ...pj, created: !!r.created, corrected: !!r.corrected, unchanged: !!r.unchanged, deleted: !!r.deleted };
  }
  throw Object.assign(new Error('No executor for this tool.'), { code: 'no_executor' });
}

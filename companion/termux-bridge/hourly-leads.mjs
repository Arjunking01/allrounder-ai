#!/usr/bin/env node
// ALLROUNDER AI — Hourly Lead-Generation Automation for Termux.
// Calls local FreeLLMAPI (127.0.0.1:3001) on a safe schedule, extracts structured website-creation leads,
// saves deduplicated leads into Turso via /api/missions (x-bridge-token), and notifies you on Android.
// NEVER auto-sends WhatsApp or Instagram messages (Level-2/Level-3 approval in the UI is always required).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const BASE = (process.env.ALLROUNDER_URL || '').replace(/\/+$/, '');
const BRIDGE_TOKEN = process.env.TERMUX_BRIDGE_TOKEN || '';
const FREELLM_URL = (process.env.FREELLMAPI_LOCAL_URL || 'http://127.0.0.1:3001/v1').replace(/\/+$/, '');
const FREELLM_KEY = process.env.FREELLMAPI_API_KEY || '';
const LEAD_NICHE = process.env.LEAD_NICHE || 'local clinics, coaching centers, cafes, and retail shops needing websites';
const LEAD_CITY = process.env.LEAD_CITY || 'Vijayawada and Hyderabad';
const INTERVAL_MIN = Math.max(Number(process.env.LEAD_INTERVAL_MIN || 60), 15);
const ONCE = process.argv.includes('--once');

if (!BASE || !BRIDGE_TOKEN || !FREELLM_KEY) {
  console.error('Set ALLROUNDER_URL, TERMUX_BRIDGE_TOKEN, and FREELLMAPI_API_KEY before running hourly-leads.mjs');
  process.exit(2);
}

function extractJsonArray(text) {
  const s = String(text || '');
  const i = s.indexOf('[');
  const j = s.lastIndexOf(']');
  if (i < 0 || j <= i) return [];
  try { const arr = JSON.parse(s.slice(i, j + 1)); return Array.isArray(arr) ? arr : []; } catch { return []; }
}

async function runCycle() {
  console.log(`[hourly-leads] Starting cycle (${new Date().toLocaleTimeString()})...`);
  const prompt = `Suggest up to 3 realistic prospect categories or public business lead templates for ${LEAD_NICHE} in ${LEAD_CITY} that benefit from a modern website. Return ONLY a JSON array of objects with keys: businessName, channel ("whatsapp" or "instagram_dm"), contact (placeholder or public business handle/phone format like "@handle" or "+919000000000"), city, niche ("website_creation"), score (60-95), notes. Never include personal private data or secrets.`;
  const r = await fetch(`${FREELLM_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FREELLM_KEY}` },
    body: JSON.stringify({
      model: process.env.LEAD_MODEL || 'auto',
      temperature: 0.3,
      messages: [
        { role: 'system', content: 'Return ONLY a valid JSON array. No markdown prose.' },
        { role: 'user', content: prompt }
      ]
    })
  });
  if (!r.ok) throw new Error(`FreeLLMAPI HTTP ${r.status}`);
  const d = await r.json();
  const content = d?.choices?.[0]?.message?.content || '';
  const leads = extractJsonArray(content).slice(0, 10);
  if (!leads.length) { console.log('[hourly-leads] No valid JSON leads returned this cycle.'); return; }

  const post = await fetch(`${BASE}/api/missions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
    body: JSON.stringify({ op: 'ingest_leads', source: 'termux_hourly', leads })
  });
  const res = await post.json().catch(() => ({}));
  if (!post.ok) throw new Error(res.error || `Ingest HTTP ${post.status}`);
  const added = res.added?.length || 0;
  console.log(`[hourly-leads] Saved ${added} new lead(s), skipped ${res.skipped?.length || 0} duplicate(s).`);
  if (added > 0) {
    try { await runFile('termux-notification', ['--title', 'ALLROUNDER AI Leads', '--content', `${added} new lead(s) queued in Turso for your Level-2/3 outreach review.`], { timeout: 8000 }); } catch {}
  }
}

for (;;) {
  try { await runCycle(); } catch (e) { console.error('[hourly-leads error]', e.message); }
  if (ONCE) break;
  await new Promise(r => setTimeout(r, INTERVAL_MIN * 60_000));
}

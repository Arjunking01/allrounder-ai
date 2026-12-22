// Phase E — browser-companion job protocol (pure, shared by server and companion). NOTHING here drives a browser.
// Selectors/UI automation live in companion/ and are UNVERIFIED against live sites (no logged-in session was available to test).
export const PROVIDERS = Object.freeze({
  claude: { id: 'claude', label: 'Claude (web)', origin: 'https://claude.ai', hosts: ['claude.ai'], automation: 'RESTRICTED_BY_TERMS', note: 'Anthropic Consumer Terms (retrieved versions) bar automated or non-human access (bot/script) except via an API key or explicit permission. Manual handoff only; use the API for automation.' },
  grok: { id: 'grok', label: 'Grok (web)', origin: 'https://grok.com', hosts: ['grok.com'], automation: 'TERMS_NOT_VERIFIED', note: 'Terms for scripted use were not verified; user must confirm before enabling assisted mode.' },
  chatgpt: { id: 'chatgpt', label: 'ChatGPT (web)', origin: 'https://chatgpt.com', hosts: ['chatgpt.com'], automation: 'TERMS_NOT_VERIFIED', note: 'Terms for scripted use were not verified; user must confirm before enabling assisted mode.' },
  gemini: { id: 'gemini', label: 'Gemini (web)', origin: 'https://gemini.google.com', hosts: ['gemini.google.com'], automation: 'TERMS_NOT_VERIFIED', note: 'Terms for scripted use were not verified; user must confirm before enabling assisted mode.' }
});
export const JOB_STATES = ['approved', 'opening', 'awaiting_user', 'ready', 'prompt_inserted', 'sent', 'collecting', 'collected', 'waiting_for_external_service', 'needs_user', 'failed', 'cancelled'];
export const TERMINAL = new Set(['collected', 'failed', 'cancelled']);
export const JOB_TRANSITIONS = {
  approved: ['opening', 'cancelled'], opening: ['awaiting_user', 'ready', 'needs_user', 'failed', 'cancelled'],
  awaiting_user: ['ready', 'needs_user', 'failed', 'cancelled'], ready: ['prompt_inserted', 'needs_user', 'waiting_for_external_service', 'failed', 'cancelled'],
  prompt_inserted: ['sent', 'needs_user', 'failed', 'cancelled'], sent: ['collecting', 'waiting_for_external_service', 'needs_user', 'failed', 'cancelled'],
  collecting: ['collected', 'waiting_for_external_service', 'needs_user', 'failed', 'cancelled'],
  waiting_for_external_service: ['opening', 'ready', 'failed', 'cancelled'], needs_user: ['opening', 'ready', 'failed', 'cancelled'],
  collected: [], failed: [], cancelled: []
};
export const canJobTransition = (a, b) => (JOB_TRANSITIONS[a] || []).includes(b);
/** Heuristic classification of visible page text. It only ever STOPS automation (never bypasses): login/MFA/CAPTCHA -> needs_user; usage limit -> waiting_for_external_service. */
export function detectBlock(text) {
  const t = String(text || '').slice(0, 5000).toLowerCase();
  if (/captcha|verify (that )?you('| a)re (a )?human|unusual activity|are you a robot|cloudflare.*(checking|challenge)/.test(t)) return { kind: 'captcha', state: 'needs_user', reason: 'A human-verification challenge is shown. Solve it yourself; automation will not attempt it.' };
  if (/\b(log ?in|sign ?in|continue with google|enter (the )?(verification|security) code|two-factor|2fa|multi-factor)\b/.test(t) && !/\bsigned in as\b/.test(t)) return { kind: 'login', state: 'needs_user', reason: 'Login or MFA is required. Sign in yourself; the companion never handles credentials.' };
  if (/(usage|message|rate) limit|limit (reached|exceeded)|too many requests|you('| a)ve (hit|reached) (your|the) (limit|cap)|try again (later|in \d+)|come back (later|at)|resets? (at|in|on)/.test(t)) return { kind: 'limit', state: 'waiting_for_external_service', reason: 'The service reports a usage limit. The mission is saved; resume when access is legitimately available. No account switching.' };
  return { kind: null, state: null, reason: null };
}
export const JOB_LIMITS = { promptChars: 20000, resultChars: 100000, files: 10, perMission: 50 };

export const JOB_MODES = Object.freeze(['manual_handoff', 'companion_assisted']);

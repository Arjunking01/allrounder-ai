// Runs only on the listed AI sites. claude.ai is deliberately EXCLUDED: Anthropic's consumer terms restrict scripted access (manual handoff only). It acts ONLY when the popup asks (after a user click). Selectors are UNVERIFIED against live sites
// (no logged-in session was available to test) and WILL break when sites change: on any doubt it reports needs_user instead of guessing.
const ADAPTERS = {
  'grok.com': { composer: ['textarea', 'div[contenteditable="true"]'], response: ['div.message-bubble', '[class*="response"]'] },
  'chatgpt.com': { composer: ['#prompt-textarea', 'div[contenteditable="true"]', 'textarea'], response: ['[data-message-author-role="assistant"]'] },
  'gemini.google.com': { composer: ['rich-textarea div[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'], response: ['message-content', '.model-response-text'] }
};
const adapter = () => ADAPTERS[location.hostname];
const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const first = sels => { for (const s of sels) { const el = [...document.querySelectorAll(s)].filter(visible).pop(); if (el) return el; } return null; };
const pageText = () => (document.body?.innerText || '').slice(0, 5000);
function block() { // mirrors src/lib/browser-jobs.js detectBlock (kept tiny; the server re-validates states)
  const t = pageText().toLowerCase();
  if (/captcha|verify (that )?you('| a)re (a )?human|are you a robot/.test(t)) return { kind: 'captcha', state: 'needs_user', reason: 'Human-verification challenge shown. Solve it yourself.' };
  if (/(usage|message|rate) limit|limit (reached|exceeded)|too many requests|try again (later|in \d+)/.test(t)) return { kind: 'limit', state: 'waiting_for_external_service', reason: 'Service usage limit reported. Resume when access is legitimately available.' };
  if (!first((adapter() || { composer: [] }).composer) && /log ?in|sign ?in|verification code/.test(t)) return { kind: 'login', state: 'needs_user', reason: 'Login/MFA required. Sign in yourself.' };
  return null;
}
async function sha256(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
chrome.runtime.onMessage.addListener((msg, _s, send) => {
  (async () => {
    const A = adapter(); if (!A) return send({ ok: false, state: 'failed', reason: 'unsupported_site' });
    const b = block(); if (b && msg.type !== 'status') return send({ ok: false, state: b.state, reason: b.reason, kind: b.kind });
    if (msg.type === 'status') return send({ ok: true, composerFound: !!first(A.composer), block: b });
    if (msg.type === 'insert') {
      const el = first(A.composer); if (!el) return send({ ok: false, state: 'needs_user', reason: 'Composer not found (site layout changed or not on a chat page).' });
      el.focus(); if (el.tagName === 'TEXTAREA') { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, msg.prompt); el.dispatchEvent(new Event('input', { bubbles: true })); } else { document.execCommand('selectAll', false); document.execCommand('insertText', false, msg.prompt); }
      const got = el.tagName === 'TEXTAREA' ? el.value : el.innerText; const ok = (await sha256(got.replace(/\r\n/g, '\n').trim())) === (await sha256(msg.prompt.replace(/\r\n/g, '\n').trim()));
      return send(ok ? { ok: true, promptSha256: await sha256(msg.prompt), note: 'Prompt inserted. Review it and press Send yourself.' } : { ok: false, state: 'needs_user', reason: 'Inserted text could not be verified against the approved prompt.' });
    }
    if (msg.type === 'collect') { const el = first(A.response); const text = el ? (el.innerText || '').trim() : ''; return send(text ? { ok: true, resultText: text.slice(0, 100000) } : { ok: false, state: 'needs_user', reason: 'No response found on the page.' }); }
    send({ ok: false, state: 'failed', reason: 'unknown_message' });
  })();
  return true;
});

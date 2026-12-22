// Phase 4.2i — regression: the agent-form controls must show a visible keyboard focus indicator (not only a border-colour change).
import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
test('[STATIC] agent-form input/textarea/select have a :focus-visible outline that is not "none"', () => {
  const m = css.match(/\.agent-form input:focus-visible[^{]*\{([^}]*)\}/); assert.ok(m, 'focus-visible rule exists');
  assert.match(m[1], /outline:\s*\d+px solid/); assert.doesNotMatch(m[1], /outline:\s*(none|0)/);
  for (const sel of ['.agent-form textarea:focus-visible', '.agent-select-label select:focus-visible']) assert.ok(css.includes(sel), sel);
});

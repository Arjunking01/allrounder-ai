import { validateRequest } from './_lib/request.js';
import { requireSession } from './_lib/auth.js';
import { validateChatInput } from './_lib/gateway.js';
import { runInference } from './_lib/inference.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 131072)) return;
  if (!(await requireSession(req, res))) return;

  const validated = validateChatInput(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const { messages, mode, providerId, model, temperature } = validated.value;
  const result = await runInference({ messages, mode, providerId, model, temperature, deadline: Date.now() + 55000 });
  return res.status(result.status).json(result.body);
}

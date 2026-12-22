# Infrastructure decisions (recommendations only; nothing provisioned)
- **Durable storage:** NOT resolved. Runs/skills/notifications use the existing KV adapter; if that is process-local on Vercel, state is lost on cold start. Recommendation: connect a Vercel-integrated KV/Blob store (owner approval, check free tier). 
- **Execution sandbox:** NOT investigated with current docs this session. Project tests/builds stay BLOCKED.
- **Vercel function limit:** all run/skill/notification/grant features were added as `api/missions.js` actions to stay within 12 functions; each `run_step` = ≤1 model call to fit the time limit.
- **Quick Tunnel:** may change on restart; diagnosed and reported, never assumed.

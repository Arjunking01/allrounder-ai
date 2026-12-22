# Security Model
- Every tool declares purpose, level, data accessed, modifies, external, reversible; registry rejects under-declared risk.
- Levels: 0–1 run; 2 needs scoped permission; 3 needs fresh approval bound to the exact action (single use, expiring); 4 additionally needs phrase `CONFIRM <toolId>`.
- Secrets: redacted from agent prompts; blocked from external payloads. Untrusted files/pages are wrapped as data; instruction-like text is flagged. Path access limited to granted roots; `.env`, keys and `..` rejected.
- Unavailable integrations (Android control, messaging) are registered as unavailable and denied with an honest reason.
- Unresolved: xlsx@0.18.5 vulnerable (reading disabled); no global login rate limit; Guardian heuristics (regex) are not a complete injection defence; approvals UI not built; audit log persistence not built.

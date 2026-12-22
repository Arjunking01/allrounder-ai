# RELEASE MANIFEST — ALLROUNDER AI Phase 2.0.2

**Project:** ALLROUNDER AI  
**Version:** 0.2.2  
**Phase:** 2.0.2 — Routing Reliability + Certification Checkpoint  
**Verification date:** 2026-11-17

## Archives (verified)

| Archive | Size (bytes) | SHA-256 | Integrity |
|---------|--------------|---------|-----------|
| ALLROUNDER-AI-Phase2.0.1-Certified-Candidate.zip | 102510 | d456b141c1c6264c21c98d4c79f19cd1ed48d69e14da65ce411e9d63612b08e1 | PASS |
| ALLROUNDER-AI-Phase2.0.2-FINAL-HANDOFF.zip | 105940 | 3898aca82721939f8c8baf0648eb5ade62c65300fe33887db1aa5d61e1b4013a | PASS |
| ALLROUNDER-AI-Phase2.0.2-RELEASE-WORKING.zip | 107332 | b37bd0f27a5d3c977e137effb266e49e429cda89d1fb4450c842ab3e6f16b416 | PASS |

## Test results
- Automated Node tests: **65 passed, 0 failed** (re-verified on clean working copy)

## Build status
- Vite production build: **NOT VERIFIED** in this environment (sandbox dependency install incomplete)
- Preferred path: Vercel Preview build once connector is restored

## Security / routing audit
- Gateway explicit opt-in (`ENABLE_VERCEL_AI_GATEWAY === 'true'`): **PASS**
- Model allowlist + available:false exclusion + round-robin (≤4): **PASS**
- Authentication (HMAC + timingSafeEqual + HttpOnly + fail-closed): **PASS**
- Request origin + size limits: **PASS**
- Frontend secret scan: **PASS** (no keys)

## Known limitations
- GitHub publication blocked (403 contents:write)
- Vercel connector unavailable in current tool catalog
- No provider credentials present → real inference not possible
- Production source was never fully recovered; Phase 2.0.2 is a recovery candidate, not a byte-identical Production snapshot

## Publication / deployment status
- GitHub branch `phase-2.0.2-certification`: **NOT CREATED**
- Vercel Preview: **NOT DEPLOYED**
- Production: **UNTOUCHED**

## Target infrastructure
- GitHub: Arjunking01/allrounder-ai
- Vercel project: allrounder-ai-phase1-1 (prj_KbabOFNG4m3fJbz03XrjUPCiBQBL)
- Production URL: https://allrounder-ai-phase1-1.vercel.app

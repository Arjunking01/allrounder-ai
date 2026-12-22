# Decision record — stable owner identity (DESIGN ONLY; NOT IMPLEMENTED; needs explicit owner approval)

**Status: PROPOSED. The current session-based ownership model is unchanged.** No migration, no record rewrite, no change to session revocation or approval-token binding was made in 4.2m.

## Problem
`owner` = the per-login session id. A new login is a new owner, so records are unreachable after re-login and a cross-login restore is NOT READY.

## Proposed separation (four distinct identifiers)
| Identifier | Purpose | Lifetime |
|---|---|---|
| `ownerId` (stable, random, server-issued) | Who owns data; key segment for `mission:/notif:/grant:/skill:/orun:/idem:` and the `owner` field | Permanent |
| `sessionId` | Authentication, revocation (`revoked:`), approval-token binding | One login |
| `approvalId` / `nonce` | Single-use authority for ONE tool call | Minutes |
| `taskId`, `missionId`, `blobId` | Object identity | Object lifetime |

An approval stays bound to the **session** that created it (not the owner), so a stable owner id never widens approval authority.

## Migration (if approved)
1. Add `ownerId` issuance at login (derived from a server-held secret + a single-user constant; one-user product).
2. Dual-read: lookups try `ownerId` then legacy session-id owner; no rewrite.
3. A one-time, owner-confirmed, journaled re-key (using the existing import-journal machinery) copies legacy records to the new owner; originals are kept until the owner confirms.
## Rollback
Re-point reads to the legacy owner key; the journal restores the pre-migration state. Because originals are retained, rollback loses nothing.
## Backup compatibility
Bundles carry `owner`; v1 bundles (session owner) would import through an explicit "adopt as ownerId" step, never silently. Pending approvals stay excluded regardless of owner.
## Risks
Key-segment changes touch every prefix; `task:`/`mission:` are global-keyed (`task:<id>`), so owner moves are value-only. A mistaken re-key could orphan records: hence dual-read, journal and retained originals. Session revocation must continue to key on `sessionId`.

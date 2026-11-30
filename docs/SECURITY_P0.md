# P0 Security Hardening Record

> Status: implemented 2026-11-29; second adversarial round patched. Working tree changes; not yet committed.
> Scope: server-side authz/projection, member sessions, audit log, 409 merge, secrets, rate limiting, duplicate-id rejection, snapshot visibility, token revocation.

## 1. Threat model changes

Before this round, LabFlow treated the browser as the security boundary:

- `PUT /api/labflow` was unauthenticated by default; `expectedRevision` was optional.
- Member PINs were hashed/verified in the browser; `GET /api/labflow` returned full members including PIN hashes.
- RBAC was UI-only; task/project/request fields could be changed by crafting a workspace PUT.
- 409 conflicts replaced local state with the server snapshot (silent data loss).
- No audit trail; corrupt local JSON was silently replaced with demo seed.
- Docker compose shipped default DB/admin/session secrets.

## 2. Implemented controls

| Area | Control |
| :--- | :--- |
| Workspace GET | viewer projection; anonymous gets member directory with emails blanked; no tasks/projects/requests; `weeklyTodos` limited to owner/project reviewer/manager or all members in `allowPeerAcceptance` mode; `sessionVersion` never serialized; nested task `leadAuthor`/`pi` emails blanked |
| Workspace PUT | member/admin session required; same-origin check; 60/min; complete snapshot (tasks/projects/members/venues/resources/weeklyTodos/directRequests/outreachTracks/checklistTemplates + notificationSettings + allowPeerAcceptance); positive `expectedRevision`; rejects any incoming member PIN hash; rejects duplicate top-level entity ids; server authz current→next; hidden-entity ids cannot be reused (server copy wins); stale revision returns 409 before authz |
| Member auth | `POST /api/auth/member` verifies scrypt-hashed PIN server-side (legacy salted SHA-256 verified once and auto-upgraded; plaintext PINs are rejected), sets HttpOnly `labflow_member_session` 7d with `sessionVersion`; no client-side PIN verify; derived `ADMIN_PI` accounts must use admin password; accounts without a PIN return `ADMIN_PIN_RESET_REQUIRED` |
| Admin PIN reset | `POST /api/auth/member/reset` (admin session, same-origin, 20/min) sets a new PIN, bumps `sessionVersion` + revision, audits `MEMBER_PIN_RESET`; it is the only activation path for pre-seeded/admin-created accounts without a PIN |
| First claim | disabled: no-PIN accounts cannot self-claim (no email/invite oracle); admins set the initial PIN. New members register only through an invite link (see 2.3); `ADMIN_PI` must use the admin password |
| PIN change/logout | increments `sessionVersion` and bumps workspace revision; admin password change rotates persisted signing secret and bumps revision |
| Server-managed fields | `sessionVersion` and PIN hashes rejected on any member create/update via workspace sync; existing PIN hashes are always preserved from the server; timestamps ignored in authz/audit diffs; `acceptedById` is immutable once set and only settable to self on ACCEPTED; reply authors/timestamps immutable |
| Task/project authz | task create requires a known project (or `proj-general`) plus participant/manager, blocks new `ACCEPTED` for non-admin, arbitrary PI assignment (including general tasks) and unknown PIs; project create requires PROJECT_LEAD + owner + non-PI_ONLY + non-ACCEPTED; ownership/lineage/assets/target URL/visibility changes limited to admin |
| Direct requests | existing replies immutable; only own-authored replies may be added; PRIVATE→PUBLIC blocked when thread contains other authors' replies (non-admin) |
| Resources | members may claim/release claim fields (status IDLE/OCCUPIED, currentUser/currentJob/hours/VRAM); metadata create/delete requires a manager; `resourceMovements` is append-only and non-managers may only append their own CLAIM/RELEASE; managers may append ADJUST |
| Literature | shared library; members may add items as themselves and edit/delete only their own; managers may edit/delete any; project/task links must exist; DOI normalized, URLs sanitized; ownership immutable |
| Weekly todos | owner may PENDING→SUBMITTED; ACCEPTED requires reviewer/manager/PROJECT_LEAD or `allowPeerAcceptance`; reviewers cannot manage todos of equal/higher role (PROJECT_LEAD cannot accept PI/SYS_ADMIN/PROJECT_LEAD todos); only lower-role targets may be assigned/deleted |
| Admin auth | scrypt + HMAC admin cookie 12h; login rate 30/min; admin password change rotates sessions |
| Registration | server-side PIN hashing; rate 20/hour/IP; fixed low-privilege role |
| Audit | per-save diff events appended to `WorkspaceConfig.auditLog` (cap 5000); PIN changes/settings separate; `/api/audit` admin-session only |
| Conflict | client 3-way `base/local/server` merge + retry (≤3); offline pending backs up local and loads server |
| Local store | corrupt JSON quarantined as `.corrupt-<ts>` + `LOCAL_STORE_CORRUPT`; no silent demo seed |
| Secrets | production requires `LABFLOW_SESSION_SECRET` with 64 random hex chars (weak/short/low-diversity rejected); weak/short/placeholder admin passwords trigger a random generated password; compose requires `POSTGRES_PASSWORD`/`LABFLOW_DEFAULT_ADMIN_PASSWORD`/`LABFLOW_SESSION_SECRET`; dev-only admin888 fallback |
| Rate limit | in-process buckets; behind a trusted proxy (`LABFLOW_TRUST_PROXY=1` or known PaaS) the client address is the `X-Forwarded-For` entry `LABFLOW_TRUSTED_PROXY_HOPS` (default 1) from the right, never the client-controlled left-most entry; live buckets are never evicted, overflow keys share one bucket |

## 2.1 Second adversarial round (2026-11-29)

An independent red-team build found one Critical and two High issues in the first P0/P1 build. All Critical/High findings were reproduced, fixed, and re-tested over HTTP.

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| Duplicate `member.id` bypassed authz (`Map` last vs `Array.find` first), allowing role escalation to `SYS_ADMIN` and PI identity spoofing | Critical | `findDuplicateIds` rejects duplicate ids across all top-level collections with `400 DUPLICATE_ENTITY_IDS`; sanitizer dedupes as a second layer; `storeAuth` requires a unique member match; authz also denies duplicate ids |
| Project snapshot returned PI_ONLY tasks to any project viewer; `SYS_ADMIN` could snapshot a PI_ONLY project it could not read | High | Snapshot GET filters tasks with `canViewTask` and members to visible participants; snapshot creation requires `canViewProject`; POST no longer returns the frozen payload; `filteredHash` covers the returned payload while `hash`/`valid` stay scoped to the full stored payload |
| Anonymous first claim could take over unclaimed low-role accounts | High | Self-claim disabled entirely: no-PIN accounts return `ADMIN_PIN_RESET_REQUIRED`; an admin must set the PIN in Members settings. New users register with their own PIN |
| Resource ledger accepted claims on resources held by others, client timestamps, and 5000-entry truncation after authz | Medium | Non-managers must claim an IDLE/unheld resource, release only their own hold, timestamps must be within 5 minutes; ledger length is checked before save |
| Rate limiter evicted live buckets; admin login shared one global bucket without a trusted proxy | Medium | Live buckets are never evicted (overflow bucket instead); PaaS proxy headers are auto-detected in addition to `LABFLOW_TRUST_PROXY=1` |
| Snapshot retention was global 200 | Medium | Per-project cap 50, global cap 1000; snapshot GET is limited to 30/min |
| Registration accepted unbounded names and arbitrary roles | Medium | Server-side name/email/PIN length checks, role allowlist, existing email conflict check |
| Admin logout did not revoke the admin token | Medium | Admin token payload carries an `adminSessionVersion`; logout increments it in the store; old tokens fail immediately |
| Duplicate ids in tasks/projects/resources/literature/etc. could create shadow records | Medium | Same duplicate-id rejection covers all top-level collections and nested checklist/reply ids; missing ids are rejected |
| Plaintext legacy PINs were still accepted | Low | Plaintext verification removed; only `scrypt$` and legacy `sha256$` (auto-upgrade) are accepted |
| Literature linked to a hidden project/task leaked the link target | Low | Viewer projection filters literature by visible project and task ids; save merge re-attaches hidden rows |
| Admin path skipped the 5000-movement ledger cap | Low | The workspace route enforces `RESOURCE_LEDGER_CAP` for every actor before save |
| Lint bypasses: `storeCore` import, `globalThis['process']`, empty `if (actor)` check, `if (actor.member) {}`, unreachable assertion | Low | Server-only path list extended; bracket/`as any` process access detected; auth checks require negation/guard or a nullable helper; `if (false) expect(...)` is flagged |
| Saved views shared one localStorage key across members | Low | Key is namespaced by member id; invalid `viewMode` rows are dropped |
| Digest GET could be triggered cross-site with the admin cookie; notification actor name was client-supplied | Low | Admin-cookie digest triggers require same-origin; event `actorName` is derived server-side and payload lengths are capped |

## 2.3 Third round: invite-only registration, lockout, request checks (2026-11-29)

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| Anyone could self-register and immediately read all tasks/projects, claim resources and post to lab channels | High | Registration requires an invite issued by an admin or system admin (`src/lib/memberInvites.ts`). The email carries a link with a random 256-bit token; only its sha256 is stored; single use; expires (1–30 days, default 7); re-issue rotates it; revoke kills it. Role and email come from the invite, never from the request. The receiver opens a prefilled form and only sets a PIN; the token is removed from the address bar on load. Without an email transport the link is shown once to the issuer to forward. |
| 4-digit PINs were brute-forceable (10/min per member+IP, no lockout, spoofable `X-Forwarded-For`) | Medium-High | 5 consecutive wrong PINs lock the account for 15 min, doubling per further lock up to 24 h (`src/lib/loginGuard.ts`); the admin password locks after 10 (cap 1 h). Each lock is audited (`MEMBER_LOCKED`/`ADMIN_LOCKED`) and emailed to the PI and system admins (fallback: digest recipients). Members settings show locks and failures; admins (and system admins for non-elevated accounts) can unlock; an admin PIN reset also unlocks. Per-client login cap 30/min. Lock state lives in `.data/labflow-security.json`, so failed logins never rewrite the workspace. PIN hashing moved to async scrypt so guesses do not block the event loop. |
| Client IP for rate limits came from the client-controlled left-most `X-Forwarded-For` entry | Medium | Right-most `LABFLOW_TRUSTED_PROXY_HOPS` entry (`src/lib/requestSecurity.ts#getClientIp`). |
| Guest accounts could claim idle resources | Medium | `AUDITOR_GUEST` may not change resources or record movements (`src/lib/authz.ts#authorizeWorkspaceMutation`). |
| Locking admin also revoked the member session but the UI stayed "signed in"; later saves silently failed | Medium | Admin `DELETE` ends only the admin session (plus the PI's member session, which rides on the admin password) and reports `memberSignedOut`; the client then reloads the member-filtered view. |
| One rejected save (403/428/401) was resent forever and blocked all later saves | Medium | The client backs up the rejected snapshot (last 3 kept in `labflow_conflict_backup_v1`), reloads the server copy and tells the user. |
| Digest could be sent by a cross-site GET carrying the admin cookie; cron secret accepted in the query string | Low-Medium | GET only accepts the cron secret in a header; admin-triggered sends must POST. `isSameOriginRequest` also rejects `Sec-Fetch-Site: cross-site/same-site`, so stripped Origin/Referer no longer passes. |
| `createdAt`/`updatedAt` edits bypassed authz and audit | Low-Medium | Server keeps `createdAt` of existing entities; `updatedAt` moves only when content changed and never into the future (`src/lib/workspaceSanitize.ts#pinServerTimestamps`). |
| Self-service profile edits were unvalidated (length, email format/uniqueness, remote tracking avatars) | Low-Medium | Same limits as registration; avatars must be inline `data:image/...` under 500 KB. |
| Owner could edit or reopen an accepted weekly todo while the signer remained | Low | Accepted todos are read-only except to admins; only a reviewer may reopen and must sign as themselves; checklist sync skips accepted items; UI checkbox disabled. |
| Admin snapshots could plant PIN hashes/`sessionVersion` on new members; SYS_ADMIN could delete a legacy PI without `accessRole` | Low | New members are stored without PIN/session version (activate via reset); delete checks use `deriveAccessRole`. |
| Sign-out left the lab's data in localStorage | Low | Sign-out clears every cached workspace slice (keeps only language and desktop-notification preference). |

Tests: `src/__tests__/securityHardening.test.ts` (23 cases). Each fix was reverted one at a time and the suite failed every time.

## 3. Verification

- `npx tsc --noEmit`: PASS.
- `npm run lint`: PASS.
- `npm run build`: PASS.
- `npx prisma validate` (temporary `DATABASE_URL`): PASS; `adminSessionVersion` column present.
- `npm test -- --run`: 21 files / 121 tests PASS.
- Real HTTP E2E on port 3100 (production build, temp data dir), 13 checks PASS:
  - anonymous projection, no-PIN member login 403
  - register + HttpOnly member cookie, own-profile PUT
  - missing revision 428, self-elevation 403, CSRF origin 403
  - admin login + audit, iCal auth
  - admin GET/PUT round-trip without server-managed fields
  - PIN change + old token revoked, login rate limit 429
  - admin password rotation rejects old admin cookie

E2E script: `%TEMP%\opencode\labflow-e2e.mjs` (local only, not committed).

Third-round HTTP recheck on the rebuilt production server (port 3105, fresh temp store, 9/9 PASS):

- no-PIN student/lead/guest login → **403 `ADMIN_PIN_RESET_REQUIRED`**; PI PIN login → **403 `ADMIN_PASSWORD_REQUIRED`**.
- admin reset student2 PIN → login **200**.
- duplicate member/task ids → **400 `DUPLICATE_ENTITY_IDS`**; duplicate nested reply id → **400**.
- snapshot GET filters PI_ONLY tasks and hidden-task member metadata; `viewerFiltered=true`, `filteredHash` equals an independently computed hash of the returned payload, `valid=true` for the full payload; POST response has no payload.
- SYS_ADMIN GET/POST on a PI_ONLY project snapshot → **403**.
- literature linked to a hidden project or hidden task absent from student2 projection.
- foreign resource claim and 1999 timestamp → **403**; legitimate claim → **200**.
- admin 5001-movement PUT → **400 `RESOURCE_LEDGER_CAP`**.
- admin logout then replay of the old cookie → `unlocked=false`; `/api/audit` → **403**.

Script: `%TEMP%\opencode\labflow-recheck3.mjs` (local only).

Independent red-team third round (ports 3232/3233, fresh temp stores, 54/54 checks PASS):

- no-PIN student/lead/guest accounts return `403 ADMIN_PIN_RESET_REQUIRED` regardless of email, case, or role injection; PI returns `ADMIN_PASSWORD_REQUIRED`; admin reset then login 200; new registration/login 200.
- filtered snapshot payload hash independently recomputed equals `filteredHash`; full `hash`/`valid` unchanged; hidden-task member metadata absent.
- hidden project/task literature absent; nested duplicate reply id 400; admin 5001 movements 400 `RESOURCE_LEDGER_CAP`.
- lint probes for `if (actor.member) {}` / `globalThis['process']` / `storeCore` import / unreachable assertion all flagged; legal `if (actor.member) { return 401 }` not flagged.
- C-1/H-1/M-1/M-2/adminSessionVersion/plaintext-PIN regressions all PASS.
- **No new Critical/High/Medium findings.**

## 2.2 Independent adversarial audit (falsification round)

A second independent subagent was asked to falsify the fixes, not confirm them. It found two High, two Medium and several Low issues that the prior rounds missed:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| Literature ids were trimmed/truncated **after** authz/merge, so `" lit-x "` could overwrite/delete hidden or other members' literature after sanitization | High | `findDuplicateIds` rejects whitespace, empty and >200-char ids before authz; literature sanitizer preserves the id verbatim; `dedupeById` is last-wins so authoritative merge copies win |
| Resource holder was a display name; renaming to the holder's name allowed releasing/stealing their resource | High | `LabResource.currentUserId` added and persisted (file + PG `ResourceSlot.currentUserId`); mock data and claim/release UI set/clear it; authz resolves legacy names only when unique, requires holder id for claim/release, and rejects rename spoofing |
| Legacy `role` was self-editable to `PI`; digest recipients matched `role==='PI'`, exposing TEAM_ONLY task titles by email | Medium | self role **and** access role are immutable in workspace PUT; digest recipients use `deriveAccessRole` (`ADMIN_PI`) only; when `PROJECT_LEAD` is a recipient, the sent digest is filtered to PUBLIC tasks/projects |
| Claiming could set `remainingHours`/`vramUtilPercent` to arbitrary values, bypassing ADJUST accounting | Medium | claim/release must transition status and bind `currentUserId`; hours 0-720, VRAM 0-100; movement `hoursDelta` must match the resource change; same-status accounting edits are rejected; release must zero hours/VRAM |
| A resource state change could omit the ledger movement (silent claim/release) | Medium | non-managers must include **exactly one** matching CLAIM/RELEASE movement per status transition; silent, duplicate or mismatched movements 403 |
| Lint accepted negated/comparison empty guards (`if (!actor.member) { warn }`, `if (actor.member === undefined) {}`) | Medium | non-nullable auth checks now require the then/else branch to stop with `return`/`throw`; nullable session helpers remain exempt |
| Deeper nested ids (`logicTree.children`, `assets.customLinks`, project handoff/inherited) were not checked | Low | recursive sibling-level id checks added; duplicate/missing/whitespace ids 400 |
| 5000-bucket overflow lets an attacker exhaust the shared overflow bucket | Low | documented; target buckets are not evicted, but a global edge limiter is still required |
| Unauthenticated `GET /api/labflow` has no rate limit and performs multiple full-store reads | Low | documented; put a CDN/edge rate limit in front for public deployments |

Recheck on the rebuilt server (port 3106, fresh store, 5/5 PASS): whitespace literature id 400 with both rows intact; renamed member release 403; inflated-hour claim 403; legit claim 8h / release 200; self role=PI 403; duplicate logic-tree id 400.

Final accounting/ID recheck (port 3107, fresh store, 4/4 PASS): release with `remainingHours=720`/`vramUtilPercent=100` + `hoursDelta=-8` → **403**; correct release (0/0) → **200**; silent claim/release without a matching movement → **403**; duplicate `project.assets.customLinks` id → **400**; malformed `logicTree.children={}` → **400** (not 500). The PROJECT_LEAD digest filter is covered by `notifications.test.ts` (`excludes PUBLIC tasks under restricted projects from a PROJECT_LEAD digest`).

Final independent re-audit (port 3271, fresh store, 6/6 PASS): silent claim/release → **403**; duplicate/wrong-type movement → **403**; correct claim/release → **200**; manager ADJUST → **200**; admin metadata edit → **200**; release 720/100 → **403**; snapshot/duplicate-id/project-link/malformed-logic regressions PASS. **No new Critical/High/Medium.** Only the known Low (`globalThis` alias in lint) remains.


Independent red-team recheck on the first production build (port 3102, fresh temp store):

- PIN-only overwrite of another member via workspace PUT → **403** (previously Critical).
- Project member rewriting `assets.github` → **403**.
- `proj-general` task with an arbitrary non-PI member as `pi` → **403**.
- Rewriting an existing `acceptedById` acceptance signature → **403**.
- Changing an existing direct-request reply `createdAt` → **403**.
- Resource claim appends a `ResourceMovement`; editing/deleting that event → **403** (append-only).
- Project snapshot creation is auth-gated; server hash verifies after JSON round-trip; anonymous POST → **401**.
- DOI lookup is auth-gated before any Crossref request; invalid DOI → **400**.
- 32-char low-entropy `LABFLOW_SESSION_SECRET` → health **500** at boot.

## 4. Residual risks (accepted for P0 / next round)

1. **Whole-snapshot architecture**: no per-resource REST/PATCH; conflict merge is client-side and coarse.
2. **Multi-instance CAS**: member login/PIN/register/admin password side writes are read-modify-write under an in-process lock; PostgreSQL still full delete/recreate; reads are multiple queries outside a transaction.
3. **Audit is mutable**: JSON array capped at 5000; no hash chain/immutability; failed logins/403/429 not recorded.
4. **CSRF**: same-origin check allows missing Origin/Referer for non-browser clients; no CSRF token; cookie is not `__Host-`.
5. **Resources**: members may claim/release with a server-bound `currentUserId`; hours 0-720 and VRAM 0-100 are checked, and the ledger `hoursDelta` must match the claim/release. Metadata edits/deletes and arbitrary accounting changes require a manager (`ADJUST`). No dedicated `/resources/:id/claim` endpoint.
6. **Notifications**: webhook/SMTP SSRF validation is literal/private-IP only (no DNS/redirect resolution); integration secrets plaintext file; event title/body/project tag are still client-supplied (actor name is server-derived), so a compromised member can still send phishing-shaped text to configured channels.
7. **Postgres lossy mapping**: null deadline → today, null projectId → `proj-general`, duplicate email rename; dangling refs on member/project deletion.
8. **No epoch/storeId**: reset/corrupt store can restart revision at 1; client lower-revision responses ignored.
9. **P1/P2 partial**: iCal, resource ledger, literature/BibTeX/DOI, project snapshots, command palette, and browser-local saved views are implemented. Still missing protocol/experiment runs, inventory consume/restock, snapshot export/diff/restore, cross-device saved views, API tokens/webhooks/MCP, and backup restore drills.
10. **Weekly-to-task sync**: when a peer/project reviewer accepts a todo linked to a task they cannot edit, the client skips the task checklist update to avoid a server 403; the todo status is authoritative until the task owner updates it.
11. **PIN hashing**: member PINs use scrypt (16-byte salt, 64-byte key); legacy salted SHA-256 hashes are verified once and auto-upgraded on successful login. Plaintext PINs are rejected; an operator with a pre-P0 plaintext store must reset those members' PINs.
12. **High-privilege activation**: pre-seeded/admin-created accounts without a PIN cannot self-claim; an admin sets the initial PIN from Members settings (or `POST /api/auth/member/reset`) without changing the member's role. Workspace PUT never accepts PIN hashes for existing members.
13. **Seeded demo accounts**: because self-claim is disabled, a public deployment must have the PI set PINs for the seeded accounts (or delete them) before use. Seeded emails remain public in the repo but are no longer an authentication factor.
14. **Admin token revocation is global**: there is one admin identity, so logging out increments one epoch and invalidates every admin cookie (intended on a shared workstation).
15. **Rate limiting is in-process**: multi-instance deployments enforce limits per instance; a shared Redis/edge limiter is still required for global guarantees.
16. **Saved views are local-only**: namespaced per member in `localStorage`, but not synced across devices; the view data is not covered by server authz.
17. **Postgres remains code-verified only**: `prisma validate` and the new `adminSessionVersion`/`currentUserId` columns pass, but no live PostgreSQL integration test exists in this environment; `writePostgresRecord` still deletes/recreates business tables.
18. **Bucket overflow**: when 5000 live buckets exist, new keys share one overflow bucket. An attacker can exhaust that bucket for the window; target buckets are never evicted. Deploy an edge/shared limiter for public traffic.
19. **Unauthenticated GET cost**: `GET /api/labflow` has no rate limit and performs multiple full-store reads + sanitization. Use a CDN/edge limiter and keep the public projection cheap.
20. **Legacy id migration**: new writes reject whitespace/empty/>200-char ids. A pre-existing store with such ids will read back unchanged and reject edits until an operator cleans them up; no automatic migration is included.
21. **Lint alias limit**: `const alias = globalThis; alias['process'].env` is not detected; direct `globalThis`/`window`/`self` forms are. Keep server-only imports as the primary boundary.

## 5. Files to review first

- `src/lib/authz.ts`
- `src/lib/workspaceAccess.ts`
- `src/app/api/labflow/route.ts`
- `src/lib/store.ts` (facade)
- `src/lib/storeCore.ts`
- `src/lib/storeAuth.ts`
- `src/lib/workspaceSanitize.ts`
- `src/context/LabFlowContext.tsx`
- `src/app/api/auth/member/route.ts`
- `src/lib/audit.ts`
- `src/utils/workspaceMerge.ts`

## 6. Operational notes

- Production must set strong `LABFLOW_DEFAULT_ADMIN_PASSWORD` and `LABFLOW_SESSION_SECRET` before first start.
- The persisted `sessionSecret` is authoritative after creation; changing the env var later will not sign out users.
- Put LabFlow behind HTTPS; member/admin cookies use `Secure` when the request is HTTPS.
- If behind a reverse proxy, set `LABFLOW_TRUST_PROXY=1` and `LABFLOW_TRUSTED_PROXY_HOPS` to the number of proxies that append to `X-Forwarded-For` (default 1); known PaaS environments (Vercel/Render/Fly/Railway/Cloud Run/Azure) are auto-detected.
- Invites and login lockouts are stored in `LABFLOW_DATA_DIR/labflow-security.json` (also in Postgres mode); keep that directory on a persistent volume. Configure Resend or SMTP so invites and lockout alerts are emailed; otherwise invite links are shown once to the issuing admin.
- First claim is disabled: a no-PIN profile returns 403 `ADMIN_PIN_RESET_REQUIRED`; the admin sets the PIN, then the member logs in.
- Back up `.data/` (local mode) or PostgreSQL + `.data/labflow-integrations.json` (Postgres mode).
- After pulling the `adminSessionVersion` change in PostgreSQL mode, run `npx prisma db push` once to add the column; the default is `0` and existing admin cookies are invalidated (users must unlock again).

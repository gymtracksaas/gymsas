# GYM-75 — Permanent staff deletion and audit retention

- Issue: GYM-75 (parent GYM-71; implements Q14 Option B; consumes GYM-85 deactivation).
  **Design only — no migration authored, no SQL applied, nothing deleted anywhere.**
- Verified baseline: `origin/develop` @ `16bc1f9` (`git rev-parse origin/develop` at authoring time).
- Evidence level: **SOURCE VERIFIED** (FK graph re-read from migration SQL, not from any summary).
  CI/DEV/product-approval evidence not claimed.
- Adversarial-review substitute: the EGA Skills MCP is not attached to this harness, so the
  protocol in the mission brief was applied manually: every FK rechecked in migration SQL,
  findings classified CRITICAL / IMPORTANT / MINOR, guesses labelled hypotheses.

## 1. Adversarial findings

- **CRITICAL — global Auth deletion is rejected by two independent mechanisms, either one
  fatal.** (a) `staff_memberships.auth_user_id → auth.users ON DELETE CASCADE`
  (`20260930120000_auth_access_foundation.sql:88`) plus `site_assignments → staff_memberships
  ON DELETE CASCADE` (:111-112): deleting the `auth.users` row silently erases that person's
  membership and site grants **in every gym they belong to** — cross-tenant collateral damage.
  (b) `payments.recorded_by_auth_user_id`, `payment_reversals.reversed_by_auth_user_id` and
  `private.idempotency_requests.actor_auth_user_id` are all `ON DELETE RESTRICT` to `auth.users`
  (`20261008181815_payments_v1.sql:303,434,482`): if the person ever recorded finance, the
  global delete **fails outright**. So global Auth deletion is both destructive where it
  succeeds and blocked where history exists. It cannot be the deletion mechanism.
- **CRITICAL — deactivation is not deletion and must never be presented as such.**
  Deactivation (GYM-85) sets `staff_memberships.revoked_at`: access stops, **nothing is deleted**,
  PII stays in `auth.users`, historical actor UUIDs stay attributable. Permanent deletion must
  additionally remove org-scoped access rows, scrub PII and leave a tombstone (section 3–4).
- **IMPORTANT — a deleted Auth user can still present a cryptographically valid JWT.**
  `SupabaseJwtGuard` verifies signature/issuer/expiry only (`supabase-jwt.service.ts:43-88`);
  it does not check that the subject still exists. Enforcement after deletion/deactivation is the
  **per-request scope lookup** (`resolveScope` finds no active membership → FORBIDDEN), not the
  guard. Any design relying on Auth deletion to invalidate sessions is wrong; short expiries
  bound the window but the DB check is the guarantee.
- **IMPORTANT — sole-Owner deletion is forbidden in Sprint 2, and the schema helps.**
  `staff_memberships_single_active_owner_uidx` guarantees at most one active Owner; application
  code must refuse to revoke/delete the last active Owner row of an organization (no ownership
  transfer approved, Q13). Owner deletion requests are rejected, not queued.
- **MINOR — nullable actor columns are unprotected by FK action.**
  `audit_events.actor_auth_user_id` and `organization_id` are nullable `REFERENCES` with no
  `ON DELETE` clause (`20261002114404:130-131`) → default NO ACTION. They neither cascade nor
  survive automatically: the deletion procedure must explicitly null-or-tombstone them (section 5),
  otherwise a future user-row delete is blocked or misattributed.
- Hypothesis (not verifiable from this harness — no hosted access): Supabase Auth admin-delete
  semantics and session-revocation latency on shared DEV. GYM-86 must confirm on an isolated
  fixture, never shared DEV destructive testing.

## 2. Complete FK graph (re-read from migration SQL at 16bc1f9)

| Referencing column | Target | ON DELETE | Migration |
|---|---|---|---|
| `app.staff_memberships.organization_id` | `app.organizations(id)` | CASCADE | 20260930_auth_access_foundation |
| `app.staff_memberships.auth_user_id` | `auth.users(id)` | **CASCADE** | same, :88 |
| `app.site_assignments → (organization_id, staff_membership_id)` | `staff_memberships(org,id)` | CASCADE | same, :111-112 |
| `app.site_assignments → (organization_id, site_id)` | `sites(org,id)` | CASCADE | same, :114-115 |
| `app.sites.organization_id` | `app.organizations(id)` | CASCADE | same |
| `private.platform_admins.auth_user_id` (PK) | `auth.users(id)` | NO ACTION (default) | 20261002114404:104 |
| `private.platform_admins.granted_by/revoked_by` | `auth.users(id)` | NO ACTION | same, :106-108 |
| `private.staff_invitations.organization_id` | `app.organizations(id)` | NO ACTION | same, :113 |
| `private.staff_invitations.issued_by_auth_user_id` NOT NULL | `auth.users(id)` | NO ACTION | same, :117 |
| `private.audit_events.actor_auth_user_id` NULL | `auth.users(id)` | NO ACTION | same, :130 |
| `private.audit_events.organization_id` NULL | `app.organizations(id)` | NO ACTION | same, :131 |
| `app.customers.organization_id`, site FK | org / sites | RESTRICT | 20261004120849_customer_memberships |
| `app.memberships` plan/customer/site FKs | plans / customers / sites | RESTRICT | same |
| `app.payments.recorded_by_auth_user_id` NOT NULL | `auth.users(id)` | **RESTRICT** | 20261008181815_payments_v1:303 |
| `app.payments` period/site FKs, `period_settlements → payments` | periods / sites / payments | RESTRICT | same |
| `app.payment_reversals.reversed_by_auth_user_id` NOT NULL | `auth.users(id)` | **RESTRICT** | same, :434 |
| `app.payment_reversals → payments` | `payments(org,id)` | RESTRICT | same |
| `private.idempotency_requests.organization_id` | `app.organizations(id)` | RESTRICT | same, :478 |
| `private.idempotency_requests.actor_auth_user_id` NOT NULL | `auth.users(id)` | **RESTRICT** | same, :482 |

Consequence: deleting an `auth.users` row cascades into memberships + site grants (all gyms),
is blocked by any finance/idempotency actor reference, and leaves platform_admins, invitations
and audit rows pointing at a missing user. **Therefore: never delete `auth.users` while any
RESTRICT reference or any other gym's membership exists — i.e. in practice, almost never from a
gym-scoped operation.** Organization-scoped removal is the mechanism (section 4).

## 3. Decision table: active / deactivated / deleted

| State | Login / API access | Historical finance/audit display | PII | Support-request view |
|---|---|---|---|---|
| Active | Full per role + sites | Live name attribution | Present | Full record |
| Deactivated (`revoked_at` set, GYM-85) | None — next-request FORBIDDEN via scope; still-valid JWT passes guard but every scope lookup fails | Unchanged, still attributed to the person | **Retained** (nothing scrubbed) | Record visible with "deactivated <timestamp>" |
| Permanently deleted (this design) | None (same enforcement as deactivated) | **Preserved, tombstoned**: actor UUIDs retained where RESTRICT demands; display renders "Former staff (removed <date>)" — never the name | **Scrubbed** org-scoped: invitation rows for the person revoked/consumed-only retained without email; `auth.users` row deleted only if no other gym membership and no RESTRICT reference remains, else retained but unlinked from this gym | Tombstone row + audit `staff.delete` event; reversible only by re-invitation as a new membership (no reactivation of the deleted row) |

Observable difference deactivated vs deleted: deactivation keeps PII and name attribution and is
visually "suspended staff"; deletion removes PII, replaces attribution with the tombstone label,
and writes an explicit audit event. A support request for a deactivated user shows who they were;
for a deleted user it shows only that a former staff record was removed on a date.

## 4. Organization-scoped removal procedure (forward shape, unapplied)

Owner-only (section 6), single transaction for the PostgreSQL half, Auth half conditional:

1. Verify caller is active Owner of the gym; refuse if target is the sole active Owner.
2. Explicit irreversible confirmation (section 7) already collected; re-assert inside the txn.
3. Set `staff_memberships.revoked_at` if not set (converges with deactivation state).
4. Revoke all active `site_assignments` rows for the membership (`revoked_at = now()`).
   Do **not** DELETE them: assignment history is the audit trail of who could access what.
5. Tombstone historical actor display: finance actor UUIDs (`recorded_by`, `reversed_by`,
   idempotency `actor_auth_user_id`) are RESTRICT-bound and stay byte-identical; attribution
   display switches to the tombstone label via the membership's deleted flag, never by editing
   finance rows. `audit_events.actor_auth_user_id` kept (NO ACTION permits retention);
   append a `staff.delete` audit event with gym, actor (Owner), timestamp and confirmation id.
6. Scrub org-scoped PII: revoke pending `staff_invitations` rows targeting the person
   (consumed/accepted rows stay as history without email re-display).
7. Auth principal: delete the `auth.users` row **only if** no other active staff membership
   references it in any organization **and** no RESTRICT reference exists; otherwise retain it.
   Multi-gym persons (section 8) therefore never lose their other gyms.

No `DELETE` touches `payments`, `payment_reversals`, `idempotency_requests`, `audit_events`,
`customers`, `memberships`, `membership_periods` or `period_settlements`. Ever.

## 5. Forward SQL shape (descriptive — no migration authored in this issue)

A future GYM-86 migration (risky class: grants/RLS + PII handling) adds, forward-only:

- `app.staff_memberships.deleted_at timestamptz` + partial index distinguishing
  deactivated (`revoked_at` set, `deleted_at` null) from deleted (both set);
- RLS: every existing `revoked_at IS NULL` predicate extended with `deleted_at IS NULL`
  (deleted rows are as invisible as revoked ones, in every policy from section-2 sources);
- a `staff.delete` audit event type allow-listed wherever event types are constrained;
- column-scoped grants for the Owner-executed procedure only (same transaction-scope pattern
  as GYM-85's `gymtrack.staff_admin_organization_id`: verified org id bound after the
  application-side Owner check, never a submitted id).

## 6. Authorization and session behaviour

- Owner-only: only an active Owner of the gym can deactivate or permanently delete staff of
  that gym; platform admins cannot delete gym staff through this path; staff cannot delete
  anyone. Sole active Owner is un-deletable (application refusal + unique-index invariant).
- JWT/session: deactivation and deletion both deny business actions on the **next request**
  (scope lookup fails). Already-issued tokens are not cryptographically revoked by this design;
  the DB check is the enforcement point (section 1). GYM-86 must specify token-lifetime bounds
  and whether Supabase session revocation is additionally invoked, verified on isolated fixtures.
- Concurrency/retry: confirmation ids make the procedure idempotent — re-running on an
  already-deleted membership is a safe no-op returning the tombstone; partial Auth/DB failure
  retries the Auth step only if the DB tombstone committed, never the reverse order (DB first,
  Auth last, so RESTRICT violations surface before any identity is removed).

## 7. Irreversible-confirmation semantics

Permanent deletion requires an explicit typed confirmation (e.g. staff identifier re-entry)
separate from the deactivation action, naming the person, the gym, and the PII consequence;
the confirmation id is stored on the audit event. There is no undo path: recovery from an
erroneous delete is re-invitation as a new membership with fresh grants, not resurrection of
the deleted row.

## 8. Multi-tenant person handling; reactivation

- Same `auth.users` identity in several gyms: deletion is per gym (section 4 step 7).
  The Auth row survives while any other gym's membership or any RESTRICT reference exists;
  other gyms observe zero change.
- Reactivation was **not approved** (Q14) and stays OPEN: deactivated staff are re-admitted
  only by a new invitation/membership at Owner discretion in a future decision; deleted rows
  are never reactivated.

## 9. Acceptance matrix

| GYM-75 criterion | Where decided |
|---|---|
| Decision table (permissions + historical display) | Section 3 |
| Owner-only; sole Owner forbidden | Sections 4.1, 6 |
| FK + RLS safe strategy; finance/audit preservation tests | Sections 2, 4–5 (test seams: isolated-fixture DELETE probes, JWT denial before/after, history-diff — GYM-86 executes, never on shared DEV) |
| Auth session/JWT after deletion and deactivation | Section 6 (+ finding 3) |
| Multi-tenant + reactivation surfaced before coding | Section 8 (reactivation OPEN) |
| Explicit confirmation; retention/anonymization approved | Section 7; retention OPEN below |

## 10. Open product/legal decisions (no invented periods)

1. **OPEN — retention period for tombstoned finance/audit attribution.** Options: (a) retain
   actor UUIDs indefinitely for financial audit integrity (recommended default given RESTRICT
   constraints make deletion technically impossible while referenced); (b) time-boxed
   anonymization after N years pending counsel. Requires legal/privacy approval; blocks GYM-86.
2. **OPEN — PII scrub scope for the retained Auth row** (multi-gym case): email retained while
   other gyms need it vs masked per gym. Requires privacy approval; blocks GYM-86 display contract.
3. **OPEN — reactivation** (not approved in Q14): blocks any re-admit implementation; deactivation
   design must not pre-create a `revoked_at`-clearing path (already excluded, consistent with GYM-85).

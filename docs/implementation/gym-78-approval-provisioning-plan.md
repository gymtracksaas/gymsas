# GYM-78 — Approval provisioning: implementation decision packet

Status: **implemented in this branch; locally verified; not delivered, not QA-accepted and
not environment-verified.**
This document is the decision and implementation record for GYM-78 ("Sprint 2 — Approval
provisions exactly one gym and protected Owner"). The code, SQL candidate, tests and
documentation are present in the branch named below. **No hosted Auth, mail, database,
migration application, deployment or provider setting was changed by this work.**

| Field | Value |
|---|---|
| Issue | [GYM-78](https://linear.app/egawilldoit/issue/GYM-78) |
| Implementation baseline | `baa5043ca7e9819353092df320c23e16c6daee69` (`origin/develop`) |
| Branch | `feat/78-approval_provisioning` |
| Worktree | `/home/ubuntu/gymsas-onboarding-78` |
| Linked decision registers | [GYM-72 lifecycle design](../architecture/sprint2-organization-onboarding-lifecycle.md) (D1–D13), [GYM-73 temporary-password contract](../security/gym-73-temporary-password-onboarding.md) (D1–D14) |
| Delivery owner | The parent task owns push, MR, CircleCI generation, final exact-head review and merge. This branch stops at a local commit. |

A tracker-`Done` state on GYM-72/73/77 is **not** evidence that any decision in their
registers was approved, and a decision is **not** evidence of delivery. This document
keeps the two apart.

## 0. Evidence levels, and what this document is not

| Label | Meaning |
|---|---|
| **SOURCE** | Read from the cited `path:line` at the baseline. |
| **DERIVED** | A security/consistency requirement that follows from a cited source rule. Not a product decision. |
| **OWNER DECISION** | A product or product/security choice recorded by the product owner in the owning register and in the GYM-78 issue thread. |
| **TECHNICAL RESOLUTION** | An architecture or implementation choice made by the implementing agent under the authorization of the task. It is not product policy and is not presented as one. |
| **LOCAL VERIFIED** | A command run in this worktree with no service connection; the command and result are recorded in §10 and §13. |
| **UNVERIFIED** | A gate this worktree could not run: real PostgreSQL, catalog generation, hosted Auth, mail, browser, deployment, QA. Never inferred from a local pass. |

**This document is not:** evidence of delivery, a hosted or database acceptance record, a
QA sign-off, or an environment-capability claim. A local unit, HTTP or structural test
establishes only what that test observes.

### 0.1 Environment limits of this implementation work

| Limit | Consequence |
|---|---|
| No local PostgreSQL, Docker, local Supabase or `pnpm test:database` | The real-PostgreSQL acceptance suite is written but **not run here**. It is a CircleCI/parent gate. |
| No hosted Auth, mail provider, browser, Vercel or provider network call | No hosted, mail, browser or deployment evidence. The provider adapter is exercised with doubles only. |
| No credentials read, printed or sourced; no `.env` opened | No secret was read, logged or quoted. The parent owns the Circle token. |
| No migration application and no database write | The candidate SQL is authored and hashed, not applied. `scripts/db/catalogs/20261019230000.json` in this worktree was not produced by this worker and is **not** generation evidence; the parent replaces or confirms it with CircleCI artifacts. |
| No push, MR, merge, Linear update or release | Delivery state lives in the parent task and the MR, never in this document. |

---

## 1. Verdict and current status

**The GYM-78 implementation is complete in this branch and locally verified. It is not
delivered, not merged, not QA-accepted and not environment-verified.**

The implemented outcome is the accepted one: an Admin approval of a pending Book a Demo
application creates **exactly one linked organization in `provisioning`, exactly one
protected Owner, and zero sites**; the decision is concurrency-safe by
`decisionVersion`; Admin eligibility is re-read inside every write transaction; the
operation is durable before the Auth call; the reserved ids are immutable and the
principal is bound once; Auth/mail calls stay outside database transactions; an unknown
provider outcome is reconciled only by the exact operation's reserved principal id and
trusted metadata, never by email; a server-owned hold stops finalization; the audit is
atomic with the write; and the database grants/RLS are narrowed to the restricted
runtime.

### 1.1 What is implemented

| Area | File | What it does |
|---|---|---|
| Approval orchestration | `apps/api/src/admin-approval/admin-approval.service.ts` | Claim → lease/fence → provider call outside any transaction → bind principal once → finalize org + Owner + operation + audit in one transaction. Replay returns the recorded outcome. Retry is explicit and never creates a second operation. |
| Lease/fence rules | `apps/api/src/admin-approval/provisioning-decision.ts` | Pure decision table for live/expired leases, `attempt`, terminal failures, `held`, `reconciliation_required`, and finalize recovery. |
| Server-owned ids | `apps/api/src/admin-approval/provisioning-identifiers.ts` | Deterministic operation, organization and reserved principal UUIDs plus a deterministic `<name>-<12-hex>` slug. |
| HTTP contract | `apps/api/src/admin-approval/admin-approval.controller.ts`, `admin-approval.validation.ts`, `admin-approval.errors.ts` | `POST /admin/applications/:id/approve`, `GET /admin/applications/:id/provisioning`, `POST /admin/applications/:id/provisioning/retry`; one-key body; closed sanitized conflict codes. |
| Auth administration | `apps/api/src/auth-admin/auth-admin.service.ts` | Native `fetch` to `/auth/v1/admin/users` with the server-only secret; custom reserved UUID + `app_metadata` correlation at create; read-back by reserved id; no SDK, no email lookup, no logging. |
| Ledger SQL | `supabase/migrations/20261019230000_provisioning_operations.sql` | `private.provisioning_operations`, FORCE RLS, Platform-Admin policies, write-once/immutable anchor trigger, narrow column grants, `approved_request_owner_insert` Owner policy. |
| Drizzle mapping | `apps/api/src/database/schema/provisioning-operations.schema.ts` | Typed mapping of the ledger; exported from the schema barrel. |
| Web state | `apps/web/src/lib/api/admin.ts` | Approval paths/body/wrappers, strict provisioning normalizer, `AdminApprovalConflictError`, code-based 409 classification. |
| Web journey | `.../[applicationId]/_actions/approve-application.ts`, `retry-provisioning.ts`, `_components/approve-form.tsx`, `retry-provisioning-form.tsx`, `provisioning-state.ts`, `page.tsx` | Two-step confirm/cancel, pending state, persisted progress/retry/error/held/reconciliation/complete states, conflict refresh, explicit retry only when the server says resumable. |
| Candidate generation | `scripts/db/verify-approval-candidate-catalog.mjs`, verifier/manifest/runtime-contract/CI updates | Approval-specific verification, generation determinism for `20261019230000`, frozen catalogs untouched. |

### 1.2 Decisions, and their class

The three classes are kept separate. No owner decision is claimed for a technical choice,
and no technical choice is presented as product policy.

**Owner product (and product/security) decisions already recorded**

| Register | Decision | Recorded owner answer |
|---|---|---|
| GYM-72 D2 | Activation | Internal, only after the password was changed, exactly one active Owner exists, a first site exists and no hold stands. (GYM-80 implements it.) |
| GYM-72 D3 | First site | Name only; `Africa/Casablanca` inherited with an optional valid timezone override. (GYM-80.) |
| GYM-72 D9 | Legacy invitations | Grandfather outstanding valid invitations through their existing expiry; stop new issuance only with the replacement cutover. Revoke-with-notice was rejected. |
| GYM-73 D1 | Gate expiry | 72 hours. |
| GYM-73 D2 | Repeat use before change | Allowed until the credential is changed or expires; no single-use claim. |
| GYM-73 D3 | Reissue | Admin-only, rotating; no self-service resend. |
| GYM-73 D4 | Recovery before first change | Admin-only rotating reissue, including a credential lost before the first change. |
| GYM-73 D5a | Provider mailer | Separate from the application sender. |
| GYM-73 D5b | Application sender | App-owned Resend HTTP transport, configurable verified sender and login URL, doubles only. |
| GYM-73 D6 | Existing address | Fail closed: never attach and never overwrite; the persisted outcome is `failed` because the provider's refusal is known. |
| GYM-73 D7 | Identity reuse | No automatic attachment and no credential overwrite; verified reuse is deferred, so one principal backs at most one provisioned organization for now. |

**Technical resolutions made by this implementation** (authorized by the task; not owner
product decisions)

| Register / gap | Resolution | Why it is technical |
|---|---|---|
| GYM-72 D1 | The operation ledger described in §1.1, with lease/fence, reserved ids, write-once principal and credential intent. | Persistence shape chosen to satisfy the accepted security requirements. |
| GYM-72 D8 | A server-owned `held_at` + `held` status on the operation row, checked under the organization mutex before finalization; no browser field can set it. | Mechanism for the accepted fail-closed stop. The Admin-facing hold/resume control remains GYM-79/80. |
| GYM-72 D11 | Extend the existing unversioned `/admin/applications` family. | Route convention follows the implemented boundary. |
| GYM-72 D12 | Deterministic `<slug-name>-<12 hex from operation id>` derivation. | Collision-safe, reproducible value for a globally unique column. |
| GYM-72 D13 | Admin create plus read-back by the reserved principal id, with `app_metadata` correlation; no email lookup and no blind re-create. | Provider capability and reconciliation mechanism. |
| GYM-73 D8 | Native `fetch` adapter in `apps/api/src/auth-admin/`, secret read once through `ConfigService`, no new SDK. | Transport choice. |
| GYM-78 B6b | The upstream GoTrue admin create accepts a custom UUID and `app_metadata` atomically, and the admin read returns a principal by id. | Official-source capability evidence, not a deployed-environment test. |

**Environment evidence:** none. No hosted Auth, mail, database, CI artifact or deployed
capability was observed by this worktree. The upstream source reading is not an
environment test.

### 1.3 What is not verified or delivered

| Gate | State |
|---|---|
| Real PostgreSQL / restricted-runtime acceptance (`apps/api/test/admin-approval.integration.test.ts`) | Written; **not run here** (boundary). Parent/CircleCI owns it. |
| Candidate catalog generation and determinism for `20261019230000` | Authored verifier and CI wiring; the local catalog file is **not** generation evidence. Parent/CircleCI owns it. |
| Migration application to shared DEV | Not done; parent owns the applied-but-unmerged slot procedure. |
| Hosted Auth (real admin create/read, duplicate-address response) | Not done; no credentials or endpoint calls. |
| Mail delivery, browser, deployment, hosted smoke | Not done. |
| GYM-79 credential delivery/change gate, GYM-80 first site/activation, GYM-87 cutover code | **Out of scope and not written here.** |
| QA / product acceptance of the feature | Not claimed. |

### 1.4 Boundaries preserved by the change

- Web owns presentation and session integration; NestJS owns the operation and the
  authorization; PostgreSQL constraints/RLS own the row and integrity limits.
- The approving Admin's verified identity is bound transaction-locally through the
  existing helpers; no organization, principal, role, status or site field is accepted
  from the browser.
- The runtime stays non-owner, non-superuser and non-BYPASSRLS. The new table has FORCE
  RLS, explicit column grants and no table-level UPDATE or DELETE.
- No remote call runs inside an open transaction. The audit insert shares the mutation
  transaction.
- The provisioned organization is `provisioning` with zero sites, so no operational
  access and no activation path is created.

---

## 2. Source inventory (API / SQL / Auth)

Every row cites the baseline SHA. "Reuse verdict" states how an approval command may use
the component — as-is, after refactoring, or not at all.

### 2.1 Admin application review boundary (GYM-77)

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/admin-applications/admin-applications.controller.ts` | `AdminApplicationsController` `:37-63` | `@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)` `:35`; `@Controller('admin/applications')` `:36` (unversioned). Routes `GET /` `:40-48`, `GET /:id` `:50-53`, `POST /:id/reject` `:55-63`. | **Extend the same route family.** The new routes live in a **NEW** `admin-approval` controller in the new module (§12.2) — a **second controller class, not a second route family**: the paths stay under `/admin/applications`, and no existing route moves or is renamed. |
| `apps/api/src/admin-applications/admin-applications.service.ts` | `applicationProjection` `:26-38`; `list` `:99-127`; `get` `:129-141`; `reject` `:153-209` | Explicit projection naming every returned column `:26-38`; technical receipt columns are never projected `:18-24`. Eligibility re-read **inside** the write transaction `:161-163`. One conditional UPDATE `:165-181`; on no row, re-read and 404 / "no longer pending" / "stale version" `:183-193`; audit in the same transaction `:195-205`. | `list` / `get` reusable as-is. **`reject`'s single-UPDATE shape is not reusable for approval** (§4.4). `applicationProjection` reusable, but the provisioning state needs its **own** projection: the web normalizer silently drops unknown keys (`apps/web/src/lib/api/admin.ts:437-472`). |
| `apps/api/src/admin-applications/admin-applications.validation.ts` | `ADMIN_APPLICATION_STATUSES` `:17`; `adminApplicationStatusFilter` `:49-60`; `adminApplicationPagination` `:62-82`; `adminApplicationId` `:84-89`; `adminDecisionVersion` `:99-108`; `adminRejectBody` `:118-131` | `adminRejectBody` accepts **exactly one** key and rejects every other key `:126-129`. `adminDecisionVersion` accepts a nonnegative safe integer only `:100-107`. | **Reuse the rule, do not fork it.** `adminApproveBody` in the new `apps/api/src/admin-approval/` module delegates to the same `adminDecisionVersion`; the existing `admin-applications` package is unchanged. |
| `apps/api/src/admin-applications/admin-applications.module.ts` | `AdminApplicationsModule` `:9-13` | Imports `AuthModule`, `PlatformAdminModule`, `AdminProvisioningModule`; provides `AdminApplicationsService`. | Reuse. Register the new orchestrator provider in the **new sibling module** `apps/api/src/admin-approval/admin-approval.module.ts` (§12.2), so the `admin-applications` package stays UNCHANGED. |

### 2.2 Admin provisioning, lifecycle, invitations

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/admin-provisioning/admin-provisioning.service.ts` | `createOrganization` `:139-183`; `createSite` `:248-273` | Requires `name` **and** `slug` `:140-145`; slug pattern `:146-150`; `23505` → `ConflictException('Organization slug already exists')` `:179-181`; insert + audit in one `withIdentityWrite` `:157-177`. Defaults: currency `MAD`, timezone `Africa/Casablanca`, status `provisioning` (`apps/api/src/database/schema/organizations.schema.ts:11-18`). | **`createOrganization` is not callable** from the approval path — it opens its own transaction `:157` and cannot share one with the Owner insert. It also derives the organization id from the column default (`organizations.schema.ts:6`) and never sets `status`, so it cannot satisfy the reserved-id design even after refactoring. Its validation helpers (`:66-104`) are reusable. **`createSite` is forbidden** for GYM-78 (zero sites). |
| `apps/api/src/admin-provisioning/organization-write-lock.ts` | `acquireOrganizationMutex` `:7-14`; `lockOrganizationForAdminWrite` `:16-27` | Advisory, transaction-scoped `pg_advisory_xact_lock(hashtextextended(uuid::text, 230026))` `:11-13`, keyed on the organization id. `lockOrganizationForAdminWrite` = mutex **plus** `FOR UPDATE` on `app.organizations` `:20-26`. | **Reuse `acquireOrganizationMutex` on the caller's `tx`.** Do **not** use `lockOrganizationForAdminWrite` before the organization row exists — it returns `undefined` and the caller would answer 404. |
| `apps/api/src/admin-provisioning/admin-audit.service.ts` | `AdminAuditService.record` `:22-31`; `resourceType` union `:9-15` | Inserts `private.audit_events` on the supplied `tx`, `metadata` stored **verbatim** `:29`. | Reuse `record`. The `resourceType` union is a **closed TypeScript union** — an approval event needs a new member. That is one of the shared files (§10.4): this one, plus the schema barrel `apps/api/src/database/schema/index.ts`, which §12.2 also lists as an EDIT. |
| `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts` | `activate` `:65-95`; `suspend` `:97-121`; `countReadiness` `:123-138` | Readiness = `siteCount >= 1 AND activeOwnerCount = 1` `:74-77`. `activate` accepts `provisioning`/`suspended` `:70-71`; `suspend` accepts `active` only `:102-103`. | **Not called by GYM-78.** It is the *proof* that the zero-site organization stays non-operational: `activate` throws `ConflictException('Organization requires at least one site')` `:74-75`. |
| `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts` | `accept` `:132-233` | Identity + token digest `:133-134` → `withIdentityWrite` `:137` → read invitation `:139-147` → **org mutex** `:152` → `FOR UPDATE` `:153-157` → role/email match `:159-164` → scope GUC `:166` → org must be `provisioning` `:168-175` → **one-active-Owner check** `:177-188` → `INSERT INTO app.staff_memberships (organization_id, auth_user_id, role) … 'owner'` `:191-195` → consume `:198-210` → audit `:212-219`; `23505` → `invalidInvitation()` `:227-232`. | The **shape** is what approval needs; the method itself is bound to a token and the recipient's own bearer token. The one-active-Owner read `:177-188` and the mutex `:152` are reusable. |
| `apps/api/src/owner-invitations/current-auth-account.service.ts` | `getCurrentAccount` `:15-81` | Reads `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY` `:22-23`; `GET {SUPABASE_URL}/auth/v1/user` with the **caller's** bearer `:30-39`; 5 s timeout `:38`; asserts the returned id equals the expected id `:54`; returns `{id,email,confirmed}` `:56-71`; fails closed `503 AUTH_UNAVAILABLE` `:74-80`. | **Not an admin adapter** (§7). Its shape (raw `fetch` to `/auth/v1`, `ConfigService` read, fail-closed 503) is the pattern the implemented admin adapter mirrors. |
| `apps/api/src/owner-invitations/owner-invitations.service.ts` | `issueOrReplace` `:113-208`; `revoke` `:210-248` | Mutex `:131`; org must be `provisioning` `:137-139`; no active Owner `:144-155`; insert `:170-188`; audit `:190-198`; TTL 72 h `:16`. | Not reusable for approval — GYM-78 issues **no** invitation. The mutex and the "no active Owner" precondition are reusable. |

### 2.3 Identity, authorization, database

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/platform-admin/platform-admin.guard.ts` | `canActivate` `:21-39` | No identity → 401 `:26-28`; live eligibility read inside `withIdentity` `:30-33`; not eligible → 403 `:34-36`. | **Reuse unchanged.** |
| `apps/api/src/platform-admin/platform-admin.service.ts` | `isEligible` `:8-22` | `SELECT EXISTS (… FROM private.platform_admins WHERE auth_user_id = $1 AND revoked_at IS NULL)` `:12-19`. | **Reuse unchanged**, re-read on the `tx` inside the claim transaction exactly as reject does (`admin-applications.service.ts:161`). |
| `apps/api/src/auth/supabase-jwt.service.ts` | `verify` `:43-88` | JWKS `:17-20`; issuer `${SUPABASE_URL}/auth/v1` `:22-24`; `jwtVerify` with issuer + `audience='authenticated'` `:63-67`; `sub` required `:72-74`; `payload.role` must be `'authenticated'` `:76-78` (a service-role token can never satisfy a user check). | **Reuse unchanged.** The approval path never reads identity from a body. |
| `apps/api/src/auth/supabase-jwt.guard.ts` | `canActivate` `:26-50` | Missing/invalid bearer → 401 `:36-38`, `:40-48`. | **Reuse unchanged.** |
| `apps/api/src/database/database.service.ts` | `withIdentity` `:79-92`; `withIdentityWrite` `:96-106`; `withAnonymousWrite` `:116-124` | Both protected helpers bind `gymtrack.auth_user_id` transaction-locally (`:85-87`, `:100-102`); commit/rollback clears it. `withAnonymousWrite` deliberately binds **no** identity. | **Reuse `withIdentityWrite` for claim and finalize.** Never `database.db` outside the callback; never `SET LOCAL ROLE`; never `request.jwt.claims` (`apps/api/AGENTS.md:14`). Note `max:1` `:45` — the API process holds one session, so an approval must not fan out connections. |
| `apps/api/src/database/schema/demo-requests.schema.ts` | `demoRequests` `:13-27`; `demoRequestRateLimits` `:29-34`; `demoRequestReceipts` `:45-49` | Drizzle mapping of the three GYM-76 private tables; the file states the mappings "are not a second migration history" `:9-10`. | Reuse `demoRequests`. The new ledger is mapped in `apps/api/src/database/schema/provisioning-operations.schema.ts` and exported from the schema barrel. |
| `apps/api/src/database/schema/organizations.schema.ts` | `organizations` `:5-25` | `slug` **globally unique** `:8`; currency default `MAD` `:11`; timezone default `Africa/Casablanca` `:12-14`; `status` `provisioning\|active\|suspended`, default `provisioning` `:15-18`. | Reuse. GYM-78 inserts with the `provisioning` default and never sets the status. |
| `apps/api/src/database/schema/staff-memberships.schema.ts` | `staffMemberships` `:29-85` | `role` nullable for custom roles `:38`; `staff_memberships_role_check` `:51-54`; `staff_memberships_effective_role_check` `:57-60`; `staff_memberships_role_exclusive_check` `:63-66`; `staff_memberships_active_member_uidx` `:74-76`; **`staff_memberships_single_active_owner_uidx` `:77-79`**; `staff_memberships_org_custom_role_idx` `:80-83`. | **Reuse unchanged.** GYM-78 inserts `(organization_id, auth_user_id, role='owner')` and leaves `custom_role_id` NULL. |
| `apps/api/src/database/schema/audit-events.schema.ts` | `auditEvents` `:5-19` | `eventType`, `actorAuthUserId?`, `organizationId?`, `resourceType?`, `resourceId?`, `metadata` jsonb `:12-15`. Rows are private and immutable to the runtime (`REVOKE UPDATE, DELETE`, `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:290-291`). | Reuse unchanged. |
| `apps/api/src/me/me.service.ts` | `legacySites` `:119-138` | For `role === 'owner'`: `sites: []` when the organization is `provisioning` `:127-129`; otherwise the real sites. | A GYM-78 Owner would receive `{id, name, role:'owner', status:'provisioning', sites: []}` from `GET /v1/me/context`. There is **no** onboarding-step or credential-gate indicator anywhere in the context response. GYM-79/80 surface; does not block GYM-78. |
| `apps/api/src/customer-domain/scope/customer-scope.ts` | `resolveScope` `:62-131`; `assertCustomerPermission` `:174-202`; `withCustomerWrite` `:477-519` | `withCustomerWrite` = `withIdentityWrite` `:485` → **mutex first** `:486` → then resolve the live scope `:487-491` → permission assertion `:492-497` → co-grant assertions `:498-516` → work `:517`. Writes to a non-`active` organization ⇒ `ORGANIZATION_NOT_ACTIVE` `:193-194`. | **DERIVED:** the approval path must mirror this ordering — take the mutex **before the Owner-set read and the Owner write** (§3.4). The operation-row and application-state re-reads that precede the mutex in §4.4 step 4 are the **finalize's** own state check, not a read of the Owner set. |

### 2.4 SQL definitions that matter (exact text)

**One active Owner** — `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS staff_memberships_single_active_owner_uidx
  ON app.staff_memberships (organization_id) WHERE role = 'owner' AND revoked_at IS NULL;
```

**Staff membership FK to `auth.users`** — `20260930120000_auth_access_foundation.sql:86-90`:
`FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE CASCADE`.

**Runtime grants** — `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:277-281`:

```sql
GRANT SELECT, INSERT ON app.organizations TO gymtrack_runtime;
GRANT UPDATE (name, phone, email, currency, timezone, updated_at) ON app.organizations TO gymtrack_runtime;

GRANT SELECT, INSERT ON app.sites TO gymtrack_runtime;
GRANT UPDATE (name, timezone, updated_at) ON app.sites TO gymtrack_runtime;
```

`:283-284` grant only `SELECT` on `app.staff_memberships` and `app.site_assignments`;
`:290-291` revoke `DELETE` on organizations/sites and `UPDATE, DELETE` on
`private.audit_events`.

**Admin organization INSERT policy** — `20261002114404_reconcile_admin_metadata_schema.sql:210-214`:

```sql
CREATE POLICY admin_organizations_insert ON app.organizations
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (status = 'provisioning' AND EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));
```

**DERIVED:** the approval's organization INSERT is already authorised by this policy,
provided the transaction is bound to the approving Admin's `gymtrack.auth_user_id` and the
inserted status is `provisioning`. **No new organization grant is required.**

**Private schema lockdown** — `20261002114404_reconcile_admin_metadata_schema.sql:15-17`:
`REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;`
`GRANT USAGE ON SCHEMA private TO gymtrack_runtime;` `REVOKE CREATE … FROM gymtrack_runtime;`

**Owner acceptance INSERT policy** — `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`:

```sql
CREATE POLICY invitation_recipient_owner_insert ON app.staff_memberships
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    role = 'owner'
    AND revoked_at IS NULL
    AND auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM private.staff_invitations invitation
      WHERE invitation.organization_id = staff_memberships.organization_id
        AND invitation.target_role = 'owner'
        AND invitation.target_email = lower(NULLIF(current_setting('gymtrack.auth_email', true), ''))
        AND invitation.token_hash = NULLIF(current_setting('gymtrack.invitation_token_hash', true), '')
        AND invitation.consumed_at IS NULL
        AND invitation.revoked_at IS NULL
        AND invitation.expires_at > now()
    )
    AND staff_memberships.organization_id =
      NULLIF(current_setting('gymtrack.invitation_organization_id', true), '')::uuid
  );
```

**Provisioning-only Owner trigger** — `20261002182000_accept_owner_invitation.sql:103-131`:
`SECURITY INVOKER`, `BEFORE INSERT ON app.staff_memberships FOR EACH ROW`; raises
`42501 'Owner membership requires a provisioning organization'` when
`current_user = 'gymtrack_runtime'` and the new row is an unrevoked Owner whose
organization is not `provisioning`.

**Owner INSERT column grant** — `20261002182000_accept_owner_invitation.sql:91-98`:
`REVOKE ALL ON app.staff_memberships FROM gymtrack_runtime;`
`GRANT SELECT ON app.staff_memberships TO gymtrack_runtime;`
`GRANT INSERT (organization_id, auth_user_id, role) ON app.staff_memberships TO gymtrack_runtime;`

**Application decision columns and constraints** —
`supabase/migrations/20261019130000_demo_requests.sql:28-31`, `:51-52`, `:55-66`:
`status text NOT NULL DEFAULT 'pending'`; `decision_version integer NOT NULL DEFAULT 0`;
`decided_at`; `decided_by_auth_user_id uuid REFERENCES auth.users(id)`;
`CHECK (status IN ('pending','rejected','approved'))`; and a decision check that requires
`pending` to have no decided state and `decision_version = 0`, and `rejected`/`approved` to
have `decided_at`, `decided_by_auth_user_id` and `decision_version >= 1`.

**Application column grants** — `20261019130000_demo_requests.sql:161-181` and
`20261019140000_admin_application_review.sql:12-16`:
the runtime may `INSERT` only the six submission columns, and `UPDATE` only
`(status, decision_version, decided_at, decided_by_auth_user_id, updated_at)`;
the Admin review migration additionally grants `SELECT (full_name, email, phone,
gym_name, submitted_at, updated_at)`.

**Receipt relation** — `supabase/migrations/20261019170000_demo_request_receipts.sql:24-36`
with grants `:41-49` and policies `:54-66`. Its header states the rule that matters here:
"Applicant PII and decision state stay on `private.demo_requests`, which remains the
single authoritative application record" `:3-4`.

**Isolation migration** — `20261019180000_admin_application_review_isolation.sql:37-44`
drops the idempotency SELECT policy. **SOURCE consequence:** the only runtime SELECT
policies that expose `private.demo_requests` rows are the Platform Admin ones, so a
non-Admin runtime transaction sees zero rows even with the receipt digest (asserted by
`apps/api/test/admin-applications.integration.test.ts:286-309`).

---

## 3. Protected Owner invariants

### 3.1 What the index guarantees, and what it does not

`staff_memberships_single_active_owner_uidx`
(`supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`, mirrored in
Drizzle at `apps/api/src/database/schema/staff-memberships.schema.ts:77-79`) guarantees
**at most one unrevoked Owner per organization**. It does **not**:

1. prevent revoking the last Owner — the predicate excludes revoked rows, so the
   organization can be left with zero active Owners (this is why
   `AdminLifecycleService.activate` re-checks `activeOwnerCount !== 1`,
   `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:76-77`);
2. prevent a *second* Owner after the first is revoked (the index constrains only the
   unrevoked set);
3. tie an Owner row to the application that produced it;
4. protect the row from revocation by a privileged path — the protection is the API
   refusal plus the RLS predicate `role = 'manager'` in `owner_staff_deactivate_update`
   (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:45-58`);
5. offer a `DELETE` path — the runtime has no `DELETE` grant on
   `app.staff_memberships`, so only the `auth.users` cascade
   (`20260930120000:88`) can remove one.

**DERIVED:** "exactly one protected Owner" is a **successful-provisioning** invariant,
enforced by the index **plus** the API's explicit active-Owner read **plus** RLS. GYM-78
must create it and must not weaken any of the three.

### 3.2 The issuance / acceptance split

| Capability | Who may do it | Where |
|---|---|---|
| `INSERT` an **invitation** | Live Platform Admin, `target_role='owner'`, org `provisioning`, no active Owner | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:14-37`; grant `:63` |
| `SELECT` the invitation | Admin, or the verified recipient bound by token digest + email | `20261002181000:5-12`; `20261002182000:5-11` |
| `UPDATE` (revoke/consume) the invitation | Admin, or the recipient consuming it | `20261002181000:39-54`; `20261002182000:65-89` |
| `INSERT` the **Owner membership** | **Only the invited, confirmed recipient** | `20261002182000:43-61`; grant `:93` |

**SOURCE consequence — the fact the ticket turns on:** an Admin **cannot** insert the
applicant as Owner today, for two independent reasons: the only INSERT policy requires the
inserting identity to equal the invited identity (`20261002182000:48`) and to hold a
matching pending invitation (`:49-58`); and the Admin paths never set
`gymtrack.auth_email` / `gymtrack.invitation_token_hash`. GYM-72 §F says the same in prose:
"GYM-78 needs a narrow approved-request provisioning path, **not fake invitation GUCs**,
broad staff grants, a migration connection or an Auth admin key used as business
authorization" (`../architecture/sprint2-organization-onboarding-lifecycle.md:316-321`).

### 3.3 The Owner INSERT the approval path uses

**Implemented:** the forward migration adds a narrow policy `approved_request_owner_insert`
on `app.staff_memberships`, `FOR INSERT TO gymtrack_runtime`, whose `WITH CHECK` proves:

- `role = 'owner' AND revoked_at IS NULL AND custom_role_id IS NULL`;
- `auth_user_id` equals the **recorded** `auth_user_id` of a matching operation row for
  the same organization, and that recorded id is non-null. Without this clause the runtime
  could attach any `auth.users` id as the protected Owner, including a pre-existing
  multi-gym identity. The database cannot prove where the id came from, so this clause is
  the only server-side anchor against an email-match attach;
- that operation's `application_id` is an application with `status = 'approved'`;
- the operation is in `claimed`, `auth_pending` or `failed` and has no `held_at`. The
  finalize runs while the operation is `auth_pending`;
- no transaction-local operation scope is used. The anchor is the server-written operation
  row, not a self-asserted GUC.

**Constraints preserved by that policy:**

- it does **not** sub-query `app.staff_memberships` to test "no active Owner" — the
  self-reference would cause the documented infinite-recursion failure
  (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:8-15`). The one-Owner
  guarantee comes from the partial unique index, which is not an RLS predicate;
- it needs no new membership grant — `GRANT INSERT (organization_id, auth_user_id, role)`
  already exists (`20261002182000:93`);
- the existing trigger `require_provisioning_owner_organization` stays in force and
  verifies `provisioning` at the moment of the insert.

### 3.4 What the approval path must preserve, and must not widen

**Must preserve:** the partial unique index; the provisioning-only Owner trigger; only the
three granted columns, with `role='owner'` and `revoked_at IS NULL`; the Owner insert
only while the organization is `provisioning` and only for the **server-reserved**
organization id; a provider-returned principal id, never an email string; the org mutex
taken before the Owner-set read and write; exactly one operation per application; audit
written in the same transaction with ids and stage codes only; every protected query on
the `tx` supplied by `withIdentity` / `withIdentityWrite` under `gymtrack_runtime`.

**Must preserve — the identity binding of the finalize.** The claim, the finalize and the
retry all run inside the **approving Admin's** authenticated request transaction, with
**that Admin's** `gymtrack.auth_user_id` bound by `withIdentityWrite`. No background
worker and no arbitrary identity may finalize. Three source facts make this load-bearing:

- `admin_organizations_insert` requires the bound identity to be a **live** platform
  admin (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:210-214`),
  so a differently-bound transaction cannot insert the organization at all;
- the trigger `require_provisioning_owner_organization` is `SECURITY INVOKER` and reads
  `app.organizations` through the same transaction
  (`supabase/migrations/20261002182000_accept_owner_invitation.sql:114-116`), so a
  transaction that cannot see the org row gets `organization_status IS NULL` and the
  `42501` guard fires;
- the only runtime-visible path to **another** organization's active Owner rows whose
  predicate the approval's transaction can actually satisfy is
  `admin_active_owner_readiness_select`
  (`supabase/migrations/20261002180000_add_organization_lifecycle_commands.sql:5-17`),
  which requires a live platform-admin identity **and** the
  `gymtrack.admin_readiness_organization_id` scope. **The "no active Owner" read must use
  that scoped read**: the other Owner-row policies are all bound to a *different* scope
  the approval must not fake — `invitation_recipient_active_owner_select`
  (`supabase/migrations/20261002182000_accept_owner_invitation.sql:29-38`, needs
  `gymtrack.invitation_organization_id`, `gymtrack.auth_email` and
  `gymtrack.invitation_token_hash`), `owner_staff_directory_select`
  (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:29-35`, needs
  `gymtrack.staff_admin_organization_id`) and `context_memberships_select`
  (`supabase/migrations/20261001100914_database_security_foundation.sql:49-52`, the
  caller's own rows only). A read under a scope the approval does not set is **empty
  under RLS**, which would turn the check into a no-op that only the partial unique index
  catches.

**Must not widen:** no email-match identity attach
(`../security/gym-73-temporary-password-onboarding.md:302-307`); no second Owner; no
`SET LOCAL ROLE` / `request.jwt.claims` / session-scope identity
(`apps/api/AGENTS.md:14`); no service-role SQL as business authorization
(`../architecture/sprint2-organization-onboarding-lifecycle.md:319-321`); no caller-supplied
organization id, user id, role, status, email, owner identity or site fields; **no
`app.sites` row**; no organization status other than the `provisioning` default; no
widening of the invitation policies; no new grant to `anon`/`authenticated`/`service_role`;
**no remote call inside an open DB transaction** (`apps/api/AGENTS.md:16`).

**Must not widen — the scope setting is not a proof.** PostgreSQL does **not**
independently verify the JWT: a holder of the runtime DB credential can set the custom
setting (`docs/agents/database-security.md:3`). A transaction-local scope is therefore
**self-asserted context, not approval proof** — the real narrowing of the new policy is
the **server-written content of the operation row**, not the GUC.

---

## 4. Implemented approval contract and durable linkage

The contract in this section is implemented, not proposed. It is exercised by the API
unit, HTTP and real-PostgreSQL suites listed in §10; the HTTP shape is also pinned by the
web normalizer tests.

### 4.1 The durable chain

```
application (private.demo_requests.id)
  └─> provisioning operation (private.provisioning_operations, 1:1)
        ├─> reserved organization id (app.organizations.id, immutable)
        ├─> reserved Auth principal id (immutable correlation)
        ├─> bound Auth principal id (write-once)
        ├─> protected Owner membership id (write-once)
        └─> credential-delivery handoff intent (state + generation, no secret)
```

`private.demo_request_receipts` remains a **submission** receipt (idempotency key hash and
request fingerprint); it is not the operation ledger and is untouched.

### 4.2 The implemented migration

`supabase/migrations/20261019230000_provisioning_operations.sql` adds one table, its
policies/grants and the Owner policy. The package registers its SHA-256 in
`supabase/migrations/manifest.json`.

| Element | Implementation |
|---|---|
| Operation id | `uuid PRIMARY KEY`; no default. A deterministic function of the application id. |
| Application link | `application_id uuid NOT NULL REFERENCES private.demo_requests(id)` + `UNIQUE`. |
| Claimed version | `claimed_decision_version integer NOT NULL`, used by the audit and the ledger. |
| Reserved ids | `organization_id uuid NOT NULL UNIQUE` and `reserved_principal_id uuid NOT NULL UNIQUE`, written at claim and immutable afterwards. |
| Bound principal | `auth_user_id uuid` + `UNIQUE`; `NULL` until the provider proves the reserved id, then written exactly once. The flat uniqueness preserves the accepted "one principal backs at most one provisioned organization while reuse is deferred" policy. |
| Owner membership | `membership_id uuid`, written once at finalize. |
| Workflow | `status` ∈ `claimed, auth_pending, finalized, failed, reconciliation_required, held`; `stage` ∈ `claimed, principal_created, finalized, organization_created, owner_created` (the last two are recovery-only). |
| Concurrency | `attempt integer NOT NULL DEFAULT 0`, `fence integer NOT NULL DEFAULT 0`, `lease_expires_at timestamptz`. `attempt` counts lease acquisitions; the provider runs only after one. |
| Hold | `held_at timestamptz`, tied to `status='held'` by a CHECK. Server-owned only. |
| Failure | `failure_code text`, constrained to the eight safe codes. |
| Credential intent | `credential_intent_status` ∈ `not_started, pending, issued, superseded`, `credential_intent_generation >= 1`, `credential_intent_at`. No secret. |
| Integrity checks | `claimed_decision_version >= 0`, `attempt >= 0`, `fence >= 0`; a principal is recorded whenever status is `auth_pending`/`finalized`; a failure code exists exactly for `failed`/`reconciliation_required`. |
| Immutability trigger | `private.require_immutable_provisioning_anchor()` rejects any change to `id`, `application_id`, `claimed_decision_version`, `organization_id`, `reserved_principal_id`, `created_at`, any second binding of `auth_user_id`, and any second write of `membership_id`. |
| RLS | `ENABLE` + `FORCE` row level security. SELECT/INSERT/UPDATE policies are restricted to `gymtrack_runtime` transactions whose `gymtrack.auth_user_id` is a live `private.platform_admins` row. No DELETE policy. |
| Grants | SELECT on all columns; INSERT on `id, application_id, claimed_decision_version, organization_id, reserved_principal_id, status, stage, attempt, fence, lease_expires_at`; UPDATE on `status, stage, attempt, fence, lease_expires_at, held_at, failure_code, auth_user_id, membership_id, credential_intent_*, updated_at`. No table-wide UPDATE/DELETE. Reverted from `PUBLIC`, `anon`, `authenticated`, `service_role`. |
| Owner policy | `approved_request_owner_insert` on `app.staff_memberships`: role `owner`, not revoked, no custom role, and a matching operation row for the same organization whose **recorded** `auth_user_id` equals the membership's principal and whose application is `approved`, with no hold. It never sub-queries `app.staff_memberships`. |
| One-Owner backstop | the existing `staff_memberships_single_active_owner_uidx`; no second mechanism. |

There is no `identity_origin` column: the earlier origin-scoped option was the shape for
allowing verified reuse. Reuse is deferred, so the implemented policy is the flat
write-once principal with platform-wide uniqueness. If reuse is approved later, that
change owns the new cardinality and its migration.

### 4.3 Minimal uniqueness / constraint set

| # | Requirement | Implemented mechanism |
|---|---|---|
| 1 | One operation per application | `UNIQUE (application_id)` |
| 2 | One organization per approved application | reserved `organization_id` + `UNIQUE` |
| 3 | One protected Owner per organization | existing partial unique Owner index |
| 4 | One bound principal per operation | single scalar `auth_user_id`, write-once trigger |
| 5 | Idempotent replay | the operation row's existence decides replay; the submitted version is not the discriminator |
| 6 | A stale worker cannot finalize or create a second principal | lease acquisition (`fence+1, attempt+1, lease_expires_at`) under a conditional UPDATE; every later write conditioned on `fence`; live lease → `APPROVAL_IN_PROGRESS` |
| 7 | Organization slug uniqueness | deterministic name + stable operation-id discriminator |

### 4.4 The implemented routes

| Purpose | Method + path | Success |
|---|---|---|
| Approve | `POST /admin/applications/:id/approve` | `201` with `{application, provisioning}` — the recorded outcome, including replay |
| Read progress | `GET /admin/applications/:id/provisioning` | `200` with `{application, provisioning}`; `provisioning: null` when no operation exists |
| Explicit retry | `POST /admin/applications/:id/provisioning/retry` | `201` with the recorded outcome, or a sanitized `409` |

**Request body** (approve) accepts exactly `{ decisionVersion }`; the value must be a
nonnegative safe integer. No organization, principal, role, status, site, name, slug,
timezone or operation field is accepted.

**Response** carries the application projection and a provisioning object with:
`operationId, status, stage, attempt, fence, leaseExpiresAt, organizationId,
ownerCreated, siteCount, failureCode, retryable, updatedAt`. It carries no credential, no
receipt column, no Auth principal id and no membership id.

**Status matrix (implemented).**

| Route | Condition | Answer |
|---|---|---|
| any | no/invalid identity | `401` |
| any | ineligible/revoked Admin | `403` (re-read inside the write transaction) |
| approve | invalid id/body | `400` |
| any | genuinely missing application | `404` after absence is proven |
| approve | stale decision version | `409 APPLICATION_DECISION_STALE` |
| approve | decided by another path | `409 APPLICATION_ALREADY_DECIDED` |
| approve | existing operation (replay) | `201` recorded outcome |
| retry | live lease | `409 APPROVAL_IN_PROGRESS` |
| retry | unknown outcome | `409 APPROVAL_RECONCILIATION_REQUIRED` |
| retry | held | `409 APPROVAL_HELD` |
| retry | operation complete or resumable | `201` recorded/finalized outcome |
| approve/retry | adapter not configured or unreachable before claim | `503 AUTH_UNAVAILABLE` |
| any | unexpected server failure | `500`, no provider/SQL text |

**Replay rule.** An existing operation row means the decision was committed by that
operation, so the request is a replay and the recorded outcome is returned; the submitted
version is not compared. If two approvals race, the loser's conditional UPDATE waits, then
re-reads the operation row and returns the winner's recorded outcome. A decided application
with no operation row (for example a rejection) is the `409` case.

**Steps (implemented).**

1. **Claim** — one transaction: re-read Admin eligibility; reject a replay; conditional
   `pending + decision_version` UPDATE; insert the operation row with `claimed`, reserved
   org/principal ids, `attempt=0`, `fence=0`, no lease; insert `demo_request.approved` and
   `provisioning_operation.claimed` audits. A failing audit rolls all of it back.
2. **Plan/lease** — one transaction: re-read eligibility, lock the operation, apply the
   decision table, then acquire the lease with `fence+1/attempt+1`; a changed
   fence/status/attempt writes nothing and answers `APPROVAL_IN_PROGRESS`.
3. **Provider** — outside every transaction: create with the reserved principal id and
   `app_metadata` correlation, or on unknown/retry recovery read the principal back by the
   reserved id and require the recorded operation id to match. Email is never a
   correlation.
4. **Bind** — one transaction: write `auth_user_id` once (conditioned on the lease fence,
   `auth_user_id IS NULL`, no hold) and the `principal_bound` audit.
5. **Finalize** — one transaction: re-read eligibility, fence, hold, application status;
   take the organization mutex; read the active Owner set through the scoped Admin
   readiness setting; insert the organization `provisioning` and the raw three-column Owner
   membership; update the operation to `finalized` with `membership_id` and the
   credential-intent `pending`; insert the completion audit.
6. **Failure recording** — a known failure writes `failed` + a safe code and audit; an
   unknown provider outcome writes `reconciliation_required` + `AUTH_OUTCOME_UNKNOWN`
   and is never resumed automatically.

---

## 5. Persisted transitions and the failure / concurrency matrix

### 5.1 Two planes

- **Database plane** — the claim, the bind, the finalize and their audits each commit or
  roll back as one transaction.
- **Provider plane** — the Auth create/read happens outside every transaction and is not
  rolled back by a database failure. The operation ledger records what is provable.

### 5.2 Transition table (implemented)

| Step | Transition | Actor | Atomic unit | Failure behaviour |
|---|---|---|---|---|
| C1 | pending → approved + operation `claimed` | live Platform Admin | decision + operation + two audits | any failure rolls the whole claim back; the loser of a race returns the recorded outcome |
| C2 | `claimed` → lease → provider call → principal exists | same Admin request | lease acquisition only; provider call outside | live lease → `APPROVAL_IN_PROGRESS`; unknown outcome → reconcile by reserved id, else `reconciliation_required` |
| C3 | principal proven → `auth_pending` + `principal_created` | same request, same fence | operation UPDATE + audit | a stale fence writes nothing |
| C4 | `auth_pending` → `finalized` (org + Owner + operation + audit) | same request, same fence | one transaction, under the org mutex | any failure rolls the org/Owner/operation/audit back; the principal stays recorded |
| C5 | `finalized` → credential intent `pending` | part of C4 | same operation UPDATE | no separate step; the intent is written with the finalization and holds no secret |
| C6 | any → `failed` / `reconciliation_required` | same request | operation UPDATE + audit | a known outcome may be resumed; an unknown outcome stays non-resumable |

The organization stays `provisioning` with zero sites throughout, so no `activate`,
customer-read or Owner workspace path becomes reachable.

### 5.3 Failure, concurrency and recovery matrix (implemented)

| # | Scenario | Result | Recovery |
|---|---|---|---|
| 1 | Crash after claim (`attempt=0`, no lease) | application `approved`, one operation, no org | retry takes the lease and creates the principal |
| 2 | Crash while a lease is live | no second write | retry answers `APPROVAL_IN_PROGRESS` until the lease expires |
| 3 | Crash after the provider created but before binding (`attempt>=1`, no principal) | outcome unproven | retry reads the reserved principal id; found + matching operation metadata → bind; otherwise `reconciliation_required`; **never a blind second create** |
| 4 | Crash after binding | principal recorded, no org/Owner | retry finalizes without another provider call |
| 5 | Unknown provider outcome | `reconciliation_required` + `AUTH_OUTCOME_UNKNOWN` | not resumable; no automatic retry, no email lookup |
| 6 | Address already registered | `failed` + `AUTH_EMAIL_EXISTS` | terminal; no attachment, no credential overwrite, no account-existence detail in the Admin view |
| 7 | Two Admins approve concurrently | one decision, one operation, one provider call, one org, one Owner | loser returns the recorded outcome |
| 8 | Approve vs reject concurrently | one decision wins | loser's conditional UPDATE matches nothing → `409` |
| 9 | Legacy invitation for the same organization | impossible for a fresh reserved org; if accepted concurrently for a shared org, the org mutex + Owner index stop a second Owner | known failure `OWNER_ALREADY_EXISTS` |
| 10 | Hold racing the finalize | finalize refuses, nothing written | held operation answers `APPROVAL_HELD`; GYM-79/80 owns resume |
| 11 | Audit insert fails | the whole claim or finalize rolls back | retry from the recorded state; no false success |
| 12 | Request timeout after commit | replay returns the recorded outcome | no automatic progression; explicit retry resumes a crash |
| 13 | Approving Admin revoked mid-flow | every write re-reads eligibility; finalize fails closed | an eligible Admin resumes; the bound principal is reused |
| 14 | Pre-existing multi-gym identity | not attached; GYM-73 D7 reuse deferred | product decision already recorded; no hidden attach path |
| 15 | Two workers on one operation | lease + fence admit one; stale worker writes nothing | live lease → 409; expired + `attempt>=1` → reserved-id reconcile |
| 16 | Reserved organization id / slug collision | `failed` with `ORGANIZATION_ID_CONFLICT` / `ORGANIZATION_SLUG_CONFLICT`; the foreign row is never adopted or renamed | terminal at the deterministic derivation |
| 17 | Provider rejected the request (`4xx`, not duplicate) | `failed` + `AUTH_REQUEST_REJECTED` | retry may create again with the same reserved id |
| 18 | Finalize internal error after the provider succeeded | `failed` + `PROVISIONING_INTERNAL_ERROR`, principal kept | retry finalizes without another provider call |

The pure decision table in
`apps/api/src/admin-approval/provisioning-decision.ts` is the single source of these
branches and is unit-tested directly.

---

## 6. Legacy invitation reconciliation

GYM-72 **D9 is decided (owner, 2026-10-22): grandfather** outstanding valid legacy
invitations through their existing expiry, and stop new issuance only with the replacement
cutover. Revoke-with-notice was rejected. GYM-78 does not revoke, reissue, migrate or
disable any invitation, and does not touch `private.staff_invitations` or its policies.

Three seams keep an approval and the legacy path apart:

1. **Fresh reserved organization.** The approval inserts a brand-new organization id
   derived from the application, so an outstanding invitation — bound to an existing
   organization — cannot target it.
2. **Shared serialization point.** The finalize takes `acquireOrganizationMutex` for the
   reserved organization before reading the active-Owner set and inserting the Owner, the
   same mutex invitation issue/revoke/acceptance and Admin org/site writes take.
3. **Last backstop.** `staff_memberships_single_active_owner_uidx` refuses a second
   unrevoked Owner.

The implemented `approved_request_owner_insert` policy keys on the server-written operation
anchor (reserved organization, recorded principal, approved application, no hold), not on
"the organization has an approved application" alone. The legacy acceptance path remains
grandfathered as an accepted risk recorded by D9; it is not an approval path.

---

## 7. The trusted Auth-administration adapter (implemented)

### 7.1 Shape

`apps/api/src/auth-admin/auth-admin.service.ts` is a server-only provider capability, not
business authorization. It creates a principal and reads one back; it never justifies a
database write, never appears in SQL, and is never imported by a customer-facing module.

| Aspect | Implementation |
|---|---|
| Transport | native `fetch` to `{SUPABASE_URL}/auth/v1/admin/users`; no new SDK dependency |
| Secret | `SUPABASE_SECRET_KEY` read on demand through `ConfigService`; never returned, rendered, logged or placed in audit |
| Configured | `isConfigured()` is configuration-only; false → the service answers `503 AUTH_UNAVAILABLE` before any claim |
| Create | `POST /admin/users` with `{id: reservedPrincipalId, email, app_metadata: {gymtrack_provisioning_operation_id: operationId}}`; 10 s timeout |
| Outcomes | `created` (id equals the reserved id), `email_exists`, `rejected`, `unknown` |
| Recovery read | `GET /admin/users/{reservedPrincipalId}`; `found` includes the stored operation correlation, `absent`, `unknown` |
| Correlation rule | recovery may adopt a principal only when the reserved id is found **and** its metadata equals this operation id; an address match is never a correlation |
| Error text | provider bodies are never surfaced; only closed outcome kinds and the fixed failure codes |

The upstream capability these calls rely on was read from the official source
(`supabase/auth` `internal/api/admin.go`: admin create accepts a custom UUID and
`app_metadata` atomically; admin read returns a principal by id). That is **source
evidence**, not a deployed-environment test; the hosted round trip remains unverified.

### 7.2 Configuration boundary

- The secret is delivered by the config repository, never by this branch.
- Missing secret or URL is a safe "not configured" state, not a crash and not a partial
  operation.
- No request or response body is logged. Fixed messages only.
- Audit metadata carries the operation id, never the principal id, the address or a
  provider message.

### 7.3 `createUser` is not credential delivery

The provider create sends no credential. GYM-78 stops at one organization, one protected
Owner, zero sites and a durable **credential-delivery intent** (`pending` with a
generation and timestamp, no secret). GYM-79 owns generation, Resend delivery, the 72-hour
change gate and rotation; GYM-80 owns first site and activation. The separation is why
GYM-73 D13 (password generation) is not implemented here and why no magic link or
provider invite substitutes for the credential flow.

---

## 8. Admin UI and client integration (implemented)

### 8.1 What changed

| File | Behaviour |
|---|---|
| `apps/web/src/lib/api/admin.ts` | Approval paths/body/wrappers, strict `normalizeAdminApprovalView`/`normalizeAdminProvisioningState`, `AdminApprovalConflictError`, code-based 409 classification, fixed copy. `ADMIN_APPLICATIONS_PATH` is unchanged. |
| `.../[applicationId]/_actions/approve-application.ts` | Server Action: validates `FormData`; calls the API; 401 → `/login`; revalidates detail + queue on every outcome; never resubmits. |
| `.../[applicationId]/_actions/retry-provisioning.ts` | Explicit retry action: validates the id, calls the retry route, revalidates; never triggered by refresh, replay or a timer. |
| `.../[applicationId]/_components/approve-form.tsx` | Client Component: two-step confirm, cancel with focus restore, pending disable, conflict closes the confirmation, hidden `decisionVersion`. |
| `.../[applicationId]/_components/retry-provisioning-form.tsx` | Client Component: one explicit retry button with pending/error. Rendered only when the server says `retryable`. |
| `.../applications/_components/provisioning-state.ts` | Pure presentation of the persisted state, with fixed copy; no client-derived progress. |
| `.../[applicationId]/_components/application-detail-load.ts` | Loads the application **and** its provisioning state from the provisioning read; 404/denied/unavailable stay distinct. |
| `.../[applicationId]/page.tsx` | Approve and reject exist only inside the `decidable` branch; renders the persisted provisioning message; retry only when server-retryable. |

The queue page, reject flow, server transport, Admin access decision, routing and
`/no-sites` remain unchanged.

### 8.2 Implemented states

| State | Source | What the Admin sees | What is never claimed |
|---|---|---|---|
| not started | `provisioning === null` | the normal application detail | that an operation exists |
| idle/confirm | pending application | `Approve application` opens a confirmation naming the consequence | that the gym exists |
| in flight | `useActionState.pending` | disabled confirm + `Approving…` | success before the response |
| stale / already decided / held / reconciliation | sanitized `409` code | the fixed sentence for that code; the page is revalidated, no resubmit | a retry the server would refuse |
| in progress | live lease | `APPROVAL_IN_PROGRESS_MESSAGE` | a retry affordance |
| stalled | expired lease | `APPROVAL_STALLED_MESSAGE`; retry only if `retryable` | that the attempt is still running |
| failed (known) | `failed` | retryable or terminal copy from the server flag | the provider's reason or an account-existence hint |
| reconciliation | `reconciliation_required` | escalation copy; no retry | that anything was rolled back |
| held | `held` | hold copy; no retry | that the operation is final |
| complete | `finalized` | "gym and protected Owner exist, no site yet" | active gym, sign-in ability, credential sent |

**Precedence:** a live lease wins over stalled/failed; `held`,
`reconciliation_required`, `failed` and `finalized` are read from the persisted status;
the decision-derived states apply only when no operation exists.

### 8.3 Copy contract

All strings are fixed in `admin.ts` and `provisioning-state.ts`; backend prose is never
rendered. The copy includes the exact conflict sentences
(`APPLICATION_DECISION_STALE`, `APPLICATION_ALREADY_DECIDED`, `APPROVAL_IN_PROGRESS`,
`APPROVAL_RECONCILIATION_REQUIRED`, `APPROVAL_HELD`), the retryable/terminal failure
sentences, and the completion sentence. None claims activation, sign-in or credential
delivery.

### 8.4 Explicit non-goals of the UI

No first-site form, activation shortcut, credential display, invitation/assignment,
rejected-application reopening (GYM-72 D7 still owns that), automatic resubmit, optimistic
provisioning state, `/v1` alias or Admin redesign.

---

## 9. Conflict classification (implemented)

A 409 from an Admin organization route means "readiness/lifecycle conflict"; a 409 from an
approval route means one of five specific approval conditions. The browser must not show
the lifecycle sentence for an approval.

- The API throws `ConflictException({statusCode: 409, code, message})` from
  `admin-approval.errors.ts`; `code` is a closed set and `message` is fixed.
- `apps/web/src/lib/api/server-api.ts` already preserves a code matching
  `SAFE_CODE_PATTERN` and discards backend prose.
- `adminErrorFromTransport` checks the five approval codes **before** the generic 409
  branch and returns `AdminApprovalConflictError` carrying a typed `reason`.
- An unknown or absent code keeps the existing lifecycle behaviour, so no other Admin
  flow changes.
- `adminApprovalConflictReason(error)` exposes the typed reason; the Server Actions and
  `adminApiErrorMessage` use it without parsing prose.

| Code | Meaning | Route | Admin action |
|---|---|---|---|
| `APPLICATION_DECISION_STALE` | stored decision version moved | approve | reload + confirm again |
| `APPLICATION_ALREADY_DECIDED` | decided by another path | approve | show stored decision |
| `APPROVAL_IN_PROGRESS` | live lease | retry | wait; no retry |
| `APPROVAL_RECONCILIATION_REQUIRED` | unknown outcome | retry | escalate; no retry |
| `APPROVAL_HELD` | server-owned hold | retry | hold; no retry |

400/401/403/404/5xx keep their existing status-based sentences and the existing
session/denial/unavailable handling. A contract mismatch is still `502
ADMIN_CONTRACT_MISMATCH` from the strict normalizer, including a provisioning object that
carries a forbidden field or an unknown status/stage.

---

## 10. Test matrix and local evidence

### 10.1 New or extended tests

| Layer | File | Cases |
|---|---|---|
| API unit | `apps/api/src/admin-approval/provisioning-decision.spec.ts` | 12 cases over the lease/attempt/fence table: live lease, expired lease, `attempt=0` vs `>=1`, terminal failures, retryable rejection, held, reconciliation, finalized, `auth_pending`, bound principal. |
| API unit | `apps/api/src/admin-approval/provisioning-identifiers.spec.ts` | 7 cases: deterministic UUID shape and uniqueness per namespace, slug normalization/limit/discriminator stability. |
| API unit | `apps/api/src/admin-approval/admin-approval.validation.spec.ts` | 3 cases: exactly one key, nonnegative safe integer, invalid bodies. |
| API unit | `apps/api/src/auth-admin/auth-admin.service.spec.ts` | 8 cases with a `fetch` double: not configured, created with reserved id, id mismatch → unknown, duplicate address → `email_exists`, 4xx → rejected, timeout/5xx → unknown, read-back found/absent/unknown, no secret in output. |
| API HTTP (in-process) | `apps/api/test/admin-approval.e2e-spec.ts` | 9 cases: 401/403 for all three routes; strict body; malformed id; response shape; no receipt/credential/principal id; 404 vs stale 409; all five conflict codes; 500 stays 500. |
| Real PostgreSQL (not run here) | `apps/api/test/admin-approval.integration.test.ts` | 19 cases: exactly one org/Owner/zero sites; replay; stale version; non-Admin denial; two-Admin race; email collision terminal; unknown outcome not adopted without correlation; reserved-id recovery; one provider call; live lease; hold; revoked Admin then recovery; audit rollback at claim and finalize; reserved-id and slug conflicts; runtime cannot forge Owner/second org; write-once principal/immutable anchor/no DELETE; non-Admin ledger invisibility. |
| Web unit | `apps/web/src/lib/api/admin.test.mjs` (extended) | Approve body is exactly the version; paths derive from the application family and encode the id; provisioning read; null provisioning; one explicit retry call; replay never retries; five codes classified without prose; missing code keeps lifecycle behaviour; 400/401/403/404/503 stay apart; forbidden provisioning fields refused; full status/stage vocabulary accepted; malformed body is a contract failure. |
| Web unit | `apps/web/src/app/admin/applications/_components/provisioning-state.test.mjs` | 7 cases: no operation, live lease, expired lease, retryable/terminal failure, unknown outcome, held, complete copy. |
| Web structural | `apps/web/src/app/admin/applications/[applicationId]/_components/approval-ui-architecture.test.mjs` | 5 cases: approve only in the pending branch (disabled placeholder gone); two-step confirm/cancel/pending/hidden version/conflict close; progress/retry from the server state, no automatic trigger; actions never cross-call; no claim of activation, sign-in or sent credential. |
| Delivery scripts | `scripts/db/runtime-contract.test.mjs` (extended) | The approval version is pinned explicitly, the ledger pin matches the reviewed columns, and no unknown version inherits a pin. The local catalog structural verifier passes (see §10.2). |

### 10.2 Commands run in this worktree

| Command | Result | What it establishes |
|---|---|---|
| `pnpm test:api` | 37 files, **548 tests passed** | All API unit tests, including the 30 new/affected approval and adapter cases. |
| `pnpm --filter api test:e2e` | 13 files, **99 tests passed** | In-process HTTP contract, including the 9 approval cases. No database or provider. |
| `pnpm --filter web test` | **716 tests passed** | All web unit and structural tests, including the approval adapter, provisioning state and approval UI guards. |
| `node scripts/db/verify-approval-candidate-catalog.mjs scripts/db/catalogs/20261019230000.json scripts/db/catalogs/20261019220000.json supabase/migrations/20261019230000_provisioning_operations.sql` | `Approval candidate catalog verified: 4 policies…` | The **local catalog file** describes the migration's table/RLS/grants/policies. It is a structural check of an untracked file, **not** generation or determinism evidence. |
| `sha256sum supabase/migrations/20261019230000_provisioning_operations.sql` | `4c664a02…1efcebe2`, matching `manifest.json` | The registered hash matches the authored SQL. |
| `pnpm check:api` / `pnpm check:web` / `pnpm check` | Recorded in §13 | Lint, typecheck, tests and build for both apps, plus contract and delivery tests. |

### 10.3 Gates not run here

| Gate | Why / owner |
|---|---|
| `apps/api/test/admin-approval.integration.test.ts` on real PostgreSQL 17 | No local PostgreSQL by boundary. Parent/CircleCI runs `pnpm test:database` / the isolated acceptance script. |
| Candidate catalog **generation** and byte-for-byte determinism | No local PostgreSQL. The catalog file in the worktree is not evidence; parent replaces/confirms it from CircleCI artifacts. |
| Migration application to shared DEV | Parent owns the applied-but-unmerged candidate procedure and the migration owner's runbook. |
| Hosted Auth create/read, duplicate-address shape, secret delivery | No credentials, no endpoint calls. Environment owner/parent. |
| Mail (Resend), browser, Vercel, hosted smoke | GYM-79/80 and the deployment owners. |
| Final-SHA CI and independent review | Parent. |

### 10.4 Shared files the change touches

| File | Change |
|---|---|
| `apps/api/src/admin-provisioning/admin-audit.service.ts` | adds `provisioning_operation` to the closed `resourceType` union (additive). |
| `apps/api/src/database/schema/index.ts` | exports the new schema module. |
| `apps/api/src/app.module.ts` | registers `AdminApprovalModule`. |
| `supabase/migrations/manifest.json` | registers the new migration hash. |
| `scripts/db/runtime-contract.mjs`, `runtime-contract.test.mjs`, `verify-state.mjs`, `regenerate-candidate-catalogs.mjs`, `.circleci/config.yml` | pin the new version, allow the new trigger function, include the candidate and run the approval verifier. |

No `apps/api/src/customer-domain/**`, authorization binding, invitation, lifecycle, site or
staff-role behavior is changed.

---

## 11. Decision matrix — resolved state

The earlier blocking questions are resolved. Each row states **what class** closed it. A
technical resolution is not an owner decision, and an open row is not silently closed.

| ID | Question | Status | Resolution / owner |
|---|---|---|---|
| GYM-72 D1 | Operation-ledger persistence shape | **Resolved — technical** | `private.provisioning_operations` with lease/fence, reserved ids, write-once principal, credential intent (§4.2). |
| GYM-72 D2 | Activation readiness, actor, event | **Decided — owner** | Internal activation after changed password + exactly one active Owner + first site + no hold. GYM-80 implements. |
| GYM-72 D3 | First-site minimum fields | **Decided — owner** | Name only; `Africa/Casablanca` inherited, optional valid override. GYM-80 implements. |
| GYM-72 D4 | Business duplicates | **Confirmed 2026-10-19** | GYM-76 thread answer; no email-only automatic linking. |
| GYM-72 D5 | Scheduling wording | **Confirmed 2026-10-19** | Request receipt only; no appointment promise. |
| GYM-72 D6 | Provisioning/suspended reads | **Open — later tickets** | GYM-79/80/87/88 own it. GYM-78 grants no customer read. |
| GYM-72 D7 | Rejection reversal / notice | **Open — product** | GYM-76/77. GYM-78 adds no reopen path. |
| GYM-72 D8 | Security stop before activation | **Resolved — technical mechanism; owner intent** | Durable server-owned hold checked before finalization; Admin-facing hold/resume remains GYM-79/80. |
| GYM-72 D9 | Legacy invitations / cutover | **Decided — owner (2026-10-22)** | **Grandfather** valid invitations through existing expiry; stop new issuance only with the replacement cutover; revoke-with-notice rejected. GYM-87 implements. |
| GYM-72 D10 | Umbrella hand-off to GYM-73 | **Not a GYM-78 blocker** | Resolved through D6/D7. |
| GYM-72 D11 | New-route prefix | **Resolved — technical** | Extend unversioned `/admin/applications`; no `/v1` alias. |
| GYM-72 D12 | Organization slug derivation | **Resolved — technical** | Deterministic name + stable 12-hex operation discriminator. |
| GYM-72 D13 | Auth-administration capability | **Resolved — technical + official-source capability** | Admin create with reserved UUID + metadata; read-back by reserved id; no email lookup; no blind recreate. Hosted round-trip remains unverified. |
| GYM-73 D1 | Gate expiry | **Decided — owner** | 72 hours. GYM-79 implements. |
| GYM-73 D2 | Repeat sign-in before change | **Decided — owner** | Allowed until change or expiry; no single-use claim. |
| GYM-73 D3 | Reissue | **Decided — owner** | Admin-only, rotating; no self-service resend. |
| GYM-73 D4 | Recovery before first change | **Decided — owner** | Admin-only rotating reissue, including a lost credential before first change. |
| GYM-73 D5a | Auth mailer | **Decided — owner** | Separate Supabase Auth SMTP channel. |
| GYM-73 D5b | Application sender | **Decided — owner** | App-owned Resend HTTP transport, configurable verified sender + login URL, doubles only. |
| GYM-73 D6 | Existing address collision | **Decided — owner + security** | Fail closed; never attach/overwrite; `failed` + `AUTH_EMAIL_EXISTS`. |
| GYM-73 D7 | Existing identity reuse | **Decided — owner + security** | No attach, no credential overwrite; verified reuse deferred; one principal → one provisioned org for now. |
| GYM-73 D8 | Auth-admin transport | **Resolved — technical** | Native `fetch`, server-only secret, no SDK. |
| GYM-73 D9–D12, D14 | Remaining credential/change/recovery/gate scope | **Open or later-ticket** | GYM-79/80 own them; they do not block GYM-78 code and no GYM-78 code implements them. |
| GYM-73 D13 | Password generation | **Not a GYM-78 blocker** | GYM-79 issues the credential; GYM-78 records an intent only. |
| GYM-78 B6b | Deployed duplicate-address response shape and secret delivery | **Unverified environment fact** | No hosted call or credential in this worktree. The adapter maps `422 + email_exists` and the fixed codes; the hosted shape remains a parent/environment gate. |
| GYM-78 B8 | Slug collision policy | **Resolved — technical** | Deterministic discriminator; a residual collision fails closed as `ORGANIZATION_SLUG_CONFLICT`. |

**No OPEN row blocks GYM-78's implementation.** The open rows belong to GYM-79/80/87/88 or
are environment facts the parent must observe.

---

## 12. File-by-file change record

### 12.1 SQL and database evidence

| Change | File | Notes |
|---|---|---|
| NEW | `supabase/migrations/20261019230000_provisioning_operations.sql` | ledger, FORCE RLS, three Admin policies, immutable-anchor trigger, narrow grants, `approved_request_owner_insert`. Registered hash `4c664a02…1efcebe2`. |
| EDIT | `supabase/migrations/manifest.json` | adds the new version/hash; no other entry changes. |
| NEW (unverified) | `scripts/db/catalogs/20261019230000.json` | candidate catalog present in the worktree. **Not generation evidence**; parent replaces or confirms via CircleCI. |
| NEW | `scripts/db/verify-approval-candidate-catalog.mjs` | approval-specific verifier: ledger RLS/grants, four policy shapes, previous-version absence. |
| EDIT | `scripts/db/regenerate-candidate-catalogs.mjs` | adds `20261019230000` to the explicit candidate set; frozen versions untouched. |
| EDIT | `scripts/db/runtime-contract.mjs`, `runtime-contract.test.mjs` | explicit pin for the approval version; independent expected columns. |
| EDIT | `scripts/db/verify-state.mjs` | allows `require_immutable_provisioning_anchor` as a private trigger function. |
| EDIT | `.circleci/config.yml` | per-candidate verifier selection; the approval verifier runs whenever the candidate exists, and determinism covers `20261019230000` with a fallback when the branch does not generate it. |
| UNCHANGED | every pre-existing migration/catalog | byte-identical; no applied SQL rewritten. |

### 12.2 API

| Change | File |
|---|---|
| NEW | `apps/api/src/admin-approval/{admin-approval.controller,admin-approval.service,admin-approval.module,admin-approval.validation,admin-approval.errors,provisioning-decision,provisioning-identifiers}.ts` |
| NEW | `apps/api/src/admin-approval/{admin-approval.validation.spec,provisioning-decision.spec,provisioning-identifiers.spec}.ts` |
| NEW | `apps/api/src/auth-admin/{auth-admin.service,auth-admin.module,auth-admin.service.spec}.ts` |
| NEW | `apps/api/src/database/schema/provisioning-operations.schema.ts` |
| NEW | `apps/api/test/admin-approval.e2e-spec.ts`, `apps/api/test/admin-approval.integration.test.ts` |
| EDIT | `apps/api/src/app.module.ts`, `apps/api/src/database/schema/index.ts`, `apps/api/src/admin-provisioning/admin-audit.service.ts` |
| UNCHANGED | `apps/api/src/admin-applications/**`, `admin-provisioning/**`, `admin-lifecycle/**`, `owner-invitations/**`, `customer-domain/**`, `authorization/**` |

### 12.3 Web

| Change | File |
|---|---|
| EDIT | `apps/web/src/lib/api/admin.ts` (+ new cases in `admin.test.mjs`) |
| NEW | `.../[applicationId]/_actions/{approve-application,retry-provisioning}.ts` |
| NEW | `.../[applicationId]/_components/{approve-form,retry-provisioning-form}.tsx`, `approval-ui-architecture.test.mjs` |
| NEW | `.../applications/_components/provisioning-state.ts` + `.test.mjs` |
| EDIT | `.../[applicationId]/page.tsx`, `.../[applicationId]/_components/application-detail-load.ts` |
| UNCHANGED | queue page/model/load, reject flow, `server-api.ts`, `admin-access.ts`, Admin layout, start routing, `/no-sites` |

### 12.4 Documentation

| Change | File |
|---|---|
| REWRITTEN | this document: status/§0/§1/§3.3/§4–§12/§13/§15/§16 updated to the implemented state; §14/§17/§18 are the historical preparation record |
| EDIT | `docs/architecture/sprint2-organization-onboarding-lifecycle.md`: owner decisions recorded; technical resolutions separated |
| EDIT | `docs/security/gym-73-temporary-password-onboarding.md`: owner decisions and technical resolutions separated |
| EDIT | `docs/implementation/gym-87-signup_invitation_cutover_plan.md`: D9 grandfather recorded, revoke not selected |

---

## 13. Acceptance and Definition-of-Done evidence map

**Status: implementation complete locally; delivery and QA gates remain open.** Nothing
below is hosted, database, deployment or QA evidence.

| Acceptance criterion | Implementation | Local evidence | Remaining gate |
|---|---|---|---|
| Admin approval provisions **exactly one** linked organization, exactly one protected Owner, **zero sites** | claim/finalize in `admin-approval.service.ts`; reserved org id; Owner policy; no site insert | P-01-style integration case written; e2e view asserts `siteCount`/`ownerCreated`; unit identifiers | Real PostgreSQL (parent/CircleCI) |
| Deterministic decision-version concurrency (approve/reject) | conditional `pending + decision_version` UPDATE; replay on existing operation; org mutex | two-Admin race, stale version, replay integration cases written; decision unit tests | Real PostgreSQL two-connection case |
| Live Admin eligibility re-checked in every write transaction | `platformAdmins.isEligible(tx, …)` in claim, plan, bind, finalize, failure, views | revoked-Admin integration case written; e2e 401/403 | Real PostgreSQL |
| Durable operation before the Auth call | operation row + reserved ids inserted in the claim transaction | claim/rollback integration cases written | Real PostgreSQL |
| Immutable reserved ids, write-once bound principal | CHECK/UNIQUE + `require_immutable_provisioning_anchor` | no-second-bind/immutable-anchor/no-DELETE integration case written | Real PostgreSQL + catalog |
| Lease, fence, expiry and recovery | `provisioning-decision.ts`; conditional lease/fenced writes | 12 decision unit cases; live-lease, unknown-outcome, revoked-Admin recovery integration cases written | Real PostgreSQL |
| Auth/mail calls outside DB transactions | provider call between lease and bind transactions; no mail here | code shape + adapter unit tests with `fetch` double | Reviewed code / hosted round trip |
| Existing email collision fails closed | `email_exists` → `failed AUTH_EMAIL_EXISTS`, no attach | unit + integration case written | Hosted duplicate-response fact (B6b) |
| Unknown external outcome reconciled only by the exact operation | reserved principal id + `app_metadata` operation correlation; no email lookup | unknown-outcome and reserved-id recovery cases written; adapter read-back unit tests | Hosted round trip |
| No existing identity attach / credential overwrite; reuse deferred | no attach code path; flat unique principal; Owner policy keys on recorded principal | unit/integration assertions; GYM-73 D7 recorded | Real PostgreSQL |
| Server-owned hold checked before finalization | `held_at`/`held` + finalize pre-check under mutex | hold integration case written | Real PostgreSQL |
| Deterministic gym-name slug, stable unique suffix | `provisioningOrganizationSlug` | identifier unit cases (normalization, limit, stability) | Real PostgreSQL + catalog |
| Atomic DB audit | audits share claim/finalize transactions; sensitive principal id excluded | claim/finalize audit-failure rollback cases written | Real PostgreSQL |
| Narrow RLS/grants + restricted-runtime security tests | FORCE RLS, column grants, Admin policies, Owner policy | runtime-forge, write-once, no-DELETE, non-Admin invisibility cases written | Real PostgreSQL + catalog |
| No operational access on the provisioning org | `status='provisioning'`, zero sites; no activation/customer path | readiness/activation behavior unchanged; integration asserts org status and site count | Real PostgreSQL |
| Credential handoff intent only (GYM-79 next) | `credential_intent_status/generation/at`, `pending` at finalize, no secret | integration asserts `pending` and timestamp | Parent review |
| Web approve confirm/cancel/pending/progress/retry/error/conflicts | approve/retry actions + forms + `provisioning-state.ts` + page | web adapter/state tests; UI structural test; full web suite | Local browser journey (not run here) |
| Uncertain outcome refreshes durable status | action revalidates the detail; page reads the persisted operation; no auto retry | web tests + structural guards | Local browser/hosted |
| PII/secrets/principal ids out of summary and audit | explicit projections; normalizer forbids fields; audit excludes principal id/address | e2e body check; web forbidden-field tests; audit metadata reviewed | Independent review |
| Test meaningful races, stale fences, revoked Admin, audit failure, validation | API integration + e2e + unit suites | files pass locally where no service is required | Real PostgreSQL run |
| No later-feature code (GYM-79/80/87) | no credential send/gate, no site/activation, no invitation cutover | file list; no such modules | Scope review |

### 13.1 Definition of Done

| Item | State |
|---|---|
| Application code, SQL candidate, tests, docs authored | **Done locally** |
| API unit, HTTP and web tests green locally | **Done** (548 API unit, 99 API e2e, 716 web) |
| Full `pnpm check` | **Done — see the handoff result** (lint, typecheck, build, contract, delivery; no PostgreSQL) |
| Real PostgreSQL/restricted-runtime acceptance | **Open — parent/CircleCI** |
| Catalog generation, determinism and frozen-file integrity | **Open — parent/CircleCI** |
| Migration application / DEV slot procedure | **Open — parent** |
| Hosted Auth/mail/browser/deployment smoke | **Open — parent/environment** |
| Independent code/SQL review, final exact head | **Open — parent** |
| QA/product acceptance and GYM-78 Done | **Not claimed** |

---

## 14. Historical preparation review record

This section is the record of the **preparation phase** and is kept as history. It is not
the review of the implemented code, and no verdict here approves the implementation. The
current status is §1 and §13; the implementation requires the parent's independent review
of the final exact head.

### 14.1 Independent reviews of this document

Two independent reviewers reviewed the **committed** SHA
`64282ce978b0a6449ad56873742cef4743da4863` — not a working-tree draft. Recording a
verdict necessarily changes the document, so the SHA named above is the one that was
actually reviewed; the commit that carries this record, and the re-review of that commit,
are named in §15 and in the task handoff.

| # | Reviewer focus | Verdict on `64282ce` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1 | Source accuracy, security, concurrency and recovery feasibility | **APPROVE WITH FIXES** — citation accuracy high (all but one of ~70 sampled citations exact), but three substantive design defects | 8 | All 8 fixed in the commit that carries this record; see the row-by-row table below |
| R2 | Issue coverage, Definition of Done, unresolved decisions and scope | **APPROVE WITH FIXES** — in scope, source-accurate, honest about evidence, but four gaps in the handoff/DoD record and in the external step | 4 | All 4 fixed in the commit that carries this record |

**Round 1 — the first review round's findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1-1 | §3.3: the proposed `approved_request_owner_insert` policy never bound `auth_user_id`, so the runtime could attach **any** `auth.users` id as the protected Owner | §3.3 now requires `auth_user_id` = the operation row's recorded provider id, non-null at insert time, and states why that clause is the only server-side anchor against an email-match attach |
| R1-2 | §4.4 / §5.2: the finalize transaction's identity binding was unspecified but load-bearing (the org INSERT policy needs a live platform admin; the `SECURITY INVOKER` trigger reads the org through the same transaction; the unscoped Owner read is empty under RLS) | §3.4 and §5.2 now bind the **approving Admin's** identity to every step, name `gymtrack.admin_readiness_organization_id` / `admin_active_owner_readiness_select` (`20261002180000:5-17`) as the scoped "no active Owner" read, and §5.3 row 16 covers an Admin revoked between claim and finalize |
| R1-3 | §4.4 vs §5.3 row 3: the principal id was only persisted at finalize, so the "SQL finalize failed" recovery was inexecutable | §4.4 now has a **fourth step** — a short transaction that persists `auth_user_id`, `stage='principal_created'`, `status='auth_pending'` and the delivery-intent state, conditioned on the worker's fence. §5.3 rows 3 and 4 were rewritten around it |
| R1-4 | §4.3 row 6 / §4.4: the fence had no owner, no lease and no conditional write, so two workers could both finalize and the loser could overwrite the winner's state | §4.3 row 6 now specifies a **lease**: a conditional `fence = fence + 1 … WHERE fence = $seen_fence`, the returned fence as the worker's token, and `WHERE id = $id AND fence = $my_fence` on every later write, with "0 rows ⇒ abort without writing" |
| R1-5 | §5.3 row 1: a retry could not distinguish "crashed before the provider call" from "the first worker is still inside it", so a retry could create a **second** Auth principal | §4.4 step 2 now requires the worker to re-read and verify its fence **immediately before** the provider call; §5.3 row 1 moves an unverifiable `claimed` operation to `reconciliation_required` instead of re-attempting `createUser`; §5.3 row 15 is the explicit two-worker case |
| R1-6 | §4.4: the replay branch was not decidable, because the operation row had no claimed version | §4.2 adds `claimed_decision_version`; §4.4 now states the replay rule concretely (same version → replay the recorded outcome; a different version → 409, matching GYM-73 §4.3). **Superseded by R1″-2:** §4.4's operative rule is that the submitted version is **never** the discriminator — the operation row's **existence** is the discriminator |
| R1-7 | §2.3: `staff_memberships_role_exclusive_check` was cited as `:67-72` (that range holds the foreign key) and `staff_memberships_effective_role_check` as `:58-66` (that range spans two constraints) | Corrected to `:63-66` and `:57-60` (verified against the file) |
| R1-8 | §14.1/§15: the review record asserted a review that had not happened at the reviewed commit, and was self-referential | §14.1 now names the reviewed SHA explicitly and states that the verdicts live in the following commit; §15 records the chain |

R1 also raised seven non-blocking findings, all applied: the nullable-field enumeration in
§8.3; the new §5.3 rows 16–18; "only Auth **user-management** call" in §1.2 (the JWT
verifier also fetches JWKS, `supabase-jwt.service.ts:7`, `:17-20`); the named scoped Owner
read in §5.3 row 9; the `docs/agents/database-security.md:3` caveat that a transaction-local
scope is self-asserted (§3.4); the note that `createOrganization` derives the organization id
from the column default and never sets `status` (§2.2); and the table-ownership rule for the
new private table (§4.2, §12.1).

**R2 — issue coverage, Definition of Done, unresolved decisions and scope.**

| # | Finding | Resolution |
|---|---|---|
| R2-1 | §15/§14.1/§14.2/§13: the handoff and DoD record were empty — the SHA, the review verdicts and the link/diff check outputs were placeholders, so two acceptance criteria were unsupported | §14.1 and §14.2 now carry the verdicts, the finding-by-finding resolution and the actual check outputs; §15 carries the commit chain |
| R2-2 | §4.4 / §5.2: the external `createUser` step was unfenced and there was no "two workers" case, contradicting GYM-72 §E and GYM-73 §4.4, which both require a **lease** | Same fix as R1-4 and R1-5, plus the new §5.3 row 15 |
| R2-3 | §4.4 / §5.2 / §3.3: the identity and GUC bound to the finalize were never specified, so the SQL-ownership contract was not concrete at the decisive step | Same fix as R1-2 |
| R2-4 | §4.2 / §5.2 / §12.1: the credential-delivery handoff intent that GYM-72 §G assigns to GYM-78 had no proposed persistence | §4.2 now carries the intent as columns on the operation row (`credential_intent_status`, `credential_intent_generation`, `credential_intent_at`), states that it holds no plaintext, and keeps `private.credential_gate` in GYM-79; §5.2 C5 and §12.1 follow |

R2 also raised ten non-blocking findings, all applied: the D4/D5 narrowing caveat carried
into §1.3 with the GYM-72 register's own blocked-ticket list and approver set quoted
(§11.2); the D5 blocked-set enumeration corrected; §11.2's D8 row reconciled with §7.2's
open transport choice; the GYM-73 §4.3 operation-id divergence stated with its reason
(§4.3 row 4); `organization_created`/`owner_created` marked **recovery-only** in the stage
vocabulary (§4.2, §4.4, and the §4.2 CHECK that permits them); the slug-collision row
added to §5.3 (row 18); the "only Auth user-management call" correction (§1.2); the
**no magic-link substitution** prohibition added to §7.3; the migration-slot sequencing
constraint against the staged GYM-77 review cutover added to §12.1 and §10.4; and the
§1 / §11 duplication addressed by naming §11 as the authoritative matrix.

**Round 2** — two **new** reviewers re-reviewed the corrected commit `605e4c8`:

| # | Reviewer focus | Verdict on `605e4c8` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1′ | Source accuracy, security, concurrency and recovery feasibility (re-review) | **APPROVE WITH FIXES** — the round-1 fixes landed, but three of them were incomplete and two new inconsistencies appeared | 10 | All 10 fixed in the commit that carries this record |
| R2′ | Issue coverage, Definition of Done, unresolved decisions and scope (re-review) | **APPROVE WITH FIXES** — the round-1 fixes landed, but the lease mechanism still had a hole and one "only" claim was false | 7 | All 7 fixed in the commit that carries this record |

**Round-2 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R2′-1 / R1′-3 | The **lease had no expiry rule**: `lease_expires_at` was written and never read, so a worker that *read* the current fence later could steal a live lease and issue a second `createUser` | §4.3 row 6 now adds `AND (lease_expires_at IS NULL OR lease_expires_at <= now())` to the acquisition predicate; a new **lease/attempt decision table** in §4.4 decides every case (live lease → 409 `APPROVAL_IN_PROGRESS`; expired + `attempt=1` → continue; expired + `attempt>1` → `reconciliation_required`); §5.3 rows 1 and 15 now reference it |
| R2′-2 / R1′-5 | §5.3 row 1 gave two contradictory recoveries, and "establish whether the previous worker is still inside the provider call" was **not decidable** from the schema | §5.3 row 1 was replaced by the lease/attempt decision table; the `attempt` counter is now named as what makes the difference between "crashed before the provider call" and "crashed after it" decidable (§4.4) |
| R2′-3 / R1′-1 | §3.4's claim that `admin_active_owner_readiness_select` is "the only policy that exposes active Owner rows" was **false**: `invitation_recipient_active_owner_select` (`20261002182000:29-38`), `owner_staff_directory_select` (`20261018085222:29-35`) and `context_memberships_select` (`20261001100914:49-52`) also expose Owner rows | §3.4 now states the accurate claim — the readiness policy is the only one **whose predicate the approval can satisfy** — and names the three scope-bound alternatives the approval must not fake |
| R2′-4 | §14.2 mis-transcribed git's summary ("1 insertion" instead of the insertion count) | §14.2 now quotes the insertion count exactly as git reports it |
| R2′-5 | §14.1 said the round-2 record lived "in the commit message", but no round-2 verdict existed yet | §14.1 now names `605e4c8` as the re-reviewed commit and points at the task handoff |
| R2′-6 | **B7**: the Auth-admin adapter transport (GYM-73 D8) was open, and the adapter module is in GYM-78's own change list, but §1.2/§11.2 said D8 did not block GYM-78's code | §1.1 now carries **B7** and §11.2's D8 row says what it blocks: the adapter module, not the operation ledger, the SQL design or the API contract |
| R2′-7 | The proposed `stage` CHECK vocabulary excluded the recovery-only states the same bullet says a reconciler must be able to name | §4.2's vocabulary now **permits** `organization_created` / `owner_created` and marks them recovery-only |
| R1′-2 | §4.2's proposed CHECK ("an `auth_user_id` exists once the operation leaves `claimed`") was **unsatisfiable** — an unknown outcome, a collision and a revoked Admin all end in `reconciliation_required` with no recorded id | §4.2 now requires the id only when `status IN ('auth_pending','finalized')` and states why the stronger form is unsatisfiable (§5.3 rows 4, 5, 16) |
| R1′-4 | §5.3 row 3's label ("the persist step failed") contradicted its own recovery and §5.2 C3 | §5.3 row 3 is now "Auth principal created **and persisted**, the finalize step failed" |
| R1′-6 | §11.1's D1 column list omitted `claimed_decision_version`, `lease_expires_at` and the `credential_intent_*` columns, contradicting §4.2/§4.4/§5.2 C5 | §11.1's D1 row now points at §4.2 as the authoritative column list |
| R1′-7 | The retry route was **unreachable from the client**: no wrapper, no UI state, no test case, and a replay returns the recorded state without progressing a crashed operation | §4.4 now separates **replay** from **retry**; §8.3 adds the `retryAdminApplicationProvisioning` wrapper and states it is never an automatic resubmit; §8.4 adds the reconciliation-required state's "Retry provisioning" control and its copy; §10.2 adds W-20 and W-21 |
| R1′-8 | A stale worker was told to write `reconciliation_required`, contradicting §4.3 row 6's "abort without writing" | §5.3 row 15 now says the reconciliation write is performed by the worker that **holds the current lease** (or by the retry route after taking it) |
| R1′-9 | The "the scope is self-asserted" caveat's conclusion depended on the operation row's key columns being outside the runtime's UPDATE grant, which §4.2 never stated | §4.2 now states the column grants explicitly: the runtime may UPDATE only the progress columns, never `auth_user_id`, `organization_id`, `application_id` or `claimed_decision_version`. **Superseded by R1″-1:** `auth_user_id` is now granted **write-once** (a trigger rejects a second write), so the rule is "immutable after the first write", not "never written" |
| R1′-10 | §7.2 mis-quoted `AGENTS.md:52` | Corrected to the actual wording ("do not introduce a framework, generic abstraction or broad cleanup for an unrelated feature") |

**Round 3** — two **new** verifiers checked the commit `4b5d124`:

| # | Verifier focus | Verdict on `4b5d124` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1″ | Source accuracy, security, concurrency and recovery feasibility (verification) | **APPROVE WITH FIXES** — the round-2 fixes landed, but three new internal contradictions appeared | 13 | All 13 fixed in the commit that carries this record |
| R2″ | Issue coverage, Definition of Done, unresolved decisions and scope (verification) | **APPROVE WITH FIXES** — the round-2 fixes landed, but the new column-grant rule contradicted the persist/finalize flow | 5 | All 5 fixed in the commit that carries this record. (The five rows are numbered 1, 2, 3, 5 and 6 because `R2″-4` was merged into `R1″-4`; the count of five is correct.) |

**Round-3 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1″-1 / R2″-1 | §4.2's column grants said the runtime must **never** UPDATE `auth_user_id`, while §4.4 step 3 **writes** it — the plan was unimplementable as written | §4.2 now grants `UPDATE (auth_user_id)` **once** and makes it **write-once** through a `BEFORE UPDATE` trigger (raise when `NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id AND OLD.auth_user_id IS NOT NULL`) plus a check that a changed value is non-null. `organization_id`, `application_id` and `claimed_decision_version` stay **INSERT-only**. §4.4 step 3 now cites the write-once rule |
| R1″-2 | The replay rule (§4.4), §4.3 row 5, §5.3 rows 12/15 and the §4.4 status matrix disagreed: one said a re-read body is a replay, another said a different version conflicts, and the `APPROVAL_*` 409 codes were placed on the approve route while §5.3 row 15 gave them to a client retry | One rule now: **an operation row for the application ⇒ replay ⇒ `200` with the recorded outcome**; the submitted version is never the discriminator. The §4.4 matrix is split by **route** — the approve route returns 409 only when the conditional UPDATE matched nothing (the application was decided by another path); the `APPROVAL_IN_PROGRESS` / `APPROVAL_RECONCILIATION_REQUIRED` / `APPROVAL_HELD` 409s belong to the **retry route**. §4.3 row 5, §5.2 C1, §5.3 rows 7/12/15, §8.4 states 3/6 and the copy table were aligned to it |
| R1″-3 | The claim wrote `lease_expires_at` with no value while the acquisition required it to be absent or expired; the decision table had no "never leased" row, no `held` row, and an unreachable `claimed + auth_user_id IS NOT NULL` row | §4.4 step 1 now inserts **`lease_expires_at = NULL`** and `fence = 0`, `attempt = 0` (the claim takes **no** lease); step 2 acquires it. The decision table's first row is "absent or expired lease + `attempt = 0`", the unreachable row was removed, and a `held` row was added (409 `APPROVAL_HELD`) |
| R1″-4 / R2″-5 | The response `stage` enum omitted the recovery-only stages that §4.2 permits, so the strict web normalizer would turn a reconciler-visible state into a 502 | §4.4's response shape and §8.3 now expose and accept the **full persisted** stage and status vocabularies |
| R1″-5 | §5.3 row 13 said the retry "takes the lease and continues", contradicting the decision table's fail-closed rule | §5.3 row 13 now defers to the lease/attempt decision table |
| R1″-6 | §9.3's vocabulary had four codes while the status matrix added a fifth (`APPROVAL_HELD`), so a held 409 would have rendered the lifecycle message | The vocabulary is now a **closed set of five**; §9.2's table lists all five with their routes; W-07 and A-03 were updated to five reasons |
| R1″-7 | A stale worker was still told to write `reconciliation_required` in one place | §5.3 row 15: the reconciliation write belongs to the worker that **holds the current lease** (or to the retry route after taking it) |
| R1″-8 | The "Retry provisioning" control existed only in the reconciliation-required state, so a crashed `claimed` operation rendered as "pending" forever | §8.4 state 3 now carries the control when the persisted state is `claimed` and its lease has gone, and the copy table says so |
| R1″-9 / R2″-3 | **B7** sat in §11.2's "rows that do **not** block GYM-78 code" table while §1.3 makes §11 authoritative, and **B6** appeared nowhere in §11 | §11.1 now has a row for **B6** (the Auth-administration capability), **B7** (the adapter transport) and **B8** (the organization slug derivation); §11.2's D8 row was narrowed to "the shape is settled; the transport is B7". B8 was added because the finalize cannot insert an organization without a slug rule |
| R1″-10 | §0.1 claimed "no network" while §14.2 records `git fetch origin --prune` | §0.1 now says "no **service or provider** network call" and names the fetch as the only network use |
| R1″-11 | §4.2's note cited §5.3 row 16 as always ending without a recorded principal id, but row 16 may end with one | §4.2's note now cites rows 4 and 5 and states that row 16 depends on whether the persist step committed |
| R1″-12 / R2″-6 | The finding counts disagreed (R1′ 9 vs 10; "~150 citations" vs "~70 and ~60") | Both counts now match the records: R1′ = 10, R2′ = 7, and the citation sample is stated as ~70 (R1) and ~60 (R2) |
| R1″-13 / R2″-2 | §4.3 row 6 did not say what `attempt` counts, so the decision table's "attempt = 0 ⇒ the provider never ran" was ambiguous | §4.3 row 6 now states that `attempt` counts **lease acquisitions** and the provider call only ever happens after one; the decision table and §4.4 repeat it |

**Round 4** — two **new** verifiers checked the commit `fb00365`:

| # | Verifier focus | Verdict on `fb00365` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1‴ | Source accuracy, security, concurrency and recovery feasibility (verification) | **APPROVE WITH FIXES** — the round-3 fixes landed and the source evidence is sound, but a safety-critical contradiction survived in the proposed schema and the round-4 test cases were not carried into the gates | 9 | All 9 fixed in the commit that carries this record |
| R2‴ | Issue coverage, Definition of Done, unresolved decisions and scope (verification) | **APPROVE WITH FIXES** — the packet still covers GYM-78 inside the preparation scope, but the round-4 test cases and a few UI states were missing | 12 | All 12 fixed in the commit that carries this record |

**Round-4 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1‴-1 / R2‴-1 | **Safety-critical:** §5.3 rows 1 and 15 still used `attempt = 1` as the "the provider never ran" threshold, while §4.3 row 6 and §4.4's table define `attempt` as counting **lease acquisitions** — so `attempt = 1` also covers a crash *inside* `createUser`. Implementing §5.3 as written would authorize a **second Auth principal** | §5.3 rows 1 and 15 now use the table's threshold: **`attempt = 0` ⇒ continue; `attempt >= 1` ⇒ `reconciliation_required`, never call the provider**. §4.4's table and §4.3 row 6 already said this; the two rows were the outliers |
| R1‴-2 / R2‴-2 | §4.3 row 5 still ended "a body that does not correspond to the recorded decision is a conflict", contradicting §4.4's "the submitted version is never the discriminator" | §4.3 row 5 now ends "the submitted version is **not** the discriminator" |
| R1‴-3 / R2‴-3 | §9.3's classification rule still said "one of the **four** approval codes" while the closed set has five | §9.3 now says "**five**", matching §9.2, §9.3's table, W-07 and A-03 |
| R1‴-4 / R2‴-4 | §4.4's response carries the four applicant fields, while §8.3 forbade them and W-12 required the normalizer to **throw** on `email`/`phone`/`fullName` — so the client contract rejected the API's own response | The four fields are **kept** (they match the existing `normalizeAdminApplication`, `admin.ts:437-472`, and the detail load). §8.3's forbidden-field rule and W-12 are now scoped to the **`provisioning` object** and to applicant fields **beyond** those four |
| R1‴-5 / R2‴-5 | §5.3 row 7 and P-03 specified opposite observables for the two-Admin race | Both now say the loser receives the **recorded outcome** (a replay), not a 409. §4.4's second bullet now makes this decidable: after a failed conditional UPDATE the API **re-reads the operation row** and returns the recorded outcome if one exists; only a genuinely absent operation row is a 409 |
| R1‴-6 / R2‴-6 | §4.2 never stated that the runtime gets **no DELETE** on the new table, and its INSERT grant omitted `lease_expires_at` (which §4.4 step 1 names explicitly) | §4.2 now lists `lease_expires_at` in the INSERT grant and states **no table-level UPDATE and no DELETE**, citing the repository's explicit `REVOKE UPDATE, DELETE` pattern (`20261002114404:290-291`) and naming the persisted principal id as what a DELETE would destroy |
| R1‴-7 / R2‴-7 | No UI state or copy existed for the persisted `held` status | §8.4 gained a **held** state (numbered 13 after the later renumbering) and its copy row |
| R1‴-8 / R2‴-8 | The response exposed `attempt`/`fence` but no lease signal, so the browser could not distinguish "live lease" from "expired lease" | §4.4's response now carries `leaseExpiresAt` (nullable), and §8.3 lists it among the nullable fields |
| R1‴-9 / R2‴-9 | No PROPOSED test case exercised the round-3 machinery | §10.2 gains **A-06** (the three retry-route conflict codes), **P-08** (the lease/attempt decision table), **P-09** (the write-once principal id and the denied DELETE) and **P-10** (two workers, one provider call) |
| R2‴-10 | §1.3 aggregated the non-blocking decisions as "block only GYM-79/80/87/88", which does not match §11.2's per-row sets | §1.3 now points to §11.2 for each one's exact blocked set |
| R2‴-11 | §14.2's quoted diff output ended "0 deletions", which is not literal git output | §14.2 now quotes git's literal output (`1 file changed, N insertions(+)`, at `fb00365` that was `1 file changed, 1585 insertions(+)`) |
| R2‴-12 | §13 said the citation audit covered "four rounds" while the ~175 figure covers rounds 1–3 | §13 now says "across the first three rounds" |

**Round 5** — a final verifier checked the commit `4582c61`:

| # | Verifier focus | Verdict on `4582c61` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗ | Source accuracy, security, concurrency and recovery feasibility (final verification) | **APPROVE WITH FIXES** — every round-4 fix landed and every re-read citation was exact, but one safety-critical contradiction survived in the proposed schema | 9 | All 9 fixed in the commit that carries this record |

**Round-5 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗-1 | **Safety-critical:** §4.2 still declared `attempt integer NOT NULL DEFAULT 1`, `fence … DEFAULT 1` and `CHECK fence >= 1, attempt >= 1`, while §4.4 step 1 inserts `fence = 0, attempt = 0` and the decision table's first row is `attempt = 0`. A migration written from §4.2 would **reject the claim row**, and a `DEFAULT 1` would make a never-leased operation read as "the provider may have run" — the very defect the lease exists to prevent | §4.2 now declares **`attempt integer NOT NULL DEFAULT 0`**, **`fence integer NOT NULL DEFAULT 0`** and **`CHECK fence >= 0, attempt >= 0`**, and states why both counters must start at `0` (the claim takes no lease; the acquisition increments them) |
| R1⁗-2 | The round-4 cases A-06, P-08, P-09 and P-10 existed but §10.3's four gates and §12.4's steps 7–8 still enumerated `W-01…W-19, A-01…A-05` and `P-01…P-07` — the tests that prove the lease table and the write-once trigger had no place in the plan | §10.3's gates now read `W-01…W-21, A-01…A-06`, `P-01…P-09` and `P-10, H-01…H-03, H-05`; §12.4's steps 7–8 were widened to match |
| R1⁗-3 | §8.4 had no state for `provisioning.status === 'finalized'`, although that value is persisted and renderable | §8.4 gains **state 8** — "provisioning complete", with the explicit wording that the organization is `provisioning` with **zero** sites and therefore not active, and that the credential flow is GYM-79's |
| R1⁗-4 | §8.4's "already decided by another Admin" was bound to the approve route's **200** replay, while `APPLICATION_ALREADY_DECIDED` is a **409** — so the copy had no 409-bound row and would also have been shown for the approving Admin's own successful approval | §8.4's state 6 is now bound to 409 `APPLICATION_ALREADY_DECIDED` (or the detail load), and a new **state 7** covers the 200 replay: it renders the **recorded provisioning state**, never an error |
| R1⁗-5 | §14.1's and §15's counts for the round-4 verdicts did not match the round-4 list | R1‴ = 9 and R2‴ = 12, matching the list |
| R1⁗-6 | §10.2's P-08/P-09/P-10 rows had six cells against a five-column header | The three rows were merged back to five cells |
| R1⁗-7 | §8.3 declared `organizationId` nullable, but it is **reserved at claim time** | §8.3 lists only `operationId`, `failureCode` and `leaseExpiresAt` (plus the application's `decidedAt`/`decidedByAuthUserId`) as nullable; `organizationId` is required non-null |
| R1⁗-8 | No grant covered `created_at` / `updated_at`, although the response exposes `provisioning.updatedAt` | §4.2's INSERT grant now includes `created_at` (with `DEFAULT now()`) and the UPDATE grant includes `updated_at` |
| R1⁗-9 | The citation-sample figures covered rounds 1–3 only | §13 and §14.2 now state the rounds 1–3 sample and the later rounds' sample separately |

**Round 6** — a final verifier checked the commit `34f12c0`:

| # | Verifier focus | Verdict on `34f12c0` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final check) | **APPROVE WITH FIXES** — all nine round-5 fixes landed and the packet was internally consistent on every group except four concrete defects | 7 | All 7 fixed in the commit that carries this record |

**Round-6 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗-1 | §8.4's replay state cited "states 3, 4 and **11**", but state 11 is *unavailable* — a replayed `finalized` or `held` operation would have rendered as "Gymtrack is temporarily unavailable" | §8.4 state 7 and §4.4's replay note now cite **states 3, 4, 8 and 13** |
| R1⁗⁗-2 | §4.2's `id uuid PRIMARY KEY` had no stated default and `id` was missing from the INSERT grant, so a migration written from the document could not insert the operation row — or the author would add a default and lose the deterministic-id property | §4.2 now states that `id` has **no database default** (the API supplies the deterministic value) and lists `id` in the INSERT grant |
| R1⁗⁗-3 | `failed` was a persisted status with no definition, and the decision table's row for it allowed a resume that could produce a **second `createUser`** | §4.2 now defines `failed` (a **known** outcome, resumable from its recorded stage) against `reconciliation_required` (an **unknown** outcome, not resumable), and the table's `failed` row now carries the same `attempt >= 1` constraint as the `claimed` rows: the provider is never called again |
| R1⁗⁗-4 | The retry route's answer for an already-`reconciliation_required` operation was contradictory: the matrix said 409, the table said "resumes if the recovery rule allows", and the UI offered the control from exactly that state | The table's row now says the retry **leaves the state unchanged** and answers **409 `APPROVAL_RECONCILIATION_REQUIRED`**; §5.2 C6 and the §4.4 matrix say the same |
| R1⁗⁗-5 | H-01…H-05 were in §10.3's gates but in no §12.4 step | §12.4 gains **step 11** for the hosted browser and mail acceptance, noting that **H-04 depends on GYM-73 D5** |
| R1⁗⁗-6 | The citation-sample attribution in §14.2 could not be reconciled with §13's | §14.2 now splits the sample: rounds 1–2 (~70 + ~60), round 3 (~45) and rounds 4–6 (~60) |
| R1⁗⁗-7 | §8.4's state 6 fired for any decided application, overlapping the operation-derived states | State 6's trigger is now narrowed to a decided application with **no** operation row, and §8.4 gains an explicit **precedence rule**: the operation-derived states (3, 4, 8, 11, 13) win over the decision-derived ones (6, 12) |

**Round 7** — a final verifier checked the commit `26135f7`:

| # | Verifier focus | Verdict on `26135f7` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (last check) | **APPROVE WITH FIXES** — five of seven round-6 fixes landed cleanly; the remaining two were still contradicted elsewhere and one `failed` definition contradicted a failure-matrix row | 9 | All 9 fixed in the commit that carries this record |

**Round-7 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗-1 | §4.2's `failed` example cited the slug collision as a **known** outcome, but §5.3 row 18 wrote `reconciliation_required` — so **no** §5.3 row produced `failed` and the resumable `failed` path was unreachable | The known-outcome rows now write `failed`: row 2 (Owner insert collided), row 5 (the principal already exists), row 9 (an Owner is already there), row 17 (the reserved id collided) and row 18 (the slug collided). Only the genuinely unknown-outcome rows write `reconciliation_required`: row 4 (the provider outcome is unknown) and row 16 (the Admin was revoked mid-flight, so it is unknown whether the principal id was recorded). §4.2's example and §5.2 C6 were aligned |
| R1⁗⁗⁗-2 | The packet offered the "Retry provisioning" control from `reconciliation_required`, which the API **refuses** to resume — so the shipped control would always answer 409 | The control is now offered from the **stalled `claimed`** state and the resumable **`failed`** state (§8.4 states 3 and 4b). `reconciliation_required` becomes an **escalation notice with no control** (§8.4 state 4, and its copy). W-20 and §8.3 were updated to match |
| R1⁗⁗⁗-3 | §8.4's precedence rule listed state **11** as operation-derived, but state 11 is *unavailable* (an HTTP outcome) | The precedence rule now lists the operation-derived states as 3, 4, 4b, 8 and 13, and names the HTTP-derived ones (7, 9, 10, 11) separately |
| R1⁗⁗⁗-4 | §4.4's replay note still cited "§8.4 states 3 and 4" | It now cites states 3, 4, 8 and 13, and the status matrix gained the retry-route and GET-route success rows plus the GET "not started" row |
| R1⁗⁗⁗-5 | §14.1's R1‴-7 resolution still said "state 11 (held)" after the renumbering | It now says "numbered 13 after the later renumbering" |
| R1⁗⁗⁗-6 | P-08 did not cover the `failed`-row guard or a live-lease `auth_pending` | P-08 now covers both |
| R1⁗⁗⁗-7 | §14.2's quoted diff path was the full path, while git prints the abbreviated one | §14.2 now quotes git's abbreviated form; the counts are unchanged and exact |
| R1⁗⁗⁗-8 | §14.2's citation attribution double-counted round 3 relative to §13's | §13 now attributes the rounds 4–7 sample explicitly, and §14.2 matches it |
| R1⁗⁗⁗-9 | The `failed` vs `reconciliation_required` distinction was not reflected in §5.3's row labels | Every affected row now names its state explicitly (`failed` or `reconciliation_required`) |

**Round 8** — two **new** verifiers re-reviewed the commit `e766182`:

| # | Verifier focus | Verdict on `e766182` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility | **APPROVE WITH FIXES** — the round-7 fixes largely landed, but three internal contradictions survived | 7 | All 7 fixed in the commit that carries this record |
| R2⁗⁗⁗⁗ | Issue coverage, Definition of Done, unresolved decisions and scope | **APPROVE WITH FIXES** — in scope, source-accurate and complete against the preparation checklist, but the `failed`/`reconciliation_required` split had been applied only in §5.3 | 5 | All 5 fixed in the commit that carries this record |

**Round-8 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗-1 / R2⁗⁗⁗⁗-1 | The `failed` vs `reconciliation_required` split had been applied **only** in §5.3, so six other statements still routed known-outcome failures to the **non-resumable** state — including §9.3's code meaning, which would have made §8.4's `failed` retry always 409 | §4.2's CHECK note now cites rows 4 and 16 only; §9.2 gained a separate row (d') for the known-outcome `failed` case, which the retry route answers **200**; §9.3's `APPROVAL_RECONCILIATION_REQUIRED` now means "the outcome is **unknown**"; §11.1's B2 makes the collision's persisted state **B2-dependent**; §11.1's B8 now says `failed`; §10.2's P-05 marks the state B2-dependent |
| R1⁗⁗⁗⁗-2 / R2⁗⁗⁗⁗-2 | The GET "not started" row was **outside the client contract**: a "not started" stage exists in neither persisted vocabulary, and §8.3 made every field non-null | The GET-not-started body is now **`"provisioning": null`**, and §8.3's nullable list names the whole `provisioning` object. No stage was invented |
| R1⁗⁗⁗⁗-3 / R2⁗⁗⁗⁗-3 | `auth_pending` is resumable (§4.4's table) but the UI never offered the control there — a crash after the persist step would render "provisioning" forever | §8.4 state 3, the copy table, §8.3 and W-20 now cover the stalled **`auth_pending`** state as well |
| R1⁗⁗⁗⁗-4 / R2⁗⁗⁗⁗-4 | §8.4's replay state still omitted state 4b | It now cites states 3, 4, 4b, 8 and 13, matching §4.4 |
| R1⁗⁗⁗⁗-5 | §12.4 sequenced the 409 code vocabulary **after** the cases that assert it | Step 7 now lands the vocabulary **before** A-03/A-06; the web branch moved to step 9 |
| R2⁗⁗⁗⁗-5 | §5.3 row 14 stated a competing recommendation to §11.1's B3, and without the UNAPPROVED label | Row 14 now points at §11.1's B3 row and labels the recommendation UNAPPROVED |
| R1⁗⁗⁗⁗-6 | §14.2's citation figures gave two different numbers for the same sample | §13 and §14.2 now both state ~235 in total (~175 + ~60) |
| R1⁗⁗⁗⁗-7 | The header said "all three registers" — only GYM-72 and GYM-73 have registers | The header now names the two registers and notes that GYM-77 has none |

**Round 9** — a final verifier re-checked the commit `c762efe`:

| # | Verifier focus | Verdict on `c762efe` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility | **APPROVE WITH FIXES** — the round-8 fixes landed, but four cross-section contradictions remained in the lease/`failed` groups | 6 | All 6 fixed in the commit that carries this record |

**Round-9 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗-1 | §4.4's lease table gave the `auth_pending` and `failed` rows a lease of "any" and told the worker to take it, contradicting the live-lease rule and P-08 — the retry's answer for a live-lease operation was unspecified | Both rows are split: a **live** lease ⇒ the worker does **not** take it and answers **409 `APPROVAL_IN_PROGRESS`** (no write, no provider call); an **absent or expired** lease ⇒ the worker takes it and continues |
| R1⁗⁗⁗⁗⁗-2 | A `failed` operation was described as unconditionally resumable, while §4.4's table and P-08 make it conditional — so the UI could promise a resume that instead escalated a **known** outcome into an **unknown** one | §4.2's definition, §5.2 C6, §8.4's state 4b, the copy table and §9.2's (d') row were all qualified with "**when the principal id is recorded (or `attempt = 0`)**"; a `failed` row with no recorded principal id and `attempt >= 1` is escalated to `reconciliation_required` by the retry. (Round 10 added the matching **control gating** and the split copy row to §8.4.) |
| R1⁗⁗⁗⁗⁗-3 | §5.3 row 5 still asserted a definite `failed` landing while calling the landing B2-dependent | Row 5 now says the operation moves to `failed` **or** `reconciliation_required` — the landing state is B2-dependent — and P-05 asserts both until B2 is answered |
| R1⁗⁗⁗⁗⁗-4 | §8.4's state 3 offered the retry control and the "provisioning" wording for a stalled row that may **not** be resumable (`claimed` with `attempt >= 1`) | State 3 now shows a distinct **"Provisioning has stalled"** wording, and the control is offered only where the operation is actually resumable: always for `auth_pending`, and for `claimed` only when `attempt = 0` |
| R1⁗⁗⁗⁗⁗-5 | §4.4's matrix had no row for the retry of a `claimed` row with `attempt >= 1`, which §5.3 rows 1 and 15 say the retry **transitions** to `reconciliation_required` | The matrix's retry-success row now covers it: the recorded status and stage, with `200`, now reporting `reconciliation_required` |
| R1⁗⁗⁗⁗⁗-6 | §14.1's and §15's finding counts for R1⁗⁗⁗⁗ (8 vs 7 listed) and R2″ (6 vs 5 listed) did not match their own tables | Both counts now match their tables (R1⁗⁗⁗⁗ = 7, R2″ = 5) |

**Round 10** — a final verifier re-checked the commit `ffe9f61`:

| # | Verifier focus | Verdict on `ffe9f61` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (handover check) | **APPROVE WITH FIXES** — all six round-9 fixes were present and materially correct, but one was only half-applied and one UI-copy/control gap plus two evidence-record inaccuracies survived | 5 | All 5 fixed in the commit that carries this record |

**Round-10 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗-1 | §14.1's R2″ row still said "6 / All 6" while its own round-3 table lists 5 | §14.1's R2″ row now says **5 / All 5**, matching §15 |
| R1⁗⁗⁗⁗⁗⁗-2 | §8.4's state 4b offered the retry control for **every** `failed` row, while a `failed` row with no recorded principal id and `attempt >= 1` is **escalated, not resumed** — the UI would promise a resume the API cannot keep | State 4b now gates the control on "the principal id is recorded **or** `attempt = 0`", and the copy table has **two** `failed` rows: one resumable ("An Admin can retry provisioning") and one not ("… needs reconciliation") |
| R1⁗⁗⁗⁗⁗⁗-3 | §14.1's R1⁗⁗⁗⁗⁗-2 resolution claimed the copy table carried the resumability qualifier, which it did not | The resolution text now states exactly what was applied and points at round 10's control gating and split copy row |
| R1⁗⁗⁗⁗⁗⁗-4 | §14.2 gave "~105 further citations" and "~235 in total" in the same cell, which do not add up | §14.2 now explains the "~105" as the round-3 ~45 plus the rounds 4–9 ~60, so the two figures reconcile with §13's ~235 |
| R1⁗⁗⁗⁗⁗⁗-5 | §8.4's precedence rule omitted the transient states 1, 2 and 5, and §8.3's `operationId` nullability note was loose | The precedence rule now names states 1, 2 and 5 as the transient confirm / in-flight / stale-version states, and §8.3 states that `operationId` is null only while the whole `provisioning` object is null |

**Round 11** — two **new** verifiers re-checked the commit `6cc7140`:

| # | Verifier focus | Verdict on `6cc7140` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (handover check) | **APPROVE WITH FIXES** — all round-10 fixes landed and the packet is source-accurate, scope-clean and evidence-honest; two localized internal contradictions remained | 5 | All 5 fixed in the commit that carries this record |
| R2⁗⁗⁗⁗⁗⁗⁗ | Issue coverage, Definition of Done, unresolved decisions and scope (handover check) | **APPROVE WITH FIXES** — the packet is complete, in-scope and evidence-honest; one stale row in the review record still contradicted §4.4's replay rule, plus three cosmetic items | 4 | All 4 fixed in the commit that carries this record |

**Round-11 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗-1 | §8.3's **code comment** still said the retry is offered "only from the reconciliation required" state, contradicting the prose nine lines below and the copy table | The comment now says "the stalled `claimed`/`auth_pending` state or the resumable `failed` state" |
| R1⁗⁗⁗⁗⁗⁗⁗-2 | §8.4's stalled copy row promised a retry that the control gating withholds for a `claimed` row with `attempt >= 1` | The stalled copy row is split into **resumable** and **escalated** variants; §8.3 and W-20 now carry the `attempt = 0` gate for `claimed` |
| R1⁗⁗⁗⁗⁗⁗⁗-3 | §5.3 row 2 and §11.1's B8 called the operation "resumable" without §4.2's qualifier | Both now say "resumable **when the principal id is recorded (or `attempt = 0`)**" |
| R1⁗⁗⁗⁗⁗⁗⁗-4 | §13 attributed the ~60 sample to "rounds 4–8" while §14.2 said "rounds 4–9" | Both now say rounds 4–9 |
| R1⁗⁗⁗⁗⁗⁗⁗-5 | §8.4's state 4b pointed at "state 4"'s wording, but the copy table gives it a distinct string | State 4b now says "the **escalation wording** of the copy table", and names state 4 as a different persisted status |
| R2⁗⁗⁗⁗⁗⁗⁗-1 | §14.1's R1-6 resolution row still stated the superseded replay rule ("same version → replay … a different version → 409") | The row now carries the supersession note: §4.4's operative rule is that the submitted version is **never** the discriminator |
| R2⁗⁗⁗⁗⁗⁗⁗-2 | §5.2's transition table was the only design table without an explicit PROPOSED label | §5.2's heading now reads "— **PROPOSED**" |
| R2⁗⁗⁗⁗⁗⁗⁗-3 | P-08 asserted the `failed` refusal but had no **positive** case | P-08 now also asserts that a `failed` row **with a recorded principal id** resumes the finalize **without any provider call** |
| R2⁗⁗⁗⁗⁗⁗⁗-4 | §14.2's link-resolver description was self-inclusive (the literal `](…)` in that cell is itself such a target) | The description now says inline **code spans are excluded** |

**Round 12** — a final verifier re-checked the commit `729c16c`:

| # | Verifier focus | Verdict on `729c16c` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (handover check) | **APPROVE WITH FIXES** — the round-11 fixes landed; three internal contradictions remained (one UI-control gating, one UI-state gap, one review-record count), the rest cosmetic | 7 | All 7 fixed in the commit that carries this record |

**Round-12 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗-1 | §8.4's states 3 and 4b gated the retry control on resumability but **not** on the lease being absent/expired, so a **live**-lease row would render a control that always answers 409 | Both states now add "the lease is **absent or expired**" to the gating, and §8.3's and W-20's wording was aligned |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-2 | No §8.4 state owned the live-lease copy row ("Approval is already in progress for this application.") | §8.4 gains **state 3a** — "in progress, a live lease" — which owns that copy row and carries **no** retry control, and the precedence rule now places 3a ahead of 3, 4 and 4b |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-3 | §14.1's and §15's round-11 counts (6 and 5) did not match their own table (5 R1 rows and 4 R2 rows) | Both now say 5 and 4 |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-4 | §14.1's R1-6 row ended mid-sentence | The sentence is completed |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-5 | §4.2's CHECK note said row 16 always ends "without a recorded principal id", while the next sentence said it may end with one | The note now distinguishes row 4 (never a recorded id) from row 16 (with or without one) |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-6 | §10.2's A-01 placed the approve-validator test in the existing `admin-applications` package, while §12.2 marks that package UNCHANGED and puts the validator in the new module | A-01 now names the **new** `apps/api/src/admin-approval/admin-approval.validation.spec.ts`, and §2.1's reuse verdict says the same |
| R1⁗⁗⁗⁗⁗⁗⁗⁗-7 | §8.4's state 3 cited GYM-72's mandated wording, but the copy table's fixed string did not render it | The copy row now **is** GYM-72's mandated phrase: "Approval accepted — provisioning pending." |

**Round 13** — a final verifier re-checked the commit `0776872`:

| # | Verifier focus | Verdict on `0776872` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final consistency check) | **APPROVE WITH FIXES** — the round-12 fixes all landed; the design, safety, evidence and scope posture are sound, but two small internal contradictions remained | 3 | All 3 fixed in the commit that carries this record |

**Round-13 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §8.4's replay state and §4.4's replay note enumerated "states 3, 4, 4b, 8 and 13" and omitted the new **state 3a**, so a replay against a live-lease operation would map to the wrong state | Both now enumerate **states 3, 3a, 4, 4b, 8 and 13** |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §2.1 said "No second controller, no second route family" while §12.2 lists a NEW `admin-approval` controller | §2.1 now says "a **second controller class, not a second route family**" and points at §12.2 |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §9.2 said "Five materially different conditions" above a six-row table | It now reads "**Five codes, six rows**" and explains the sixth row |

**Round 14** — two **new** verifiers re-checked the commit `e7849b3`:

| # | Verifier focus | Verdict on `e7849b3` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final review) | **APPROVE WITH FIXES** — the packet is source-accurate and internally consistent on every group checked; three wording items and one test-coverage gap remained | 4 | All 4 fixed in the commit that carries this record |
| R2⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Issue coverage, Definition of Done, unresolved decisions and scope (final review) | **APPROVE WITH FIXES** — source-accurate, scope-clean, evidence-honest and complete against the preparation checklist; only cosmetic items remained | 2 | Both fixed in the commit that carries this record |

**Round-14 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 / R2⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §8.4's copy table had an **orphaned** row: GYM-72's mandated "approval accepted — provisioning pending" was rendered by no state, because a live lease is state 3a and a gone lease is state 3 | State 3's trigger is now explicit ("`claimed`/`auth_pending` **and** its lease is absent or expired") and it renders the **stalled** string, which now **begins with** GYM-72's mandated phrase. The orphan row was folded into the two stalled strings |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §2.1's module row offered to register the orchestrator "here or in a sibling module" while §12.2 marks `admin-applications/**` UNCHANGED | §2.1 now names the **new sibling module** `apps/api/src/admin-approval/admin-approval.module.ts` (§12.2) |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §14.1's R1′-9 row still said the runtime may "never UPDATE `auth_user_id`", superseded by R1″-1's write-once rule | The row now carries the supersession note: the rule is "immutable after the first write" |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-4 | No test case covered §8.3's two rules: that the normalizer accepts the **full** persisted status/stage vocabulary, and that `"provisioning": null` is representable — the exact round-3 defect would have been uncaught | **W-22** and **W-23** were added, and §10.3's gate (a) and §12.4's step 10 now read `W-01…W-23` |
| R2⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §13's criterion-6 cell said "See §14…" instead of giving a verdict | It now reads "**Met.**" with the round count and the link/diff results |

**Round 15** — a final verifier re-checked the commit `802f335`:

| # | Verifier focus | Verdict on `802f335` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (handover verification) | **APPROVE WITH FIXES** — the round-14 fixes all landed; the packet is source-accurate, internally consistent on every group checked, evidence-honest and scope-clean | 4 | All 4 fixed in the commit that carries this record |

**Round-15 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §8.4's states 6 and 12 collided: both applied to a decided application with no operation row, and state 6's copy ("Another Admin already decided this application") is false for an application the current Admin rejected themselves | State 6 is now **only** the approve route's 409 `APPLICATION_ALREADY_DECIDED`; state 12 owns a decided application with **no** operation row; the precedence rule states both rules explicitly |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | The copy table had no row for state 12 | The copy contract now carries state 12's string, which already exists in the page (`page.tsx:117`) |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §4.4 step 3 and §5.2 C5 both wrote the credential intent, with C5's value undefined | Step 3 now writes the **initial** state (`credential_intent_status='not_started'`) and C5 is the transition that makes it **pending for delivery** (`'pending'`, generation bumped) — the two no longer write the same value |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-4 | §10.4 called `admin-audit.service.ts` "the one shared TypeScript file" while §12.2 also lists `schema/index.ts` as an EDIT | §10.4 now calls it "**a** shared TypeScript file" and names the schema barrel |

**Round 16** — a final verifier re-checked the commit `fdb6fd2`:

| # | Verifier focus | Verdict on `fdb6fd2` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final verification) | **APPROVE WITH FIXES** — the round-15 fixes landed, but two landed only half-way and one introduced a vocabulary contradiction in the proposed schema | 4 | All 4 fixed in the commit that carries this record |

**Round-16 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §4.2's `credential_intent_status` vocabulary was `pending \| issued \| superseded`, but §4.4's step 3 wrote `'not_started'` — a migration written from §4.2 would reject the write | §4.2's vocabulary is now `not_started \| pending \| issued \| superseded`, with each value's writer named: `not_started` by §4.4 step 3, `pending` by §5.2's C5, `issued`/`superseded` by GYM-79 |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §2.1 and §12.2 still said "the one shared file" for the audit-service union while §10.4 said "a shared file" | Both now say "one of the shared files", and §2.1 names the schema barrel as the second one |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §13 said "14 rounds of independent review" while §14.1 records 15 | §13 now says **16 rounds** (rounds 1–16) |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-4 | §8.4's state 6 copy asserted "Another Admin already decided this application", but the 409 does not say who decided it — it also covers the current Admin's own rejection | State 6's copy is now **path-neutral** ("This application was already decided. The stored decision was reloaded."), and the precedence rule states that **state 6 wins over state 12** when the approve route answered the 409 |

**Round 17** — a final verifier re-checked the commit `4a78ec7`:

| # | Verifier focus | Verdict on `4a78ec7` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the round-16 fixes largely landed, but one landed only half-way and the verdict ledger did not match the tables | 5 | All 5 fixed in the commit that carries this record |

**Round-17 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §8.4's **copy table** still carried the removed string "Another Admin already decided this application", so a worker implementing from the copy contract would ship the false claim round 16 removed | The copy row is now labelled "already decided (state 6)" and its string is the path-neutral "This application was already decided. The stored decision was reloaded." |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §9.2's row (b) still told the Admin "another Admin already decided this" for the case the row itself names "decided by another path (e.g. rejected)" | §9.2's row (b) is now path-neutral: "the stored decision was reloaded" |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §15's verdict ledger did not match §14.1's tables — one reviewer label was missing and another carried the wrong count | §15's "Reviewer verdicts" cell is now **generated from §14.1's own summary tables**, so the two cannot drift again |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-4 | §2.3's DERIVED note said the mutex must be taken "before any eligibility/state read", while §4.4 step 4 re-reads the operation row and the application status first | §2.3 now says "before the **Owner-set read and the Owner write**" and explains that the earlier re-reads are the claim's own state check, not a read of the Owner set |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-5 | §2.1 did not name the second shared TypeScript file that its own resolution text claimed it did | §2.1 now names `apps/api/src/database/schema/index.ts` as the second shared file |

**Round 18** — a final verifier re-checked the commit `9111545`:

| # | Verifier focus | Verdict on `9111545` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the round-17 fixes landed except one, and every residual item was bookkeeping/record-accuracy, not plan substance | 4 | All 4 fixed in the commit that carries this record |

**Round-18 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §14.1's round-17 resolution claimed "§2.1 now names `apps/api/src/database/schema/index.ts` as the second shared file" — it did not, so the audit trail asserted an unapplied fix | §2.1's audit-service row now **does** name the schema barrel as the second shared file, making the claim true |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §15's verdict ledger said 4 for the round-17 reviewer while §14.1 said 5 | The ledger is **regenerated from §14.1's own summary tables** and is now verified to match every entry; the stray duplicated periods are gone |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §14.1's R1-6 row still ended mid-sentence ("… the operation row's **existence** is") although a later resolution claimed the sentence was completed | The clause now ends "— the operation row's **existence** is the discriminator" |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-4 | §2.3 called §4.4 step 4's re-reads "the **claim's** own state check" | They are the **finalize's** own state check, and §2.3 now says so |

**Round 19** — a final verifier re-checked the commit `562c657`:

| # | Verifier focus | Verdict on `562c657` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the plan substance is sound and the round-18 fixes mostly landed, but the handoff record itself was still inconsistent in three places | 3 | All 3 fixed in the commit that carries this record |

**Round-19 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §15's verdict ledger had **dropped** the round-14 reviewer and **never gained** the round-18 reviewer, while a resolution claimed the ledger was "verified to match every entry" | The ledger is regenerated from §14.1's own summary tables by a single pass, and the duplicate-label collision that made the regeneration lossy was removed |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §2.3's `customer-scope.ts` table row had been split across four physical lines, so it rendered truncated in GFM | The row is re-joined into one physical line |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §4.4's "Replay is not retry" note still said a `reconciliation_required` operation could be resumed, contradicting the decision table, §5.2 C6, §8.3 and §8.4 state 4 | The note now says a `reconciliation_required` operation is **not resumable** and that the retry answers 409 `APPROVAL_RECONCILIATION_REQUIRED` |

**Round 20** — a final verifier re-checked the commit `0f31a39`:

| # | Verifier focus | Verdict on `0f31a39` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the plan substance was verified sound, but the normalization pass had relabelled round 1's finding rows and left seven dangling cross-references | 3 | All 3 fixed in the commit that carries this record |

**Round-20 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | The marker-normalization pass relabelled **round 1's** finding rows from `R1-1`…`R1-8` / `R2-1`…`R2-4` to a marker belonging to no round, so those findings were no longer attributable and seven cross-references dangled | Round 1's finding rows are **restored** to `R1-1`…`R1-8` / `R2-1`…`R2-4`, the block is moved back under the round-1 summary table with its own heading, and every round's markers are verified to be that round's own and collision-free |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §14.2 quoted the diff **stat bar** (`\| 1970 ++++++`); git prints a width-scaled graphic | §14.2 now quotes git's **summary line** only: `1 file changed, 1970 insertions(+)` |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-3 | §4.4's status matrix used a `both` route label although there are **three** surfaces (approve, retry, GET), and the 503 row applies to approve + retry only | The matrix now distinguishes **all three** from **approve + retry** |

**Round 21** — a final verifier re-checked the commit `414e794`:

| # | Verifier focus | Verdict on `414e794` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the plan substance, evidence posture and scope discipline were handover-ready; two record-hygiene defects remained | 2 | Both fixed in the commit that carries this record |

**Round-21 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §14.1's round-1 "R2 also raised ten non-blocking findings…" paragraph had been left stranded at the end of the section, detached from the round-1 R2 table it refers to | The paragraph is moved back **directly after** the round-1 R2 findings table, keeping round 1 contiguous |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §4.4's status matrix still used the `both` route label for 401 and 500, which apply to the approve, retry **and** GET surfaces | Both rows now read `all three` |

**Round 22** — a final verifier re-checked the commit `4f2decc`:

| # | Verifier focus | Verdict on `4f2decc` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the plan substance, evidence posture, scope discipline and both round-21 fixes were correct; one GFM cell-splitting defect and one pre-existing label gap remained | 2 | Both fixed in the commit that carries this record |

**Round-22 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | §14.1's round-16 row carried unescaped `\|` inside code spans (`pending \| issued \| superseded` and `not_started \| pending \| issued \| superseded`), so GFM split the row into eight cells against a three-column header and the rendered row lost the finding and its resolution | Both code spans are now escaped as `\|` — the document's own convention elsewhere in §2.1, §8.1 and §14.1. A document-wide scan now finds **no** unescaped pipe inside a code span in any table row |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §14.1's round-3 `R2″` findings are numbered 1, 2, 3, 5 and 6 — `R2″-4` was merged into `R1″-4`, so the sequence has a visible hole | The row now carries a parenthetical recording that merge, so the numbering is explained without rewriting history |

**Round 23** — a final verifier re-checked the commit `17c9a95`:

| # | Verifier focus | Verdict on `17c9a95` | Blocking findings | Resolution |
|---|---|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ | Source accuracy, security, concurrency and recovery feasibility (final handover verification) | **APPROVE WITH FIXES** — the plan substance, evidence posture and scope were handover-ready; two one-token record defects remained | 2 | Both fixed in the commit that carries this record |

**Round-23 findings and their resolution.**

| # | Finding | Resolution |
|---|---|---|
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-1 | The round-22 finding row wrote the escaped pipe as a **double** backslash inside its code span, which GFM reads as a literal backslash followed by an unescaped pipe — so that very row split into four cells and its own "a document-wide scan now finds **no** unescaped pipe" claim was false | The row now carries a **single** backslash, matching the sibling spans in the same row and in §14.1's round-16 row. A document-wide scan confirms **no** unescaped pipe inside a code span in any table row |
| R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗-2 | §4.2's credential-intent vocabulary is a **bullet**, not a table row, and backslash escapes are not processed inside a code span outside a table — so the visible text showed literal backslashes | The bullet is restored to the plain form `not_started \| pending \| issued \| superseded`, and the two **table** occurrences of the same vocabulary keep the escaped form |

**Round 24** (verification of the commit that carries this record) is reported in the task
handoff.

### 14.2 Checks run in this phase

| Check | Command | Result |
|---|---|---|
| Baseline freshness | `git fetch origin --prune` + `git rev-parse origin/develop` | The preparation revision was written and checked at `5904c7cb198754cda93fd2efbc9ef7f4a217e524`; the refresh was checked at `ebf4d165660f726ebff0133967719715eeefdd6b`, which equals `origin/develop` after GYM-92, GYM-82 and GYM-93 merged (§17) |
| Worktree isolation | `git worktree add -b docs/78-approval_provisioning_plan /home/ubuntu/gymsas-gym78 5904c7c…`, later integrated with `origin/develop` at `ebf4d16` by `git merge` — two-parent merge commits, not a fast-forward, and no reset, rebase or force push (§17) | Created from the fetched baseline; no other worktree touched, no ref reset, no force push, no shared branch checked out twice |
| Working tree clean at the baseline | `git status --short` | Empty |
| Documentation link check | a local relative-link resolver over this document's markdown links (every `](…)` target that is not `http(s)`, `mailto:` or a fragment, **excluding inline code spans**) | `relative links checked: 11` / `all relative links resolve` — 11 relative links, 0 missing |
| Diff check (preparation revision) | `git diff --stat 5904c7c… -- .` | git's summary line: `1 file changed, 2023 insertions(+)`. Only `docs/implementation/gym-78-approval-provisioning-plan.md` is touched |
| Reviewer citation audit | two independent reviewers sampled ~70 (R1) and ~60 (R2) `path:line` citations in rounds 1–2; the round-3 verifiers sampled ~45; rounds 4–9 sampled a further ~60 — **~235 citations in total** | R1: all but one exact; the one error (R1-7) was fixed. R2: all sampled citations resolved. Later rounds: ~105 further citations re-checked (the round-3 ~45 plus the rounds 4–9 ~60), all resolving, including the three Owner-row policies and the `AGENTS.md:52` quotation |

**Not run, by design:** `pnpm install`, `pnpm check`, `pnpm check:api`, `pnpm check:web`,
`pnpm test:database`, any build, any lint, any database connection, any hosted call. This
is a documentation-only change, so `docs/agents/task-workflow.md:38` ("Docs-only changes
need link, command and consistency checks rather than a full build") applies. **No test,
build, database or hosted result is claimed.**

---

## 15. Handoff record

| Field | Value |
|---|---|
| Source baseline | `baa5043ca7e9819353092df320c23e16c6daee69` (`origin/develop`) |
| Branch | `feat/78-approval_provisioning` |
| Worktree | `/home/ubuntu/gymsas-onboarding-78` |
| Local commit | The branch HEAD created from the baseline above; the exact full SHA is returned in the task handoff to the parent. |
| Files changed | API approval/auth-admin modules, ledger schema + migration + manifest, candidate verifier/CI/runtime-contract/verify-state, web approval journey and tests, and the three decision documents updated here. The exact list is in §12 and in `git show --stat` on the local commit. |
| Commands run | `pnpm test:api` (548), `pnpm --filter api test:e2e` (99), `pnpm --filter web test` (716), the local catalog structural verifier, and `pnpm check` (§10.2, §13). |
| Not run | `pnpm test:database`, any local PostgreSQL/Docker/Supabase, catalog generation, migration application, hosted Auth/mail/browser/Vercel, deployment, QA. |
| Delivery state | **Not pushed, no MR, no merge, no Linear update, no release.** The parent owns those boundaries. |
| Product issue status | **Not Done.** Implementation is complete locally; delivery and acceptance are not. |
| Remaining required gates | Real PostgreSQL acceptance, catalog generation/determinism, migration slot/application, hosted Auth/mail/browser/smoke, independent review, final exact head. |
| Credential handoff | Intent recorded only (`pending`, generation 1, timestamp). GYM-79 owns generation, delivery, the 72-hour gate and rotation. |

### 15.1 What must not be inferred

- That real PostgreSQL, hosted Auth, mail, browser, CI or deployment passed. They were not
  run here.
- That the untracked candidate catalog is trustworthy generation evidence. It is not; the
  parent replaces or confirms it with CircleCI artifacts.
- That GYM-78 is QA-accepted or Done.
- That GYM-79/80/87 behavior exists. It does not; only the decisions and the GYM-78 handoff
  intent are recorded.
- That any technical resolution here is an owner product decision. §1.2 keeps the classes
  separate.

---

## 16. Linked documents

| Document | Relationship |
|---|---|
| [GYM-72 — Sprint 2 organization onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) | The design register. D1, D8, D11 and D12 are resolved technically; D2, D3 and D9 are owner decisions recorded 2026-10-22; D4/D5 were confirmed 2026-10-19; D6/D7/D10 remain with later tickets. |
| [GYM-73 — Temporary-password onboarding security contract](../security/gym-73-temporary-password-onboarding.md) | The security register. D1–D4, D5a, D5b, D6 and D7 are owner decisions recorded 2026-10-22; D8 is resolved technically. D9–D14 remain with GYM-79/80 and are not GYM-78 blockers. |
| [GYM-76 — Public Book a Demo requests](../demo-requests.md) | The approved D4/D5 answers and the public intake contract that produced `private.demo_requests` |
| [GYM-77 — Platform Admin reviews and rejects applications](https://linear.app/egawilldoit/issue/GYM-77) | The implemented `/admin/applications` boundary this plan extends |
| [Database security](../agents/database-security.md) | RLS, grants and the restricted-runtime rules |
| [Database migrations](../database-migrations.md) | The migration runbook and the single applied-but-unmerged candidate procedure |
| [Architecture and design](../agents/architecture-and-design.md) | The design rules a future implementation must follow |
| [Testing and debugging](../agents/testing-debugging.md) | The focused-check matrix and the four evidence gates |
| [Task workflow](../agents/task-workflow.md) | Verification and handoff duties |
| [CONTEXT.md](../../CONTEXT.md) | Domain vocabulary |

---

## 17. Refresh record (2026-10-21) — historical

This is a historical preparation record. Its statements about "no implementation" and
"OPEN blockers" describe that phase, not the current branch; see §1, §11 and §13 for the
implemented state.

The preparation revision was written against `5904c7cb198754cda93fd2efbc9ef7f4a217e524`. Between then
and publication three merged tickets moved the code this document describes, so the
whole packet was re-verified against `ebf4d165660f726ebff0133967719715eeefdd6b`
(`origin/develop` after GYM-92, GYM-82 and GYM-93) and corrected where the source had
moved. **No decision was taken, closed or re-scoped by this refresh.**

### 17.1 What moved, and what was corrected

| Round-24 statement | At the refreshed baseline | Correction in this revision |
|---|---|---|
| `admin-audit.service.ts` `resourceType` union `:9-14`, `record` `:20-30`, metadata `:28` | GYM-82 added `\| 'staff_role'`: union `:9-15`, `record` `:22-31`, metadata `:29` | §2.2, §7.2, §10.4, §12.2 re-pointed |
| `app.module.ts` `ConfigModule.forRoot` `:22`, module-registration pattern `:35`, `APP_FILTER` `:40` | `:23`, `:37`, `:42` (GYM-82 inserted `StaffRolesModule`) | §7.2, §9.3, §12.2 re-pointed |
| `customer-scope.ts` `withCustomerWrite` `:337-375`, `withIdentityWrite` `:345`, mutex `:346`, scope `:347-352`, assertion `:353-357`, work `:373` | `withCustomerWrite` `:477-519`, `withIdentityWrite` `:485`, mutex `:486`, scope `:487-491`, assertion `:492-497`, co-grant assertions `:498-516`, work `:517` (GYM-92's co-grant block, then GYM-93's read-path `alsoRequire`) | §2.3 and §6 re-pointed. The **derived ordering constraint is unchanged**: mutex → live scope → permission assertion → work still holds |
| §12.2 listed `apps/api/src/customer-domain/**` and `apps/api/src/authorization/**` as UNCHANGED | Both trees are now edited by other tickets: GYM-92 (`isCustomerPermissionEffective`, the cross-resource co-grant block, `memberships.*` bindings) and GYM-93 (`alsoRequire` on reads, `periods.*`/`payments.read` bindings in `implemented-actions.ts`) | Split out into its own row so a later worker does not assume those trees are untouched |
| §10.4 and §12.1 said the **staged GYM-77 cutover holds the migration slot** at this baseline, citing `docs/database-migrations.md:21`, `:63-65`, `:115-136` | DEV has since been applied **through `20261019180000`** with both receipts preserved and the operator checklist rewritten (`docs/database-migrations.md:25`, `:51`, `:71-74`, `:115-162`). What is unapplied is the `develop` tail: GYM-92 `20261019200000`, GYM-82 `20261019210000`, GYM-93 `20261019220000` | §10.4, §12.1 restated: the slot must be established against the real DEV history, not against a completed cutover |
| §10.4 described `permission-catalog.ts` only | The catalogue keys are unchanged (still no approval key), but the *bindings* registry `apps/api/src/authorization/implemented-actions.ts` now exists and lists the GYM-90/92/93 actions | §10.4 records that the "no new approval key" constraint survives and that GYM-78 must add nothing to the registry |

Citations to `docs/agents/task-workflow.md` moved from `:37` to `:38` (a new row in the
phase table). `docs/agents/database-security.md`, the GYM-72 lifecycle register, the
GYM-73 contract and every web/Admin file this document cites were **not** touched by
those merges, so their `path:line` citations resolve exactly as written.

### 17.2 Checks performed on the refreshed revision

| Check | Method | Result |
|---|---|---|
| Citation re-verification | `git diff --name-only 5904c7c..ebf4d16` first, to bound the blast radius (103 paths); then every citation in the document that names a changed file was re-read at `ebf4d16` with `git show`. Citations in unchanged files were spot-checked | The table above lists every correction. No cited *content* claim in the inventory, the invariants, the contract, the failure matrix or the test matrix was falsified by the merges |
| "There is no X" claims | re-grepped at `ebf4d16`: no `createUser`/Auth-admin transport in `apps/api/src`, no approve route in `admin-applications.controller.ts`, no approval key in the catalogue or the bindings registry | still true |
| Migration-slot reasoning | re-read `docs/database-migrations.md` at `ebf4d16` and `supabase/migrations/manifest.json` | restated as above |
| Relative links | the same local resolver used in §14.2 | `relative links checked: 11` / all resolve — 11 relative links, 0 missing (the literal `](…)` template is inline code and excluded, as §14.2 states) |
| Consistency | `grep` for the superseded line numbers and the superseded slot claim | none left |
| **Not run, by design** | `pnpm install`, any build, lint or test, `pnpm test:database`, any database or hosted connection | this is a documentation-only change; `docs/agents/task-workflow.md:38` applies. **No test, build, database, hosted or deployment result is claimed** |

### 17.3 What the refresh deliberately did not do

- **B1–B8 remain OPEN.** None of them was answered by a merge. §11.1 is still the
  authoritative matrix and every approver is still named.
- The GYM-72 register still shows D1–D11 OPEN, including D9 for GYM-87, and the GYM-73
  register is still entirely OPEN. A tracker state of `Done` on GYM-72/73/77 is not
  approval of those rows, and nothing here claims otherwise.
- GYM-79 (credential delivery / forced change) and GYM-80 (first site) remain
  undelivered, so the Approve control stays disabled and no provisioning code was
  written.
- No file outside this document was changed by this branch, and no SQL, Auth setting,
  provider setting, token or hosted data was touched.

---

## 18. Decision-packet repair (2026-10-22) — historical

This is a historical preparation record. The repaired options it discusses (for example
origin-scoped principal uniqueness) were superseded by the implemented choice: reuse is
deferred, so the flat write-once principal is in force. See §4.2.

Two contradictions inside this packet were repaired at `develop` `ce02a0f`. **No decision
was taken and no blocker was closed**; B1–B8 are still OPEN and §11.1 is still the
authoritative matrix.

**Identity cardinality contradicted B3.** §4.2's proposed index list said
`UNIQUE (auth_user_id)` on the operation row while B3 (GYM-73 D7) recommends reusing one
verified identity across organizations. Taken literally, the flat index allows one gym per
person for the whole platform, which is the opposite of the recommendation. §4.3a now
separates the three cardinalities (one operation per application, one bound principal per
operation, one *creating* operation per principal), distinguishes **recovery** of an
identity this operation created from **attaching** an unrelated pre-existing one, and lays
out three coherent options with their constraint implications. The recommended shape is
origin-scoped uniqueness (option B, UNAPPROVED) because it preserves the double-create
backstop without forbidding reuse; option A (flat uniqueness, one gym per principal) and
option C (no cross-operation guard) are stated with their real costs. The write-once
`auth_user_id` trigger, immutable `organization_id`, lease/fence and
`reconciliation_required` outcome are unchanged under every option.

**The mail decision was described as one thing.** The packet referenced "GYM-73 D5 (the mail
provider decision)" as if one provider choice covered credential delivery. GYM-73 now
separates **D5a** (the Auth mailer, which can never carry a password) from **D5b** (the
application sender, which is the only channel that can). §7.3 states the split, and H-04's
dependency is on D5b. GYM-78 itself depends on neither: it records an opaque delivery
intent.

**B6 was a capability question and is now answered as far as the repository can answer it.**
The admin API has no email lookup — only `getUserById` and a paginated `listUsers` — so
reconciliation cannot depend on one. What remains is a mechanism choice for the
unknown-outcome case (B6a) plus one environment fact about the deployed duplicate-email
response and secret delivery (B6b). §11.1's B6 row records the evidence.

**Not changed:** every gate, invariant, failure row and test case; the recommendation labels
stay UNAPPROVED; the packet still claims no implementation.

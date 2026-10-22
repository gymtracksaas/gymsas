# GYM-78 — Approval provisioning: implementation decision packet

Status: **preparation complete / implementation blocked.**
This document is a source-backed implementation plan, contract and failure matrix for
GYM-78 ("Sprint 2 — Approval provisions exactly one gym and protected Owner").
**No application behavior, SQL, Auth setting, credential or hosted data changed.**
The Approve control stays disabled. No Auth user is created. No credential is issued.

| Field | Value |
|---|---|
| Issue | [GYM-78](https://linear.app/egawilldoit/issue/GYM-78) |
| Baseline inspected | `ebf4d165660f726ebff0133967719715eeefdd6b` (= `origin/develop`, 2026-10-21; the preparation revision was written at `5904c7cb…` and re-verified at this baseline — see §17) |
| Branch | `docs/78-approval_provisioning_plan` |
| Worktree | `/home/ubuntu/gymsas-gym78` |
| Linked decision registers | [GYM-72 lifecycle design](../architecture/sprint2-organization-onboarding-lifecycle.md) (D1–D11), [GYM-73 temporary-password contract](../security/gym-73-temporary-password-onboarding.md) (D1–D14) |
| Blocking parents | GYM-72, GYM-73, GYM-77 (all tracker-`Done`; the **GYM-72 and GYM-73** decision registers still carry OPEN product/security decisions — GYM-77 has no register of its own) |

A tracker-`Done` state on GYM-72/73/77 is **not** evidence that the decisions in their
registers were approved. Nothing in this document closes a register row.

## 0. Evidence levels, and what this document is not

| Label | Meaning |
|---|---|
| **SOURCE** | Read from the baseline worktree at the cited `path:line`. |
| **DERIVED** | A security/consistency requirement that follows from a cited source rule. Not a product decision. |
| **PROPOSED** | A design proposal for the implementation ticket. **Not approved by anyone.** |
| **OPEN** | A decision that is genuinely unresolved. This document does **not** answer it. |

**This document is not:** an approval of any OPEN decision, a migration, an API contract
that may not be changed, a security review of future SQL, or evidence of delivery. It is
a handoff so a later worker can implement without re-deriving the inventory.

### 0.1 Environment limits of this preparation phase

| Limit | Consequence |
|---|---|
| No `pnpm install`, no build, no lint, no test run | Every "existing test" statement is a **source** claim about what a file asserts, never a "passes" claim. |
| No PostgreSQL connection, no `pnpm test:database` | No real-DB acceptance. The real-PostgreSQL suites below are **later gates**. |
| No hosted Auth, no mail provider, no browser, no Vercel, and **no service or provider network call**. The only network use was `git fetch origin --prune`, to read the remote baseline (§14.2) | No hosted, mail or browser evidence. |
| No credentials read; no `.env` opened | No secret was read, logged or quoted. |
| **Correction to GYM-73 §6.1** | GYM-73 recorded PG17 binaries as absent (`../security/gym-73-temporary-password-onboarding.md:329-336`). On this machine `/usr/lib/postgresql/17/bin` **is present**. That is an environment fact only — no suite was executed, and the suites also need `pnpm install`. |

---

## 1. Verdict and the blocking set

**Preparation is complete; implementation is blocked.** The blocking items are not
cosmetic. Two are product decisions that change what the code must do, two are
architecture decisions that change the schema or the module boundary, one is a
security-control decision, one is a route-convention confirmation, one is a derived-value
decision, and **one is a capability that does not exist in this repository at all**.

### 1.1 Decisions that block GYM-78 code

**This table is the summary; §11.1 is the authoritative matrix** (question, confirmed
rule, open choice, recommended minimal option, approver, downstream impact).

| # | Decision | Register | Question | Approver |
|---|---|---|---|---|
| B1 | Operation-ledger shape | GYM-72 **D1** | What persistence shape holds the provisioning attempt, its stage, the reserved ids, the lease and the fence? | Architecture / security reviewer |
| B2 | Existing-email collision | GYM-73 **D6** | What happens when the submitted email already has a verified Auth principal? | Product owner + security |
| B3 | Shared identity across gyms | GYM-73 **D7** | May an approval attach a membership to an identity that already exists (and may it touch its credential)? | Product owner + security |
| B4 | Provisioning hold | GYM-72 **D8** | How is an in-flight attempt stopped, given `suspend` only accepts an `active` organization? | Product owner + architecture/security |
| B5 | Route convention | GYM-72 **D11** | Confirm that the approval commands extend the existing unversioned `/admin/applications` family. | Architecture reviewer |
| B6 | Auth-administration capability | *(no register row — §1.2)* | Does the provider expose an admin principal lookup and creation the API can use, and can the outcome be reconciled after a crash? | Architecture / security reviewer + the environment owner |
| B7 | Auth-admin adapter transport | GYM-73 **D8** | Raw `fetch` to `/auth/v1/admin/users`, or an SDK dependency in the API? | Architecture reviewer |
| B8 | Organization slug derivation | *(no register row — §11.3)* | How is the globally unique `app.organizations.slug` derived from the free-text submitted `gym_name`? | Product owner + architecture reviewer |

**B7 in one line:** the *shape* of the adapter is already specified by GYM-73 §2/§2.1, but
the **transport** is still open and GYM-78's own change list contains the adapter module
(§12.2). It therefore blocks **the adapter module's implementation**, not the operation
ledger, the SQL design or the API contract. §7.2 item 7 carries the recommended minimal
option.

### 1.2 One non-decision blocker (an unverified capability)
**B6 — the API has no Auth-administration capability at all.** `apps/api/package.json`
declares **no** `@supabase/*` dependency (dependencies are `@nestjs/*`, `drizzle-orm`,
`jose`, `postgres`, `reflect-metadata`, `rxjs`), and the only Auth **user-management**
call in the API is `GET {SUPABASE_URL}/auth/v1/user` against the **caller's own** bearer
token (`apps/api/src/owner-invitations/current-auth-account.service.ts:30-39`); the only
other Auth traffic is the JWKS fetch the JWT verifier performs
(`apps/api/src/auth/supabase-jwt.service.ts:7`, `:17-20`). There is no `createUser`, no
admin principal lookup, and no way to reconcile an unknown Auth outcome.

Consequences: **B2 (email-collision detection) and the "unknown Auth outcome" recovery
row in §5 are not executable as written today.** GYM-73 §1 enumerates the
`@supabase/auth-js` admin surface and records no "find user by email" capability
(`../security/gym-73-temporary-password-onboarding.md:38-48`). This needs either a
provider-capability answer or a reviewed alternative (for example a server-owned
correlation tag written at create time and reconciled through the admin API). **It is
not covered by any register row and should be added to GYM-72's register.**

### 1.3 Explicitly *not* blocking GYM-78 code

**§1 is the summary; §11 is the authoritative decision matrix.** Where the two differ in
wording, §11 governs.

GYM-72 **D2** (activation actor), **D3** (first-site fields), **D6** (provisioning and
suspended reads), **D7** (rejection reversal) and **D9** (legacy invitation cutover) do
**not** block GYM-78's code; §11.2 gives each one's exact blocked set.

**D4** (business duplicates) and **D5** (wording/scheduling) were **answered by the product
owner on 2026-10-19** in the GYM-76 thread and recorded in `../demo-requests.md:18-24`;
GYM-72's register still shows them OPEN because that document was deliberately left
unchanged. Its D4 row still lists GYM-78 among the blocked tickets and names a "product
owner **with security review**" approver set, and its D5 row lists GYM-76/88 — so the
narrowing in §11.2 is a **proposal for that conversation, not a decision**, and the GYM-76
issue thread, not `docs/demo-requests.md` prose, is the authority for it.

GYM-73 **D1–D4, D5a, D5b, D9–D12, D14** are GYM-79/80 territory. **D13** (password generation)
blocks GYM-78 only under the option "GYM-78 issues the temporary password", which §7.3
recommends against.

---

## 2. Source inventory (API / SQL / Auth)

Every row cites the baseline SHA. "Reuse verdict" states how an approval command may use
the component — as-is, after refactoring, or not at all.

### 2.1 Admin application review boundary (GYM-77)

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/admin-applications/admin-applications.controller.ts` | `AdminApplicationsController` `:37-63` | `@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)` `:35`; `@Controller('admin/applications')` `:36` (unversioned). Routes `GET /` `:40-48`, `GET /:id` `:50-53`, `POST /:id/reject` `:55-63`. | **Extend the same route family.** The new routes live in a **NEW** `admin-approval` controller in the new module (§12.2) — a **second controller class, not a second route family**: the paths stay under `/admin/applications`, and no existing route moves or is renamed. |
| `apps/api/src/admin-applications/admin-applications.service.ts` | `applicationProjection` `:26-38`; `list` `:99-127`; `get` `:129-141`; `reject` `:153-209` | Explicit projection naming every returned column `:26-38`; technical receipt columns are never projected `:18-24`. Eligibility re-read **inside** the write transaction `:161-163`. One conditional UPDATE `:165-181`; on no row, re-read and 404 / "no longer pending" / "stale version" `:183-193`; audit in the same transaction `:195-205`. | `list` / `get` reusable as-is. **`reject`'s single-UPDATE shape is not reusable for approval** (§4.4). `applicationProjection` reusable, but the provisioning state needs its **own** projection: the web normalizer silently drops unknown keys (`apps/web/src/lib/api/admin.ts:437-472`). |
| `apps/api/src/admin-applications/admin-applications.validation.ts` | `ADMIN_APPLICATION_STATUSES` `:17`; `adminApplicationStatusFilter` `:49-60`; `adminApplicationPagination` `:62-82`; `adminApplicationId` `:84-89`; `adminDecisionVersion` `:99-108`; `adminRejectBody` `:118-131` | `adminRejectBody` accepts **exactly one** key and rejects every other key `:126-129`. `adminDecisionVersion` accepts a nonnegative safe integer only `:100-107`. | **Reuse the rule, do not fork it.** PROPOSED sibling `adminApproveBody` delegating to the same `adminDecisionVersion`. The new validator lives in the **new** `apps/api/src/admin-approval/` module (§12.2), so the existing `admin-applications` package is not extended. |
| `apps/api/src/admin-applications/admin-applications.module.ts` | `AdminApplicationsModule` `:9-13` | Imports `AuthModule`, `PlatformAdminModule`, `AdminProvisioningModule`; provides `AdminApplicationsService`. | Reuse. Register the new orchestrator provider in the **new sibling module** `apps/api/src/admin-approval/admin-approval.module.ts` (§12.2), so the `admin-applications` package stays UNCHANGED. |

### 2.2 Admin provisioning, lifecycle, invitations

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/admin-provisioning/admin-provisioning.service.ts` | `createOrganization` `:139-183`; `createSite` `:248-273` | Requires `name` **and** `slug` `:140-145`; slug pattern `:146-150`; `23505` → `ConflictException('Organization slug already exists')` `:179-181`; insert + audit in one `withIdentityWrite` `:157-177`. Defaults: currency `MAD`, timezone `Africa/Casablanca`, status `provisioning` (`apps/api/src/database/schema/organizations.schema.ts:11-18`). | **`createOrganization` is not callable** from the approval path — it opens its own transaction `:157` and cannot share one with the Owner insert. It also derives the organization id from the column default (`organizations.schema.ts:6`) and never sets `status`, so it cannot satisfy the reserved-id design even after refactoring. Its validation helpers (`:66-104`) are reusable. **`createSite` is forbidden** for GYM-78 (zero sites). |
| `apps/api/src/admin-provisioning/organization-write-lock.ts` | `acquireOrganizationMutex` `:7-14`; `lockOrganizationForAdminWrite` `:16-27` | Advisory, transaction-scoped `pg_advisory_xact_lock(hashtextextended(uuid::text, 230026))` `:11-13`, keyed on the organization id. `lockOrganizationForAdminWrite` = mutex **plus** `FOR UPDATE` on `app.organizations` `:20-26`. | **Reuse `acquireOrganizationMutex` on the caller's `tx`.** Do **not** use `lockOrganizationForAdminWrite` before the organization row exists — it returns `undefined` and the caller would answer 404. |
| `apps/api/src/admin-provisioning/admin-audit.service.ts` | `AdminAuditService.record` `:22-31`; `resourceType` union `:9-15` | Inserts `private.audit_events` on the supplied `tx`, `metadata` stored **verbatim** `:29`. | Reuse `record`. The `resourceType` union is a **closed TypeScript union** — an approval event needs a new member. That is one of the shared files (§10.4): this one, plus the schema barrel `apps/api/src/database/schema/index.ts`, which §12.2 also lists as an EDIT. |
| `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts` | `activate` `:65-95`; `suspend` `:97-121`; `countReadiness` `:123-138` | Readiness = `siteCount >= 1 AND activeOwnerCount = 1` `:74-77`. `activate` accepts `provisioning`/`suspended` `:70-71`; `suspend` accepts `active` only `:102-103`. | **Not called by GYM-78.** It is the *proof* that the zero-site organization stays non-operational: `activate` throws `ConflictException('Organization requires at least one site')` `:74-75`. |
| `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts` | `accept` `:132-233` | Identity + token digest `:133-134` → `withIdentityWrite` `:137` → read invitation `:139-147` → **org mutex** `:152` → `FOR UPDATE` `:153-157` → role/email match `:159-164` → scope GUC `:166` → org must be `provisioning` `:168-175` → **one-active-Owner check** `:177-188` → `INSERT INTO app.staff_memberships (organization_id, auth_user_id, role) … 'owner'` `:191-195` → consume `:198-210` → audit `:212-219`; `23505` → `invalidInvitation()` `:227-232`. | The **shape** is what approval needs; the method itself is bound to a token and the recipient's own bearer token. The one-active-Owner read `:177-188` and the mutex `:152` are reusable. |
| `apps/api/src/owner-invitations/current-auth-account.service.ts` | `getCurrentAccount` `:15-81` | Reads `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY` `:22-23`; `GET {SUPABASE_URL}/auth/v1/user` with the **caller's** bearer `:30-39`; 5 s timeout `:38`; asserts the returned id equals the expected id `:54`; returns `{id,email,confirmed}` `:56-71`; fails closed `503 AUTH_UNAVAILABLE` `:74-80`. | **Not an admin adapter** (§7). Its *shape* (raw `fetch` to `/auth/v1`, `ConfigService` read, fail-closed 503) is the pattern a future admin adapter should mirror. |
| `apps/api/src/owner-invitations/owner-invitations.service.ts` | `issueOrReplace` `:113-208`; `revoke` `:210-248` | Mutex `:131`; org must be `provisioning` `:137-139`; no active Owner `:144-155`; insert `:170-188`; audit `:190-198`; TTL 72 h `:16`. | Not reusable for approval — GYM-78 issues **no** invitation. The mutex and the "no active Owner" precondition are reusable. |

### 2.3 Identity, authorization, database

| File | Symbol / lines | What it does today | Reuse verdict |
|---|---|---|---|
| `apps/api/src/platform-admin/platform-admin.guard.ts` | `canActivate` `:21-39` | No identity → 401 `:26-28`; live eligibility read inside `withIdentity` `:30-33`; not eligible → 403 `:34-36`. | **Reuse unchanged.** |
| `apps/api/src/platform-admin/platform-admin.service.ts` | `isEligible` `:8-22` | `SELECT EXISTS (… FROM private.platform_admins WHERE auth_user_id = $1 AND revoked_at IS NULL)` `:12-19`. | **Reuse unchanged**, re-read on the `tx` inside the claim transaction exactly as reject does (`admin-applications.service.ts:161`). |
| `apps/api/src/auth/supabase-jwt.service.ts` | `verify` `:43-88` | JWKS `:17-20`; issuer `${SUPABASE_URL}/auth/v1` `:22-24`; `jwtVerify` with issuer + `audience='authenticated'` `:63-67`; `sub` required `:72-74`; `payload.role` must be `'authenticated'` `:76-78` (a service-role token can never satisfy a user check). | **Reuse unchanged.** The approval path never reads identity from a body. |
| `apps/api/src/auth/supabase-jwt.guard.ts` | `canActivate` `:26-50` | Missing/invalid bearer → 401 `:36-38`, `:40-48`. | **Reuse unchanged.** |
| `apps/api/src/database/database.service.ts` | `withIdentity` `:79-92`; `withIdentityWrite` `:96-106`; `withAnonymousWrite` `:116-124` | Both protected helpers bind `gymtrack.auth_user_id` transaction-locally (`:85-87`, `:100-102`); commit/rollback clears it. `withAnonymousWrite` deliberately binds **no** identity. | **Reuse `withIdentityWrite` for claim and finalize.** Never `database.db` outside the callback; never `SET LOCAL ROLE`; never `request.jwt.claims` (`apps/api/AGENTS.md:14`). Note `max:1` `:45` — the API process holds one session, so an approval must not fan out connections. |
| `apps/api/src/database/schema/demo-requests.schema.ts` | `demoRequests` `:13-27`; `demoRequestRateLimits` `:29-34`; `demoRequestReceipts` `:45-49` | Drizzle mapping of the three GYM-76 private tables; the file states the mappings "are not a second migration history" `:9-10`. | Reuse `demoRequests`. **PROPOSED** a new `apps/api/src/database/schema/provisioning-operations.schema.ts`. |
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

### 3.3 The Owner INSERT the approval path needs

**PROPOSED:** a new narrow policy `approved_request_owner_insert` on
`app.staff_memberships`, `FOR INSERT TO gymtrack_runtime`, whose `WITH CHECK` proves:

- `role = 'owner' AND revoked_at IS NULL`;
- `auth_user_id` equals the operation row's recorded principal id — the id returned by the
  provider — and that id must already be non-null on the operation row at insert time.
  **Without this clause the runtime could attach any `auth.users` id as the protected
  Owner**, including the approving Admin's own id or a pre-existing multi-gym identity.
  The database cannot prove the id came from the provider, so this clause is the **only**
  server-side anchor against an email-match attach;
- the inserted `organization_id` equals the reserved organization of the operation named
  by a transaction-local scope (for example `gymtrack.provisioning_operation_id`), and that
  operation is in the expected stage and is **not held**;
- that operation's `application_id` is an application with `status = 'approved'`;
- the organization exists and is `provisioning` (mirroring
  `admin_staff_invitations_insert`, `20261002181000:27-30`).

**PROPOSED constraints on that policy:**

- it must **not** sub-query `app.staff_memberships` to test "no active Owner" — that
  self-reference causes the documented infinite-recursion failure
  (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:8-15`). The one-Owner
  guarantee comes from the **partial unique index**, which is not an RLS predicate and
  cannot recurse;
- it needs **no new column grant** — `GRANT INSERT (organization_id, auth_user_id, role)`
  already exists (`20261002182000:93`);
- the existing trigger `require_provisioning_owner_organization` stays in force and is
  *helpful*: it verifies `provisioning` at the moment of the insert and closes the
  "approved, then somebody activated it" race.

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

## 4. PROPOSED approval contract and the durable linkage

> Everything in §4 is **PROPOSED** and unapproved. Route names, response shapes and
> status codes are proposals for the implementation ticket.

### 4.1 The durable chain that does not exist today

```
application (private.demo_requests.id)
  └─> provisioning operation (1:1, fenced, staged)
        ├─> reserved organization id (app.organizations.id)
        ├─> Auth principal id (auth.users.id)
        ├─> protected Owner membership (app.staff_memberships.id)
        └─> credential-delivery handoff intent (GYM-79 / GYM-73)
```

`private.demo_requests` holds the single authoritative application record
(`supabase/migrations/20261019170000_demo_request_receipts.sql:3-4`). `app.organizations`
has no application or operation reference
(`apps/api/src/database/schema/organizations.schema.ts:5-25`) and neither does
`app.staff_memberships` (`apps/api/src/database/schema/staff-memberships.schema.ts:29-85`).

**`private.demo_request_receipts` is explicitly NOT a provisioning-operation receipt.**
It holds `idempotency_key_hash`, `request_fingerprint` and `created_at` only
(`apps/api/src/database/schema/demo-requests.schema.ts:45-49`), carries no applicant field
and no decision state (`20261019170000:4-8`), is keyed by the **client** idempotency key
and is readable only by the anonymous public path through its own transaction-local key
(`20261019170000:61-66`), is written by the anonymous public path
(`apps/api/src/demo-requests/demo-requests.service.ts:114-119`), has no lifecycle
(stage/attempt/fence/ids), and its two columns are the entire runtime grant
(`20261019170000:46-49`). It is a *submission* receipt, not an operation ledger.

### 4.2 PROPOSED forward SQL (change list only — no DDL body)

One new forward migration. Column names illustrative. **No DDL may be written until §1.1
is closed.**

1. **NEW private table `private.provisioning_operations`** (in `private`, like every other
   non-business record; `private` has `USAGE` only for `gymtrack_runtime` and `CREATE`
   revoked, `20261002114404:15-17`; the table is created by the **migration owner**, and
   `gymtrack_runtime` must not own it — `docs/agents/database-security.md:7`).
   - `id uuid PRIMARY KEY` — the stable operation id. **No database default:** the API
     supplies the deterministic value (a stable function of the approved application id,
     §4.3 row 5), so `id` is in the INSERT grant (§4.2's grant list below).
   - `application_id uuid NOT NULL REFERENCES private.demo_requests(id)` — **unique**.
   - `claimed_decision_version integer NOT NULL` — the decision version this operation
     claimed. It makes the replay rule decidable (§4.4) and keeps the operation row and
     the audit in agreement about which version produced the approval.
   - `organization_id uuid` — the **reserved** organization id, reserved before the org row
     exists.
   - `auth_user_id uuid` — the provider principal id, null until the external call returns
     **and is persisted** (§4.4 step 3).
   - `membership_id uuid` — the Owner membership id, set at finalize.
   - `status text NOT NULL` — PROPOSED: `claimed | auth_pending | finalized | failed |
     reconciliation_required | held`. **`failed` vs `reconciliation_required`:** `failed`
     denotes a failure whose **outcome is known** — the operation stopped at a known
     stage and nothing is ambiguous (for example the finalize rolled back because the
     reserved organization id or the organization slug collided, §5.3 rows 17 and 18).
     `reconciliation_required` denotes an outcome that **cannot be determined** — the
     provider may or may not have acted (§5.3 rows 4 and 16). A `failed` operation may be
     resumed from its recorded stage **when the principal id is recorded (or `attempt = 0`);
     a `failed` row with no recorded principal id and `attempt >= 1` is escalated to
     `reconciliation_required` by the retry** (§4.4's decision table). A
     `reconciliation_required` operation may **not** be resumed until B6 answers whether
     the provider can be reconciled.
   - `stage text NOT NULL` — PROPOSED: `claimed | principal_created | finalized |
     organization_created | owner_created`. The last two are **recovery-only** states:
     under the recommended single-transaction finalize (§4.4) they can never be
     persisted, but a reconciler that finds an organization committed without an Owner
     under a split implementation must be able to name the state it is recovering from.
     The vocabulary therefore **permits** them; the semantics forbid reaching them in the
     normal flow, and the response contract exposes the full persisted vocabulary (§4.4).
   - `attempt integer NOT NULL DEFAULT 0`; `fence integer NOT NULL DEFAULT 0`;
     `lease_expires_at timestamptz`; `held_at timestamptz`; `failure_code text` (a safe
     fixed code, never a provider message); `created_at timestamptz NOT NULL DEFAULT now()`,
     `updated_at timestamptz NOT NULL DEFAULT now()`.
     **Both counters start at `0`**, because the claim takes **no** lease (§4.4 step 1)
     and the lease acquisition is what increments them (§4.3 row 6). A `DEFAULT 1` would
     make a never-leased operation read as "a lease was already taken", which is exactly
     the state the lease/attempt decision table uses to decide that the provider **may**
     have run (§4.4).
   - **Credential-delivery handoff intent** (GYM-72 §G assigns this to GYM-78:
     "durable credential handoff intent",
     `../architecture/sprint2-organization-onboarding-lifecycle.md:356`). PROPOSED: the
     intent **rides on the operation row** rather than a second relation, as columns
     `credential_intent_status text` (PROPOSED
     `not_started | pending | issued | superseded`),
     `credential_intent_generation integer NOT NULL DEFAULT 1` and
     `credential_intent_at timestamptz`. `not_started` is the **initial** state written
     by §4.4 step 3; `pending` is written by the C5 transition (§5.2); `issued` and
     `superseded` belong to GYM-79's delivery and rotation. It holds **no plaintext** and
     no secret — only a generation and a state, mirroring GYM-73 §4.1's rotation model
     (`../security/gym-73-temporary-password-onboarding.md:243-247`). A separate
     `private.credential_gate` table belongs to GYM-79, not GYM-78.
   - PROPOSED columns and pair checks: `identity_origin text NULL` with
     `CHECK (identity_origin IN ('created','attached'))`, and
     `CHECK ((auth_user_id IS NULL) = (identity_origin IS NULL))` — the principal id and
     its origin are **both** null or **both** non-null, so neither can be set alone in
     either direction, and the §4.3a index predicate cannot be populated without a bound
     principal.
   - PROPOSED checks on the status/stage vocabularies, **`fence >= 0`, `attempt >= 0`**,
     and — **satisfiable** — "an `auth_user_id` **and** an `identity_origin` exist when
     `status IN ('auth_pending', 'finalized')`" (the pair is written together). The weaker "an `auth_user_id` exists once the operation leaves
     `claimed`" would be **unsatisfiable**: an unknown Auth outcome (§5.3 row 4) ends in
     `reconciliation_required` **without** a recorded principal id, and a revoked
     approving Admin (§5.3 row 16) ends there too — **with or without** a recorded id,
     depending on whether the persist step committed first. That is why the check is
     written against `auth_pending`/`finalized` and not against "left `claimed`".
   - PROPOSED unique indexes: `UNIQUE (application_id)`, `UNIQUE (organization_id)`, and the
     **origin-scoped** principal index of §4.3a — **not** a flat `UNIQUE (auth_user_id)`.
     A flat uniqueness rule on the principal column contradicts B3's identity reuse across
     organizations: it would allow one gym per person for the whole platform. §4.3a states
     the cardinalities, what each one is for, and the options.
   - PROPOSED `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, narrow column
     grants, `REVOKE ALL … FROM PUBLIC, anon, authenticated, service_role`, and one narrow
     Admin-scoped policy keyed on the transaction-local `gymtrack.auth_user_id` and the
     operation id.
   - **PROPOSED column grants — the anchor must be writable once and then immutable.**
     The runtime's INSERT covers only the columns the API owns at creation time
     (`id`, `application_id`, `claimed_decision_version`, `organization_id`, `status`,
     `stage`, `fence`, `attempt`, `lease_expires_at`, `created_at`). Its UPDATE is
     **column-scoped and narrow**:
     `UPDATE (status, stage, fence, attempt, lease_expires_at, held_at, failure_code,
     membership_id, auth_user_id, identity_origin, credential_intent_status,
     credential_intent_generation, credential_intent_at, updated_at)`.
     `identity_origin` is in the UPDATE grant — not the INSERT grant — because the
     operation row is created before anybody knows whether the approved applicant has a
     principal; it is written by the same step that binds `auth_user_id` (§4.4 step 3).
     `updated_at` is in the UPDATE grant because the response exposes
     `provisioning.updatedAt` (§4.4) and the client normalizer requires it (§8.3);
     `created_at` is INSERT-only and defaults to `now()`.
     There is **no table-level UPDATE** and **no DELETE** for `gymtrack_runtime` on this
     table — a DELETE would destroy the persisted principal id that the §5.3 rows 3 and 4
     recovery depends on, and the repository's own pattern is an explicit
     `REVOKE UPDATE, DELETE` (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:290-291`).
     **`organization_id`, `application_id` and `claimed_decision_version` are NOT in the
     UPDATE grant at all** — they are INSERT-only and are the server-written anchor the
     new Owner-INSERT policy keys on. If the runtime could rewrite them, a scope-setting
     caller could repoint the anchor and then insert an Owner for a chosen principal or
     organization.
     **`auth_user_id` is granted, but only as a write-once column.** The principal id is
     written by exactly one step (§4.4 step 3), and the write must be **once**: from
     `NULL` to a non-null provider id, never from one id to another. **PROPOSED
     enforcement, in the same migration:** a `BEFORE UPDATE` trigger on
     `private.provisioning_operations` that raises when `NEW.auth_user_id IS DISTINCT FROM
     OLD.auth_user_id AND OLD.auth_user_id IS NOT NULL`, plus a check that the new value
     is non-null whenever it changes. That keeps the id inside the runtime's reach
     (so the persist step can write it) while making it **immutable after the first
     write** — which is the concrete form of the "the scope setting is not a proof" rule
     (§3.4). The same shape applies to `organization_id`: immutable after INSERT.

     **`identity_origin` is part of the same anchor, and the §4.3a index depends on it.**
     A partial index `WHERE identity_origin = 'created'` that the runtime could rewrite,
     leave null or flip after the fact would not be a backstop at all. The same trigger
     therefore also enforces: (a) `identity_origin ∈ ('created','attached')` via a CHECK;
     (b) the pair moves **only together** — the first bind must set both in the same
     statement, and neither column may be set without the other in either direction;
     (c) once the pair is non-null, **neither** column may change — it is written once.
     The paired CHECK above is the declarative form; the trigger closes the window between
     two statements of the same transaction. `identity_origin = 'created'` is the only value that may coexist with
     a `createUser` call, so a row cannot be reclassified from `created` to `attached`
     (or back) to escape or abuse the index. §4.3a states why the discriminator exists and
     which option needs it.
2. **NEW narrow policy** `approved_request_owner_insert` on `app.staff_memberships`
   (§3.3). No new column grant.
3. **No change** to `app.sites`, `app.site_assignments`, `private.staff_invitations`,
   `private.audit_events`, `private.platform_admins`, the `demo_requests` column grants, or
   the `demo_requests` constraints. The decision already has a column-scoped UPDATE grant
   (`20261019140000:15-16`) and a live-Admin UPDATE policy (`:34-51`).

### 4.3 The minimal uniqueness / constraint set

| # | Requirement | PROPOSED mechanism |
|---|---|---|
| 1 | Exactly one operation per application | `UNIQUE (application_id)` on the operation row |
| 2 | At most one organization per approved application | `UNIQUE (organization_id)` on the operation row + the 1:1 application link |
| 3 | At most one protected Owner per organization | **Existing** partial unique index `staff_memberships_single_active_owner_uidx` — do **not** add a second mechanism |
| 4 | **One bound principal per operation** — see §4.3a | The operation row carries at most one `auth_user_id` (a scalar column, written once by the trigger in §4.2) + the `auth.users` FK carried by the membership. Uniqueness of that column **across operations** is a separate requirement and is **not** free-standing: §4.3a states it and gives the options. **Divergence from GYM-73 §4.3** (`../security/gym-73-temporary-password-onboarding.md:273`): GYM-73 specifies `operation_id` as a function of (approved application id, **operation version**); this plan uses the application id alone and carries the version as the operation row's `fence`/`attempt` plus `claimed_decision_version`. The reason is that one application gets **one** operation (row 1), so a per-version operation id would imply a second operation. This divergence belongs to **B1** |
| 5 | Idempotent retry on a stable operation id | `operation_id` = stable function of the approved application id. **An operation row that exists means the decision was committed by that operation**, so the request is a **replay**: the recorded outcome is returned and no second decision is made (§4.4). The submitted version is **not** the discriminator |
| 6 | A stale worker cannot finalize **or** create a second principal | A **lease**, not a bare counter. **Acquiring** the lease is one conditional update: `UPDATE private.provisioning_operations SET fence = fence + 1, attempt = attempt + 1, lease_expires_at = now() + <ttl> WHERE id = $id AND fence = $seen_fence AND (lease_expires_at IS NULL OR lease_expires_at <= now())`. **0 rows ⇒ the caller does not hold the lease and must abort without writing.** The returned `fence` is that worker's token, and **every** later write by that worker is conditioned on `WHERE id = $id AND fence = $my_fence` (0 rows ⇒ abort without writing). The `lease_expires_at` condition is what stops a worker that *reads* the current fence later — a client retry 30 s after a request that is still inside the provider call — from stealing a live lease and issuing a second `createUser`. **PROPOSED semantics of the two counters:** `attempt` counts **lease acquisitions** (so `attempt = 0` means the provider has provably never been called, because the provider call only happens after an acquisition), and `fence` is the monotonic token the worker's later writes are conditioned on. This is the "leased claim with fencing version" GYM-72 §E requires (`../architecture/sprint2-organization-onboarding-lifecycle.md:284`) and the "durable attempt row with lease + `generation` fence" GYM-73 §4.4 requires (`../security/gym-73-temporary-password-onboarding.md:289`) |
| 7 | Organization identity uniqueness | `app.organizations.slug` is globally unique (`:8`). **PROPOSED:** a deterministic server-side derivation from the submitted `gym_name` that includes a stable discriminator. See §11.3 — this is a gap in the GYM-72 register |

### 4.3a Identity cardinality — three different claims this design must not conflate

B3 (GYM-73 D7) recommends **reusing one verified identity across organizations**: one person
can be the Owner of two gyms with one Auth principal. A flat `UNIQUE (auth_user_id)` on the
operation row would forbid exactly that, because the second gym's operation would try to
record the same principal id. The three cardinalities are separate, and only the first two
are unconditional:

| # | Claim | Scope | Mechanism | Removed only by |
|---|---|---|---|---|
| 1 | **One operation per application** | one application | `UNIQUE (application_id)` | a decision to allow re-decision/re-open, which this plan does not propose |
| 2 | **One bound principal per operation** | one operation row | a single nullable `auth_user_id` column + the write-once trigger of §4.2 (`NEW.auth_user_id` may go NULL → id, never id → other id) | nothing — this is the anchor that makes recovery meaningful |
| 3 | **One *creating* operation per principal** | the whole platform | **origin-scoped** partial unique index: `UNIQUE (auth_user_id) WHERE identity_origin = 'created' AND auth_user_id IS NOT NULL` | a decision that the same principal may be *created* twice, which the provider's email uniqueness forbids anyway |

Claim 3 is the one that was previously written as a flat `UNIQUE (auth_user_id)`. It is the
right backstop for a **double create**, and the wrong constraint for a **second gym**.

**The two identity events that must never be confused**

| Event | What it means | Who may do it | Mechanism | Failure it must not become |
|---|---|---|---|---|
| **Recovery of an identity this operation created** | the operation called `createUser`, the provider succeeded, and the id was (or was not) persisted before a crash | only the same operation, under its lease | the recorded `auth_user_id` is re-used; the write-once trigger makes it unchangeable, and the lease/fence of §4.3 row 6 stops a second worker from issuing a second `createUser`. If the id was **not** persisted, the outcome is unknown and the operation goes to `reconciliation_required` (§5.3 row 4) — it never guesses | a second principal for the same applicant, or attaching an identity the operation did not create |
| **Attaching an unrelated pre-existing identity** | the submitted email already has a verified Auth user that **this operation did not create** | nobody, under B2's fail-closed recommendation | refused before any write; the operation lands in `failed` or `reconciliation_required` per B2 | account takeover from a public Book-a-Demo field |

The distinction is **provenance**, not email equality: recovery is authorised by the
operation's own recorded creation, and attachment is not authorised by an email match at
all. That is why claim 3 is scoped to `identity_origin = 'created'` and why the collision
check of B2 is not a substitute for it.

**Options, with their constraint implications.** This is a **technical shape** decision that
belongs to **B1**, and it is constrained by **B3**; neither is answered here.

| Option | Shape | What it preserves | What it costs | Compatible with B3 reuse? |
|---|---|---|---|---|
| **A — one gym per principal** | flat `UNIQUE (auth_user_id)` (the previous wording) | the strongest possible "one create per principal" backstop, with no new column | a person can own exactly one gym through approval, forever; a second application from the same email must be refused out of band. It **contradicts** B3's recommendation and GYM-73 §5.2's multi-gym case | **No** |
| **B — origin-scoped uniqueness** *(recommended, UNAPPROVED)* | `identity_origin ∈ ('created','attached')`; `UNIQUE (auth_user_id) WHERE identity_origin = 'created'`; claim 2 unchanged | claim 1, claim 2, the write-once anchor, and the double-create backstop; permits many operations to *reference* one principal once B3 permits attachment | one extra column and one extra state to audit; the attach path must be explicitly authorised by B3 and must never be inferred from an email match | **Yes**, once B3 chooses attachment |
| **C — no cross-operation uniqueness** | plain nullable column, no partial index | claims 1 and 2 only | loses the only database-level guard against two operations recording the same *newly created* principal; a crash-recovery bug could then produce two operation rows that both believe they own the binding, making "which operation created this identity" ambiguous | Yes, but with a weaker recovery story |

Under **A** and **B** alike, the following stay exactly as §4.2/§4.3 specify: the write-once
`auth_user_id` trigger, the immutable `organization_id`, the lease + fence with
`attempt`/`lease_expires_at` semantics, the `reconciliation_required` outcome for unknown
Auth results, and the reserved-organization-id ordering. **No option removes a security
invariant**; A and B differ only in whether the *cross-operation* create guard is flat or
origin-scoped.

**PROPOSED:** the reserved `organization_id` is written on the operation row **before** the
org row exists, and the `app.organizations` INSERT uses that exact id (not a database
default), so the link is deterministic and a retry reuses the same id.

### 4.4 PROPOSED approval API contract

**Route family — extend the existing unversioned `/admin/applications` boundary.**

| Purpose | PROPOSED method + path |
|---|---|
| Approve | `POST /admin/applications/:id/approve` |
| Read approval / provisioning progress | `GET /admin/applications/:id/provisioning` |
| Retry / resume the same operation | `POST /admin/applications/:id/provisioning/retry` |

- The family is already `@Controller('admin/applications')`
  (`apps/api/src/admin-applications/admin-applications.controller.ts:36`) and the web
  constant is `ADMIN_APPLICATIONS_PATH = "/admin/applications"`
  (`apps/web/src/lib/api/admin.ts:618`). There is **no global prefix** in the API
  (`apps/api/src/main.ts` has no `setGlobalPrefix`).
- `apps/api/AGENTS.md:9`: "New application routes omit `/v1`". The legacy
  `/v1/admin/organizations` family is preserved untouched.
- **No `/v1` alias** — one command, one path; the repository has no route table, no Admin
  OpenAPI and no shared contract package to keep an alias in lock-step.
- GYM-72 **D11** framed the convention as open. For *this* family the convention is
  already settled by an implemented boundary, so B5 reduces to a confirmation.

**Request body — exactly one key.**

```ts
// PROPOSED — apps/api/src/admin-approval/admin-approval.validation.ts
export function adminApproveBody(body: unknown): { decisionVersion: number } {
  if (body === undefined || body === null) throw new BadRequestException('Missing decisionVersion');
  if (typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid request body');
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'decisionVersion') throw new BadRequestException('Invalid request body');
  return { decisionVersion: adminDecisionVersion(record['decisionVersion']) };
}
```

**Fields that are never accepted from the browser:** organization id (entitlement claim —
`AGENTS.md:45`; the id is reserved by the server), user id (identity comes from the
verified token only, `apps/api/AGENTS.md:13`), role (server-owned; the grant allows the
column but the value must be `'owner'`), status (closed 3-value set with a `provisioning`
default), email / owner identity (the submitted email is a public unauthenticated field,
`supabase/migrations/20261019130000_demo_requests.sql:2-6`), site fields (GYM-78 creates
zero sites), name/slug/currency/timezone (derived server-side), and any provisioning stage
or operation id (server-owned progress; the client may only read it).

**PROPOSED response shape** (approve and provisioning read share it):

```jsonc
{
  "application": {
    "id": "<uuid>", "fullName": "...", "email": "...", "phone": "...", "gymName": "...",
    "status": "approved", "decisionVersion": 1,
    "submittedAt": "...", "updatedAt": "...", "decidedAt": "...", "decidedByAuthUserId": "<uuid>"
  },
  "provisioning": {
    "operationId": "<uuid>",
    "status": "claimed | auth_pending | finalized | failed | reconciliation_required | held",
    "stage": "claimed | principal_created | finalized | organization_created | owner_created",
    "attempt": 1, "fence": 1,
    "leaseExpiresAt": "<iso timestamp> | null",
    "organizationId": "<uuid>",
    "ownerCreated": false,
    "siteCount": 0,
    "failureCode": null,
    "updatedAt": "..."
  }
}
```

**Deliberately absent:** no credential, token or plaintext password
(`../security/gym-73-temporary-password-onboarding.md:122-127`); no applicant PII dump
beyond the four fields the Admin queue already exposes; **no Auth principal id and no
membership id** (the Admin needs to know *whether* the Owner exists, not the row ids —
those belong in the audit event); no provider error body or SQL text
(`apps/api/AGENTS.md:22`).

**PROPOSED status matrix — the approve route and the retry route are different surfaces.**

| Route | Outcome | Status | Source of the meaning | Body |
|---|---|---|---|---|
| approve | Invalid id / body / decision version | **400** | `adminApplicationId` `:84-89`, `adminDecisionVersion` `:99-108`, `adminRejectBody` `:118-131` | Nest default; fixed message, no echoed input |
| all three | Unauthenticated | **401** | `SupabaseJwtGuard` `:36-38`, `:40-48` | Nest default; never the token |
| all three | Ineligible or revoked Admin | **403** | `PlatformAdminGuard` `:34-36` and the in-transaction re-check `admin-applications.service.ts:161-163` | Fixed message; no hint about existence |
| all three | Genuinely missing application | **404** | `NotFoundException('Application not found')`, only after the row is proven absent `:138`, `:188` | Fixed message |
| approve | The application was decided by a **different** path (no operation row, conditional UPDATE matched nothing) | **409** | `ConflictException` `:190`, `:192` | Fixed message + a sanitized code (§9.3): `APPLICATION_DECISION_STALE` or `APPLICATION_ALREADY_DECIDED` |
| approve | The application **was** decided by this operation | **200** | the replay rule below | The recorded status and stage, with `200` — **not** a conflict |
| retry | The operation was resumed, was escalated, or was already complete | **200** | the lease/attempt decision table below | The recorded status and stage, with `200` — including the case where a `claimed` row with `attempt >= 1` was **escalated** to `reconciliation_required` (§5.3 rows 1 and 15) |
| GET | The application exists | **200** | — | The recorded status and stage, with `200` |
| GET | The application has **no** operation row yet | **200** | the replay rule's third branch | **`"provisioning": null`** — the application exists and nothing has been claimed yet, so there is no operation state to report. **Never** a 404, and **never** a fabricated "not started" stage: the persisted `status`/`stage` vocabularies have no such value (§4.2), so the client contract represents "nothing claimed" as a **null** `provisioning` object |
| retry | An operation is already running (live lease) | **409** | the lease/attempt decision table below | Fixed message + code `APPROVAL_IN_PROGRESS` |
| retry | The operation needs reconciliation | **409** | the lease/attempt decision table below — a `reconciliation_required` operation is **not resumable**, so the retry leaves the state unchanged and answers the conflict | Fixed message + code `APPROVAL_RECONCILIATION_REQUIRED` |
| retry | The operation is held by a security stop | **409** | B4 | Fixed message + code `APPROVAL_HELD` |
| approve + retry | Auth admin adapter unavailable | **503** | Precedent: `CurrentAuthAccountService.authUnavailable` `:74-80` | Fixed message; no provider body. The GET route makes no provider call |
| all three | Unexpected server failure | **500** | Nest default (asserted `apps/api/test/admin-applications.e2e-spec.ts:193-199`) | Nest default; the web shows a fixed unavailable message |

**The approve route never returns 409 for "already approved by this operation."** It
returns the **recorded outcome** with `200`, because the decision was already committed by
the operation the request replays. The `APPROVAL_*` conflict codes belong to the **retry
route**; the approve route reports the same conditions through the `provisioning.status`
field of its `200` body (§8.4 states 3, 3a, 4, 4b, 8 and 13). This is what makes the two
surfaces distinguishable to the browser without prose parsing.

**403 before 404 is an ordering rule, not an accident.** `PlatformAdminGuard` runs before
the handler (`admin-applications.controller.ts:35`), and inside the service eligibility is
checked **before** the row lookup (`admin-applications.service.ts:131-133`, `:134-138`).
The approval path must keep that order.

**The replay rule, stated so that it is decidable.** The API first looks for an existing
operation row for this application.

- **An operation row exists for this application** → the decision was already committed
  **by this operation**. The API re-checks Admin eligibility and returns that operation's
  **recorded** status and stage with **200**. It performs no decision UPDATE and creates
  no second operation.
  This covers **both** the original request body and a re-read body: after the claim the
  application's stored `decision_version` is `claimed_decision_version + 1`, so a client
  that re-reads and re-submits with the **new** version is still a **replay**, not a
  conflict — the stored decision did not move, this operation made it. **The submitted
  version is therefore never compared against the claimed version to decide replay vs
  conflict**; what decides it is whether the operation row exists and whether the stored
  decision is the one this operation made.
- **No operation row exists, and the conditional decision UPDATE matched nothing** → the
  API **re-reads the operation row** before answering. If an operation row now exists
  (the winner's transaction committed while this request was blocked on the application
  row), the request is a **replay** and the recorded outcome is returned with **200** — the
  loser of a two-Admin race is told the truth, not an error. Only when no operation row
  exists either — the application was decided by a **different** path, for example a
  rejection — is the answer a **409**
  (`APPLICATION_DECISION_STALE` / `APPLICATION_ALREADY_DECIDED`), the same shape as
  today's reject (`admin-applications.service.ts:189-193`).
- **No operation row exists, and the conditional decision UPDATE matched** → the operation
  is created and the flow proceeds (§4.4 steps 2–4).

`claimed_decision_version` (§4.2) is what makes the audit and the operation row agree on
which version produced the approval; it is **not** the replay discriminator. The
"request timed out after commit" recovery (§5.3 row 12) works because the operation row
exists, so the retry is a replay.

**Why the reject pattern cannot be reused.** `reject` is one atomic transition
(`admin-applications.service.ts:153-209`). Approval is not: it crosses a process boundary
(the principal id comes from an external provider call and no remote call may run inside
an open transaction, `apps/api/AGENTS.md:16`), it has intermediate states, it needs a
**lease** (§4.3 row 6), it must survive a crash between the external call and the
finalize, and a conditional UPDATE would publish `status='approved'` before the Owner
exists — which GYM-72 forbids ("Successful approval means one linked org and Owner, never
merely changing a request label",
`../architecture/sprint2-organization-onboarding-lifecycle.md:126-130`).

**PROPOSED claim / external / persist / finalize split.** All four steps bind the
**approving Admin's** `gymtrack.auth_user_id` (§3.4) and every step except the remote
call is a short transaction.

**The lease/attempt decision table** — the single place that decides what a worker may do
with an operation row it finds. It is the resolution of §5.3 rows 1, 13 and 15 and is
referenced from all three.

| Operation state the worker observes | Lease | `attempt` | What the worker does |
|---|---|---|---|
| `status='claimed'`, `auth_user_id IS NULL` | **absent or expired** | `0` (no lease was ever acquired) | May take the lease and continue the operation — the provider provably never ran, because the provider call only happens **after** an acquisition (§4.4 step 2). |
| `status='claimed'`, `auth_user_id IS NULL` | **absent or expired** | `>= 1` | **Cannot** prove whether the previous worker called the provider. Takes the lease and moves the operation to `reconciliation_required` (§5.3 row 4). **Never calls the provider.** |
| `status='claimed'`, `auth_user_id IS NULL` | **live** | any | **Does not take the lease.** Answers **409 `APPROVAL_IN_PROGRESS`** (retry route). It must not call the provider: the previous worker may still be inside it. |
| `status='auth_pending'` | **live** | any | **Does not take the lease.** Answers **409 `APPROVAL_IN_PROGRESS`** (retry route). No write, no provider call. |
| `status='auth_pending'` | **absent or expired** | any | The provider already ran and the id is recorded. Takes the lease and runs the finalize step with the recorded id. **Never calls the provider again.** |
| `status='finalized'` | any | any | The operation is complete. Returns the recorded outcome; no write. |
| `status='failed'` | **live** | any | **Does not take the lease.** Answers **409 `APPROVAL_IN_PROGRESS`** (retry route). No write, no provider call. |
| `status='failed'` | **absent or expired** | any | The outcome is **known**. Takes the lease and resumes from the recorded stage — **but only when the principal id is recorded** (`auth_user_id IS NOT NULL`) **or** `attempt = 0`. If `auth_user_id IS NULL` and `attempt >= 1`, the provider may already have run: the operation is escalated to `reconciliation_required` and **the provider is never called**. |
| `status='reconciliation_required'` | any | any | The outcome is **unknown**. **Not resumable.** The retry does **not** change the state and answers **409 `APPROVAL_RECONCILIATION_REQUIRED`** — the Admin must be given the reconciliation capability that B6 is about. The operation is left exactly as it is. |
| `status='held'` | any | any | **Does not take the lease.** Answers **409 `APPROVAL_HELD`** (retry route). No write, no provider call. |

**Why the `attempt` counter is needed.** The difference between "the previous worker
crashed before the provider call" and "the previous worker crashed after the provider
call" is **not decidable from the schema alone** — the principal id is persisted only
*after* the call returns (§4.4 step 3). The `attempt` counter (which counts **lease
acquisitions**, and the provider call only ever happens after one) makes it decidable:
`attempt = 0` proves the provider never ran; `attempt >= 1` does not.

| Step | Transaction | Contents |
|---|---|---|
| **1. Claim** | `withIdentityWrite` (short) | Re-read Admin eligibility `:161-163` pattern; conditional decision `WHERE id=$id AND status='pending' AND decision_version=$v` → `approved`, `decision_version=$v+1`, `decided_at`, `decided_by_auth_user_id`; insert the operation row (`status='claimed'`, `stage='claimed'`, `claimed_decision_version=$v`, reserved `organization_id`, `fence=0`, `attempt=0`, **`lease_expires_at = NULL`** — the claim takes **no** lease, so the worker that continues it can acquire one); insert the approval-intent audit event. The `demo_requests_decision_check` (`20261019130000:55-66`) is satisfied because `approved` is written together with `decided_at`, `decided_by_auth_user_id` and `decision_version >= 1`. |
| **2. External** | **no transaction** | The worker **acquires the lease** (§4.3 row 6) — with `lease_expires_at = NULL` from the claim, the acquisition's expiry predicate is satisfied and `attempt` becomes `1`. It then re-reads the operation row and **verifies its own fence is still current** immediately before the provider call. If the lease could not be acquired, or the fence moved, the worker aborts **without calling the provider**. Then the Auth admin adapter creates the principal, outside any DB transaction. |
| **3. Persist the principal id** | `withIdentityWrite` (short) | Record `auth_user_id`, `stage='principal_created'`, `status='auth_pending'` and the **initial** credential-intent state (`credential_intent_status='not_started'`, `credential_intent_generation = 1`), conditioned on `WHERE id=$id AND fence=$my_fence`. The `auth_user_id` write is permitted because it is a **write-once** column (§4.2). This is the **durable correlation record** GYM-72 §E requires ("Persist correlation before external call; reconcile exact provider identity/reference before retry", `../architecture/sprint2-organization-onboarding-lifecycle.md:285`) and it is what makes the §5.3 row-3 recovery executable at all. |
| **4. Finalize** | `withIdentityWrite` (short) | Re-read the operation row under the current fence; verify the application is still `approved`; take `acquireOrganizationMutex(tx, reservedOrganizationId)`; verify the operation is not held; read the active-Owner set through the **scoped** Admin readiness read (`gymtrack.admin_readiness_organization_id`, `20261002180000:5-17`) — a read under any other scope is empty under RLS; `INSERT INTO app.organizations (id, name, slug, …)` with `status='provisioning'`; `INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)` with `'owner'` and the recorded `auth_user_id`; update the operation row (`status='finalized'`, `stage='finalized'`, `membership_id`) conditioned on `WHERE id=$id AND fence=$my_fence`; insert the completion audit event. |

**The retry route** never creates a second operation: it re-reads the application and the
operation row, re-checks Admin eligibility and approval, applies the lease/attempt
decision table above, and continues the **same** operation.

**Replay is not retry.** Replaying the *same approve command* returns the recorded state
and **does not progress** a crashed operation (§4.4). Resuming a **crashed** operation is a
**separate, explicit Admin recovery command** (§8.3, §8.4), reached from the stalled
`claimed`/`auth_pending` state or the resumable `failed` state. A
**`reconciliation_required`** operation is **not resumable**: its outcome is unknown, so
the retry leaves the state unchanged and answers **409 `APPROVAL_RECONCILIATION_REQUIRED`**
(§4.4's decision table, §5.2 C6, §8.4 state 4). The recovery command is never triggered
by an automatic resubmit, a page refresh or a client timer.

---

## 5. Persisted transitions and the failure / concurrency matrix

### 5.1 Two planes, kept separate

- **Database atomicity** — everything inside one `withIdentityWrite` transaction commits or
  rolls back together, audit included.
- **Auth / mail side effects** — remote calls that happen **outside** any transaction and
  are therefore *not* rolled back by a database failure.

This split is mandated by `apps/api/AGENTS.md:16` and GYM-73 §4.4
(`../security/gym-73-temporary-password-onboarding.md:283-294`).

### 5.2 Transition / ownership table (GYM-78 scope) — **PROPOSED**

**The actor of C1–C4 is the approving Platform Admin's own request transaction**, with
that Admin's `gymtrack.auth_user_id` bound (§3.4). There is no background worker in
this flow: the org INSERT policy (`20261002114404:210-214`) requires a live platform-admin
identity, and the `SECURITY INVOKER` Owner trigger
(`20261002182000_accept_owner_invitation.sql:114-116`) reads the organization through the
same transaction. A future asynchronous finalizer would need a separately reviewed
authorization path and is **out of scope**.

| Step | From → event → to | Actor | Preconditions | Atomic unit | Failure / retry |
|---|---|---|---|---|---|
| C1 | pending → approve-claim → approved + operation `claimed` | Live Platform Admin | expected `decisionVersion`; operation not already claimed | decision + operation row + intent audit, one transaction | the loser of a race receives the **recorded outcome** (a replay, §4.4); no second operation |
| C2 | claimed → provider call → principal created (id **not yet persisted**) | The same Admin's request, between transactions | the worker **acquires the lease** (§4.3 row 6) and then re-verifies its fence immediately before the call; `attempt` becomes `>= 1` | none (external) | unknown outcome → `reconciliation_required` (§5.3 row 4); a live lease → 409 `APPROVAL_IN_PROGRESS`; a moved fence aborts **without** calling the provider |
| C3 | → persist the principal id → `auth_pending` | The same Admin's request | the worker's fence is still current (`WHERE id=$id AND fence=$my_fence`) | operation row update, one transaction | if this step fails, the id is **unrecorded** → §5.3 row 4, not row 3 |
| C4 | auth_pending → finalize → `finalized` (org + Owner + zero sites) | The same Admin's request | fence current; application still `approved`; not held; no active Owner (read through the scoped Admin readiness read); organization `provisioning` | org + Owner + operation + audit, one transaction | rolls back wholly; the principal is kept, never deleted |
| C5 | finalized → the credential handoff becomes **pending** | The same Admin's request | the operation is `finalized` and the credential intent has not been superseded | the credential-intent state on the operation row (`credential_intent_status='pending'`, `credential_intent_generation` bumped, `credential_intent_at` stamped), one transaction | GYM-79 owns the delivery; GYM-78 only records the intent. **PROPOSED:** step 3 creates the intent row's **initial** state, so C5 is the transition that makes it *pending for delivery* — the two must not write the same value twice |
| C6 | any → failure → `failed` / `reconciliation_required` | The same Admin's request | safe stage code | operation row + audit | `failed` (known outcome) may be resumed from its recorded stage **when the principal id is recorded (or `attempt = 0`)**; otherwise the retry escalates it to `reconciliation_required`. `reconciliation_required` (unknown outcome) may not be resumed until B6 answers — the retry leaves it unchanged and answers 409 `APPROVAL_RECONCILIATION_REQUIRED` |

**The organization remains non-operational throughout:** `provisioning` with zero sites
means `activate` can never succeed (`admin-lifecycle.service.ts:74-75`), and the
provisioning Owner has no business write path
(`apps/api/src/customer-domain/scope/customer-scope.ts:193-194`).

### 5.3 Failure, concurrency and recovery matrix

| # | Scenario | Plane | Invariant held | Deterministic recovery (PROPOSED) | Later evidence gate |
|---|---|---|---|---|---|
| 1 | Crash after the claim | DB | The application is `approved`, exactly one operation row exists, no organization yet | The retry applies the **lease/attempt decision table** (§4.4) — which is the single place that decides. A `claimed` row whose lease is still live ⇒ **409 `APPROVAL_IN_PROGRESS`** (the previous worker may still be inside the provider call). A `claimed` row with no lease or an expired lease and **`attempt = 0`** ⇒ the provider provably never ran (the provider call only happens after a lease acquisition), so the retry takes the lease and continues the **same** operation. A `claimed` row with no lease or an expired lease and **`attempt >= 1`** ⇒ the provider may already have been called, so the retry takes the lease and moves the operation to `reconciliation_required` — **never** a second `createUser` | Real PostgreSQL + hosted Auth |
| 2 | Crash between the organization insert and the Owner insert | DB | **With the recommended design (org + Owner in one finalize transaction) this state is structurally unreachable.** If an implementation splits them, the org is known to be `provisioning` with zero sites and therefore non-activatable | The retry inserts the Owner into the **already reserved** organization id; a `23505` sends the operation to `failed` (the outcome is **known**: the Owner insert collided) — never a second Owner. The operation stays resumable **when the principal id is recorded (or `attempt = 0`)** (§4.2) | Real PostgreSQL |
| 3 | Auth principal created **and persisted**, the finalize step failed | Auth happened, DB did not | The principal grants **no** tenant or business access (no membership ⇒ no scope; `customer-scope.ts:81`). **The principal id is only recoverable because it was persisted** (§4.4 step 3) | The retry reads the recorded `auth_user_id` and re-runs the finalize **with the same principal id**; it never calls `createUser` twice. The principal is kept, never deleted | Real PostgreSQL + hosted Auth |
| 4 | Auth outcome unknown / timeout, **or the provider call returned but the id was not persisted** | Auth unknown | The operation is `reconciliation_required`, **never** `succeeded`. No organization, no Owner, no credential | The retry must **reconcile** before acting (`../security/gym-73-temporary-password-onboarding.md:283-294`). **The reconciliation mechanism does not exist, and the admin API cannot find a principal by email** — the installed SDK offers `getUserById(uid)` and a paginated `listUsers({page,perPage})` only (§11.1 B6). So reconciliation must either match a **server-owned correlation tag** written at creation time — the only automatic option that proves *this* operation created the principal — or stay a human-approved step. An email search is **not** a reconciliation mechanism: a hit proves only that some identity holds the address, not who created it (B6). This is the case the persist step (§4.4 step 3) is designed to shrink | B6 mechanism choice + hosted Auth |
| 5 | Auth user already exists for the submitted email | Auth | **No takeover, no attach, fail closed** (`../security/gym-73-temporary-password-onboarding.md:302-307`). No organization, no Owner, no credential | The provider's answer is **known** — the principal already exists — so the operation moves to `failed` **or** `reconciliation_required`: **the landing state is B2-dependent** (§11.1's B2 row), and until B2 is answered P-05 asserts both. Either way no Owner, no organization and no credential is created, and the Admin sees "cannot be provisioned automatically" — never an account-existence oracle. **Detection does not need an email lookup**: the create call itself is refused for an existing address, and the exact provider shape is the narrow environment fact of B6b. Only the landing state (B2) and the unknown-outcome mechanism (B6a) remain open | B2 + the B6b environment fact |
| 6 | SQL succeeded, delivery not yet performed | DB done, mail pending | One organization, `provisioning`, exactly one unrevoked Owner, **zero** sites, credential gate retained | The durable delivery intent (§4.2) is the source of truth; the mail step is retried by **rotation**, never by blind resend | GYM-79 (the credential message needs GYM-73 **D5b**) |
| 7 | Two Admins approving simultaneously | DB | Exactly one operation, one organization, one Owner | The conditional UPDATE plus `UNIQUE(application_id)` gives exactly one winner. The **loser receives the recorded outcome** (a replay, §4.4), not a second decision and not a conflict — which is the truthful answer, because the loser is looking at an application this operation already decided. The loser learns "another Admin decided this" from the re-read stored decision (`decidedByAuthUserId`), not from an error | Real PostgreSQL, two connections |
| 8 | Approve vs reject race | DB | One decision wins; the application cannot be both `rejected` and `approved` | Both use the same conditional UPDATE shape (`admin-applications.service.ts:165-181`); the loser gets 409 | Real PostgreSQL |
| 9 | A legacy invitation for the same organization accepted concurrently | DB | The approval's organization is **server-reserved and brand new**, so no legacy invitation can exist for it (an invitation is bound to an existing organization id, `supabase/migrations/20261002114404:113`, and its issuance policy requires that organization to exist and be `provisioning`, `20261002181000:27-30`). If one is accepted anyway, the org mutex serialises it against the finalize and the partial unique index prevents a second unrevoked Owner | The finalize re-reads the active-Owner set **under the mutex** through the scoped Admin readiness read (`gymtrack.admin_readiness_organization_id`, `20261002180000:5-17`) and refuses if an Owner exists → `failed` (the outcome is **known**: an Owner is already there) | Real PostgreSQL |
| 10 | Suspend / hold racing the finalize | DB | A held attempt must not finalize | The finalize re-reads the operation's hold flag and the organization status **under the org mutex** and refuses when held. **PROPOSED:** the hold flag lives on the operation row, because the existing `suspend` command only accepts an `active` organization (`admin-lifecycle.service.ts:102-103`) and therefore cannot stop a provisioning organization — GYM-72 T13 says exactly this | **BLOCKED by B4** for the hold mechanism |
| 11 | Audit write failure | DB | No partial SQL success is ever reported | The audit insert shares the transaction with the mutation, so a failing audit rolls the mutation back. Proven today for reject (`apps/api/test/admin-applications.integration.test.ts:250-264`), org creation (`apps/api/test/database-security.integration.test.ts:316-329`) and invitation acceptance (`:788-802`) | Real PostgreSQL |
| 12 | Request timeout after commit | DB + transport | A timeout does not imply rollback and does not authorize a new resource | The client retries the same command with the same `decisionVersion`; the API takes the **replay** branch (§4.4) and returns the recorded outcome (`../architecture/sprint2-organization-onboarding-lifecycle.md:287`). **A replay reports the state; it does not progress a crashed operation** — resuming one is the explicit Admin recovery command (§8.3, §8.4) | Real PostgreSQL |
| 13 | Retry after any of the above | DB + Auth | One operation per application; one organization per approved application; one protected Owner per organization; one principal per operation | The retry route re-reads the application and the operation row, re-checks Admin eligibility and approval, and then applies the **lease/attempt decision table** (§4.4) — which is what decides whether it may continue, must reconcile, or must refuse with `APPROVAL_IN_PROGRESS`. It never creates a second operation, organization, Owner or principal | Real PostgreSQL + hosted Auth |
| 14 | Identity collision with a *pre-existing* multi-gym identity | Auth | No credential overwrite, no silent takeover | **BLOCKED by B3.** The recommended minimal option is the one stated in §11.1's B3 row (an **UNAPPROVED** recommendation); this row does not state a competing one | Product decision |
| 15 | **Two concurrent workers on one claimed operation** (a client retry racing the original request, or two retry callers) | Auth + DB | **At most one Auth principal per operation.** The principal index (§4.3a claim 3) is a *post-hoc* backstop: it cannot prevent two `createUser` calls | The **lease** (§4.3 row 6) is taken **before** the provider call. A worker that finds a live lease gets **409 `APPROVAL_IN_PROGRESS`** and never calls the provider. A worker that finds no lease or an expired lease applies the lease/attempt decision table (§4.4): with **`attempt = 0`** it may continue, with **`attempt >= 1`** it moves the operation to `reconciliation_required` and **never calls the provider**. **A stale worker never writes**: the reconciliation write is performed by the worker that holds the current lease (or by the retry route after taking it), because §4.3 row 6 requires a stale worker to abort without writing | Real PostgreSQL + hosted Auth |
| 16 | **The approving Admin is revoked between the claim and the finalize** | DB | A revoked Admin decides nothing further | Every step re-reads eligibility **inside** its transaction (the pattern at `admin-applications.service.ts:161-163`). The finalize binds the approving Admin's identity, and the org INSERT policy (`20261002114404:210-214`) requires a **live** platform admin — so a revoked Admin makes the finalize fail closed rather than silently complete. The operation moves to `reconciliation_required` with a safe code (the principal id **may or may not** be recorded by then, depending on whether step 3 committed). The operation is **not resumable** until the provider question is answered (B6); the next eligible Admin sees the reconciliation notice (§8.4 state 4) | Real PostgreSQL |
| 17 | **The reserved organization id already exists** (`23505` on the primary key) | DB | The approval never adopts a foreign organization | The reserved id is generated server-side; a collision is treated as an internal inconsistency, not as an existing organization to attach to. The outcome is **known**, so the operation moves to `failed` | Real PostgreSQL |
| 18 | **The organization slug collides** (`23505` on `app.organizations.slug`, `organizations.schema.ts:8`) | DB | Two similarly named applications do not silently share an organization | The slug derivation is an OPEN gap (§11.3, blocker **B8**). Until it is decided, a slug collision moves the operation to `failed` with a safe code — the outcome is **known**, and the approval never renames a foreign organization to force the insert | Real PostgreSQL |

---

## 6. Legacy invitation reconciliation

**No legacy invitation may become a second Owner, and no existing valid access may be
disabled during preparation.** Three concrete seams:

1. **The approval never adopts a pre-existing organization id.** It reserves a fresh id on
   the operation row, so an outstanding invitation — which is bound to an existing
   organization (`20261002181000:27-30`) — cannot target it.
2. **The org mutex is the shared serialization point.** Invitation issue, invitation revoke,
   invitation acceptance, Admin org/site writes and customer writes all take
   `acquireOrganizationMutex` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:152`,
   `apps/api/src/owner-invitations/owner-invitations.service.ts:131`, `:222`,
   `apps/api/src/admin-provisioning/organization-write-lock.ts:20`,
   `apps/api/src/customer-domain/scope/customer-scope.ts:486`). The approval finalize
   takes the same mutex, so an Owner insert and an invitation acceptance cannot interleave.
3. **The partial unique index is the last backstop** for a second unrevoked Owner.

**What GYM-78 does *not* do:** it does not revoke, reissue or migrate any invitation
(that is GYM-87's **D9**), it does not touch `private.staff_invitations`, and it does not
change the invitation policies. GYM-87 must inventory the outstanding invitations and
choose retain / reissue / revoke before cutover.

**The one gap worth naming:** because the approval's Owner insert is a *new* policy and a
*new* path, nothing in the current database prevents a future path from inserting an Owner
for an approved application's organization without the operation ledger. The proposed
`approved_request_owner_insert` policy (§3.3) must therefore key on the operation row, not
merely on "the organization has an approved application".

---

## 7. The trusted Auth-administration adapter (future)

### 7.1 What exists today

`apps/api/src/owner-invitations/current-auth-account.service.ts:15-81` is a **user
verification adapter**, not an admin user-creation adapter:

| Aspect | Evidence |
|---|---|
| Reads the **publishable** key, not a secret | `:23` |
| Calls the **caller's own** account endpoint | `:30`, `:35` |
| Asserts the returned id equals the expected user id | `:54` |
| Returns `{id, email, confirmed}` and nothing else | `:8-12`, `:56-71` |
| Fails closed with `503 AUTH_UNAVAILABLE` | `:74-80` |
| Bounded 5 s timeout | `:38` |
| Cannot create, look up, update or delete a principal | there is no POST/PATCH/DELETE to `/auth/v1/admin/*` anywhere in `apps/api/src` |

**SOURCE:** `apps/api/package.json` declares **no** `@supabase/*` dependency.
`@supabase/supabase-js` is a **web** dependency. The API talks to Auth over raw `fetch`
(`current-auth-account.service.ts:30-39`) and verifies JWTs with `jose`
(`apps/api/src/auth/supabase-jwt.service.ts`).

**DERIVED:** the GYM-73 §1 evidence about `@supabase/auth-js` describes the **web
workspace's** copy of the SDK, which the API process cannot import without adding a
dependency.

### 7.2 The minimal adapter and configuration boundary

**PROPOSED** (the smallest shape that satisfies GYM-73 §2, `../security/gym-73-temporary-password-onboarding.md:74-118`):

1. **One server-only secret, read once.** PROPOSED env key `SUPABASE_SECRET_KEY`, read
   once through `ConfigService.get<string>('SUPABASE_SECRET_KEY')` — the mechanism GYM-73
   §2 specifies and that the repository already uses
   (`apps/api/src/app.module.ts:23` `ConfigModule.forRoot({ isGlobal: true })`;
   `current-auth-account.service.ts:22-23`). The value is delivered by the **config
   repository** (`trackgym101/-gymsas-config`, target `main`), not by this MR.
2. **Fail closed.** Absent secret → 503 with a fixed code, mirroring
   `CurrentAuthAccountService.authUnavailable` (`:74-80`).
3. **Never exposed on a controller property** — a private field of the adapter; the
   controller receives only results.
4. **Never logged** — no request/response body logging; provider errors mapped to the
   sanitized envelope of GYM-73 §2.1 (`:120-127`).
5. **Never in audit metadata** — `AdminAuditService.record` stores `metadata` **verbatim**
   (`apps/api/src/admin-provisioning/admin-audit.service.ts:23-30`), so the adapter must
   hand `record` opaque ids only.
6. **Never in the browser** — the web app holds only `NEXT_PUBLIC_*` values; the secret
   has no `NEXT_PUBLIC_` form.
7. **Transport choice.** PROPOSED: raw `fetch` to `{SUPABASE_URL}/auth/v1/admin/users`,
   mirroring `current-auth-account.service.ts:30-39`, rather than adding a Supabase
   dependency to the API (`AGENTS.md:52`: "do not introduce a framework, generic
   abstraction or broad cleanup for an unrelated feature"). **OPEN:** this touches GYM-73
   **D8** and needs the architecture reviewer's agreement — see **B7** (§1.1).
8. **The adapter is a provider capability, not business authorization.** It may create a
   principal; it must never justify a database write and must never appear in SQL.

### 7.3 `createUser` is not credential delivery

GYM-73 §1.1 is explicit: "Supabase Auth **cannot deliver a plaintext temporary password**"
(`../security/gym-73-temporary-password-onboarding.md:50-63`); `createUser` sends no email
at all, and provider acceptance is not delivery
(`../architecture/sprint2-organization-onboarding-lifecycle.md:143`).

**Therefore the email step belongs to GYM-79 under the GYM-73 contract.** GYM-78's scope
ends at "one linked organization, one protected Owner, zero sites, and a durable
credential-delivery handoff intent". **PROPOSED:** GYM-78 creates the principal and
records the intent; GYM-79 generates, delivers and enforces the change. This is what makes
GYM-73 **D13** (password generation) a non-blocker for GYM-78.

**Two channels, and only one of them is GYM-79's.** GYM-73 now separates **D5a** (the
project's SMTP configuration for *Supabase Auth's own* messages — confirmation, recovery,
invite, email change) from **D5b** (the **application sender** that alone can carry a
plaintext temporary password). Configuring D5a does not implement D5b. Neither channel may
**store** a password in a template definition, user metadata, a log or any durable record;
the application sender still *renders* it into the transient message at send time, which is
the whole point of D5b and is not the same thing as storing it. GYM-78 therefore does not depend on
either: it records an opaque delivery intent, and the password exists only inside GYM-79's
sender call (`../security/gym-73-temporary-password-onboarding.md`, §1.1, §2.1).

**No magic-link substitution.** GYM-73 explicitly rejects silently replacing the emailed
password with a magic link
(`../security/gym-73-temporary-password-onboarding.md:23-24`), and the issue's confirmed
decisions require "emailed initial credential + forced change". The native
`inviteUserByEmail` sends an invite **link**, not a password
(`../security/gym-73-temporary-password-onboarding.md:48`), so it is **not** a substitute
for the credential flow and must not be used by the approval path.

---

## 8. Admin UI and client integration map

### 8.1 What exists today

| File | Current behavior | State space |
|---|---|---|
| `apps/web/src/app/admin/applications/page.tsx` | Server component, `dynamic = "force-dynamic"`; reads `searchParams.status`/`offset`, calls `loadApplicationQueue(status, 25, offset)`; renders denied / unavailable / table + pagination. Heading: "Review Book a Demo requests. Approve is unavailable until provisioning is implemented." `:144` | denied / unavailable / loaded |
| `apps/web/src/app/admin/applications/loading.tsx` | Suspense fallback; "it never claims that there are no applications, and it never offers a decision" `:4-7` | loading |
| `apps/web/src/app/admin/applications/_components/application-queue.ts` | Pure model. Stored statuses `pending\|rejected\|approved` `:18`; filters + `all` `:22-27`; page size 25 `:30`; `describeApplicationStatus` `:116-120`; `canRejectApplication` `:128-130`; `applicationQueueHref` `:133-141`. Header: "`approved` is a real stored state of GYM-78's future approval, not a button that pretends to work" `:12-13` | decision state × filter × page |
| `apps/web/src/app/admin/applications/_components/application-queue-load.ts` | `loaded \| denied \| unavailable` `:21-29`; 401 → `denied` via `isAdminSessionFailure` `:67-71`; everything else → `unavailable` `:72` | 3 |
| `apps/web/src/app/admin/applications/[applicationId]/page.tsx` | `loadApplicationDetail` `:24`; `missing` → `notFound()` `:26`; `denied` → alert `:28-40`; `unavailable` → alert `:42-54`; detail `<dl>` `:62-99`; action row `:101-120` | 4 |
| `apps/web/src/app/admin/applications/[applicationId]/_components/application-detail-load.ts` | Branches on the **HTTP status, not prose**: 404 → `missing` `:29`; 401 or 403 → `denied` `:30-31`; else → `unavailable` `:33` | 4 |
| `.../_components/reject-form.tsx` | `"use client"`; `useActionState` `:46-49`; two-step confirm with focus management `:55-63`, `:93-126`; submit `disabled={pending}` `:105-113`; closes the confirmation on conflict during render `:70-74`; hidden `id` + `decisionVersion` `:78-79` | idle → confirming → in-flight → error/conflict/success |
| `.../_actions/reject-application.ts` | `"use server"`; validates `FormData` locally `:39-50`; 401 → `redirect("/login")` `:55`; **`conflict = adminApiErrorStatus(error) === 409`** `:56`; revalidates detail + queue on every outcome `:58-59`, `:68-70`; never resubmits by itself `:20-21` | success / conflict / redirect / error |
| `apps/web/src/lib/api/admin.ts` | The Admin adapter. `ADMIN_ORGANIZATIONS_PATH = "/v1/admin/organizations"` `:616`; `ADMIN_APPLICATIONS_PATH = "/admin/applications"` `:618`; path builders `:620-626`; endpoint wrappers `:628-781`, `:816-862`; strict normalizers `contractText` `:270-280`, `contractTimestamp` `:282-292`, `contractStatus` `:305-317`, `contractCount` `:319-328`, `contractFail` `:255-257` → `AdminContractError` (502 / `ADMIN_CONTRACT_MISMATCH`) `:119-124`; technical receipt columns refused `:443-447`; one body-builder per command `:479-490`; `requestAdminApi` seam `:227-240`; `adminErrorFromTransport` `:200-215`; `adminApiErrorMessage` `:1167-1180`; `adminApiErrorStatus` `:1154-1156` | — |
| `apps/web/src/lib/api/server-api.ts` | The single canonical transport. Failure kinds `:58-66`; `sanitizeApiErrorCode` `:182-185` with `SAFE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/` `:166`; backend `message` prose deliberately discarded `:177-181`; `readErrorCode` reads `payload.code` `:211-222`; `tryRequestGymtrackApi` `:445-455` | — |
| `apps/web/src/lib/api/admin-access.ts` | `AdminAccessDecision = authorized \| unauthenticated \| forbidden \| unavailable` `:23-27`; `decideAdminAccess` `:30-40`; the capability comes only from the canonical `getMeContext()` `:4-6` | 4 |
| `apps/web/src/app/admin/layout.tsx` | **The only Platform Admin authorization boundary**; `adminShellState(decideAdminAccess(await getMeContext()))` `:58`; an outage never becomes an access decision `:31-33` | 4 |
| `apps/web/src/lib/auth/start-routing.ts` | `StartRoutingContext` `:29-33`; `decideStartRoute` `:68-86`. **No `must_change_password` branch exists** (`../security/gym-73-temporary-password-onboarding.md:235-236`, `:385-387`). **GYM-78 does not touch this file.** | 8 |
| `apps/web/src/app/no-sites/page.tsx` | Recovery page for genuinely unassigned **active Managers** only `:15-19`; the predicate is `role === "manager" && status === "active" && sites.length === 0` (`apps/web/src/lib/ui/staff-workspace-routing.ts:45-51`). A newly approved Owner on a `provisioning` organization with zero sites must **never** be routed here | 3 |

### 8.2 The Approve affordance — exact current state

`apps/web/src/app/admin/applications/[applicationId]/page.tsx:101-120`:

```tsx
<div className="mt-6 flex flex-wrap items-start gap-3">
  <button
    type="button"
    disabled
    title="Approval and Owner provisioning are delivered by GYM-78."
    className="rounded-lg bg-slate-700 px-4 py-2 text-slate-400"
  >
    Approve (unavailable)
  </button>
  {decidable ? (
    <RejectApplicationForm applicationId={application.id} decisionVersion={application.decisionVersion} />
  ) : (
    <p className="text-sm text-slate-400">
      This application is already decided. Its decision state and audit trail are final.
    </p>
  )}
</div>
```

- Accessible name: **"Approve (unavailable)"**. `title`: **"Approval and Owner
  provisioning are delivered by GYM-78."** — i.e. *the work is not built yet*, not "you lack
  permission" and not "temporarily unavailable infrastructure".
- Disabled by the literal `disabled` attribute `:104`, unconditionally — not on
  `decidable`, `status`, `decisionVersion` or any prop. It renders even for an already
  decided application (the button sits outside the `decidable` ternary `:110-119`).
- It is a plain `<button type="button">`: no hidden `decisionVersion`, no server action,
  no `onClick`, no `formAction`. Pressing it is inert.

**It must not change in this phase.** GYM-72 §B keeps Approve disabled until the full
orchestration exists (`../architecture/sprint2-organization-onboarding-lifecycle.md:129-130`),
and this ticket is preparation-only.

### 8.3 PROPOSED client contract

```ts
// PROPOSED — apps/web/src/lib/api/admin.ts. ADMIN_APPLICATIONS_PATH is unchanged (:618).
export const ADMIN_APPLICATION_APPROVE_SEGMENT = "approve";
export const ADMIN_APPLICATION_PROVISIONING_SEGMENT = "provisioning";

export function adminApplicationApprovePath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_APPROVE_SEGMENT}`;
}
export function adminApplicationProvisioningPath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_PROVISIONING_SEGMENT}`;
}

export function buildApproveApplicationBody(decisionVersion: number): { decisionVersion: number } {
  return { decisionVersion };
}

export async function approveAdminApplication(id: string, decisionVersion: number, deps = {}): Promise<...> { /* POST .../approve */ }
export async function getAdminApplicationProvisioning(id: string, deps = {}): Promise<...> { /* GET .../provisioning */ }

// PROPOSED — the explicit Admin recovery command. It is NOT an automatic
// resubmit: it is offered only from the stalled `claimed`/`auth_pending`
// state or the resumable `failed` state, and it resumes the same operation
// under the lease/attempt decision table (§4.4).
export async function retryAdminApplicationProvisioning(id: string, deps = {}): Promise<...> { /* POST .../provisioning/retry */ }
```

**PROPOSED: the retry command is a separate Admin action, never an automatic resubmit.**
Replaying the *approve* command reports the recorded state and does not progress a
crashed operation (§4.4, §5.3 row 12). Resuming one is this explicit command, reached
from the **stalled `claimed`/`auth_pending`** state or the resumable **`failed`** state
in the Admin UI (§8.4) — and only when the lease is **absent or expired** (a live lease
is never taken, §4.4's decision table), and for a `claimed` row only when `attempt = 0`
(a `claimed` row with `attempt >= 1` is **escalated**, not resumed). It is **not**
reachable from `reconciliation_required`, because that operation is not resumable
(§4.4's decision table) — that state shows an escalation notice instead. It is never
triggered by a resubmit, a page refresh or a client timer.

**PROPOSED strictness** — every field required *by key*; a wrong type, an unknown enum
value, a non-integer count, a missing key or an unparseable value throws
`AdminContractError`. The **nullable** fields are exactly: the whole **`provisioning`
object** (null when no operation row exists yet — the GET "not started" case, §4.4's
matrix), `operationId` (null only while the `provisioning` object itself is null — a
non-null `provisioning` always implies an operation exists), `failureCode` (null while
there is no failure), `leaseExpiresAt` (null while no lease is held), and — in the
`application` object — `decidedAt` and `decidedByAuthUserId` (null while the application is
pending; the existing normalizer already permits them through `contractNullableText`,
`admin.ts:294-303`). Every other field is required and non-null — including
`organizationId`, which is **reserved at claim time** (§4.4 step 1) and is therefore never
null on an existing operation.

**PROPOSED: the `provisioning.stage` normalizer must accept the full persisted stage
vocabulary** — `claimed | principal_created | finalized | organization_created |
owner_created` (§4.2) — including the two recovery-only stages. Otherwise a
reconciler-visible state would be turned into an `AdminContractError` (502) by the
strict normalizer. The `provisioning.status` normalizer accepts the full persisted status
vocabulary — `claimed | auth_pending | finalized | failed | reconciliation_required |
held` — for the same reason.

**PROPOSED: the forbidden-field rules apply to the `provisioning` object, not to the
`application` object.** The approve response repeats the four applicant fields
(`fullName`, `email`, `phone`, `gymName`) because the existing
`normalizeAdminApplication` already carries them
(`apps/web/src/lib/api/admin.ts:437-472`) and the detail load renders them
(`apps/web/src/app/admin/applications/[applicationId]/page.tsx:63-78`); dropping them from
the approve response would make the response shape diverge from the sibling normalizer
for no privacy gain. What the **`provisioning` object must never carry** is: credential
material (`password`, `temporaryPassword`, `credential`, `token`), the technical receipt
columns (`idempotencyKeyHash`, `requestFingerprint`, and any future operation digest), the
Auth principal id or the membership id, and **any additional applicant field** beyond the
four the Admin queue already exposes.

**PROPOSED: the provisioning payload is a sibling object with its own normalizer**, not a
new key on the application object. The existing `normalizeAdminApplication`
(`apps/web/src/lib/api/admin.ts:437-472`) picks a **fixed** key set and returns only those;
it only *fails* for `idempotencyKeyHash` / `requestFingerprint` `:443-447`. A `provisioning`
key added to the application object would therefore be **silently discarded**.

**What must never appear in the `provisioning` object:** credential material (`password`,
`temporaryPassword`, `credential`, `token`); technical receipt columns (and any future
operation digest); the Auth principal id and the membership id; a delivery-receipt body;
and any applicant field **beyond** the four the `application` object already carries
(`fullName`, `email`, `phone`, `gymName` — the same four the Admin queue exposes today,
`admin-applications.service.ts:26-38`).

**PROPOSED enforcement:** extend the existing forbidden-field loop `:443-447` into one
shared helper and apply it in the new normalizer — a single mechanism, not a second one.

### 8.4 PROPOSED Admin UI state machine

| # | State | Trigger | What the Admin must see | What must **not** be claimed |
|---|---|---|---|---|
| 1 | idle / confirm | `status === "pending"` (`application-queue.ts:128-130`) | A two-step confirm that **names the consequence** before the click | The panel must not say the gym exists |
| 2 | in-flight | the action is running (`reject-form.tsx:46-49`, `:108`, `:129`) | A disabled confirm button with a progress label | No success state while the request is in the air |
| 3 | approved — provisioning pending, the lease is gone | the persisted operation status is `claimed` or `auth_pending` **and** its lease is absent or expired | The **stalled** string, which begins with GYM-72's mandated phrase — "approval accepted — provisioning pending" (`../architecture/sprint2-organization-onboarding-lifecycle.md:127-128`) — and then says the attempt has stopped. The **"Retry provisioning"** control (§8.3) is offered only when the operation is actually resumable: the lease is **absent or expired**, and for `claimed` also `attempt = 0` (§4.4's decision table). A row with a **live** lease is state 3a, not this one | Never "onboarding completed"; never "the Owner can log in"; never "a credential was sent"; never a resume promise the API cannot keep |
| 3a | approved — in progress, a live lease | the persisted operation status is `claimed`/`auth_pending`/`failed` **and** its lease is live | "Approval is already in progress for this application." — and **no** retry control: a live lease is never taken (§4.4's decision table), so a retry would answer 409 `APPROVAL_IN_PROGRESS` | Never a retry affordance while a lease is live; never a claim that nothing is happening |
| 4 | approved — needs reconciliation | the persisted operation status is `reconciliation_required` | A distinct "needs reconciliation" state with a safe message. **No retry control**: the operation is **not resumable** until B6 answers whether the provider can be reconciled (§4.4's decision table), so offering one would always answer 409. The Admin is told it needs reconciliation, not told to try again | Never an automatic retry; never a retry affordance on a non-resumable operation; never a claim that an external side effect was rolled back |
| 4b | approved — failed with a **known** outcome | the persisted operation status is `failed` | The "failed" state with a safe message. The **"Retry provisioning"** control is offered **only when the operation is actually resumable** — the lease is **absent or expired**, and the principal id is recorded (`auth_user_id IS NOT NULL`) **or** `attempt = 0` (§4.4's decision table). A `failed` row with a **live** lease is state 3a. A `failed` row with no recorded principal id and `attempt >= 1` is **escalated, not resumed**, so it shows the **escalation wording** of the copy table (not the "needs reconciliation" state, which is a different persisted status) | Never a blind retry of the approve command; never a claim that an external side effect was rolled back; never a resume promise the API cannot keep |
| 5 | stale version | 409 + `APPLICATION_DECISION_STALE` | The reject conflict pattern: the confirmation closes, the stored state is re-read, the Admin confirms again (`reject-form.tsx:65-74`, `reject-application.ts:56-65`) | Never an automatic resubmit with the new version |
| 6 | already decided by another path | the approve route answers **409 `APPLICATION_ALREADY_DECIDED`** | "This application was already decided. The stored decision was reloaded." — **path-neutral**, because the 409 does not say *who* decided it (the decision may have been the current Admin's own rejection, §4.4's second bullet) | Never a competing decision; never a 409 that implies the command failed; never an accusation that another Admin decided it. **A decided application with no operation row is also state 12** — state 6 wins only when the approve route actually answered the 409 |
| 7 | the approve command replayed | the approve route returns **200** with the recorded outcome (§4.4) | The **recorded provisioning state** — the same states 3, 3a, 4, 4b, 8 and 13 — and nothing else. A replay is not an error and must not be rendered as one | Never a 409 for a replay; never an implication that the command did not run |
| 8 | provisioning complete | the persisted operation status is `finalized` | "Provisioning complete. The gym and its protected Owner exist, and the gym has no site yet." | Never "the gym is active" — the organization is `provisioning` with **zero** sites, so it cannot be activated (`admin-lifecycle.service.ts:74-75`); never "the Owner can sign in" (the credential flow is GYM-79) |
| 9 | denied (403) | `status === 403` | The existing fixed sentence (`admin.ts:1173`) | Never rendered as "not found" |
| 10 | missing (404) | `status === 404` | The not-found page (`page.tsx:26`) | Never rendered as an outage |
| 11 | unavailable (5xx / network) | `status >= 500` or `status === 0` | "Gymtrack is temporarily unavailable. Try again shortly." (`admin.ts:126-127`) | Never rendered as "denied" or "not found" |
| 12 | already decided | `status !== "pending"` **and** there is **no** operation row | The existing "already decided" sentence (`page.tsx:117`) | No approve control at all |
| 13 | held by a security stop | the persisted operation status is `held` | "Provisioning is on hold. An Admin must resume it." — no retry control while the hold is in force, because the hold is the **security stop** itself (§4.4's decision table: a held operation is never written) | Never a retry affordance while the hold stands; never a claim that the attempt was rolled back |

**The state-12 rule already exists** (`page.tsx:110-119`). A future approve control must be
governed by the **same** pending-only rule, and the disabled button must then move
**inside** the `decidable` branch — today it sits outside it (§8.2).

**PROPOSED precedence rule.** When more than one state could apply, the
**operation-derived** states win over the decision-derived ones: states 3, 3a, 4, 4b, 8
and 13 are decided by the persisted operation row; state 6 is the **409** the approve
route answers; state 12 is a decided application with **no** operation row; states 7, 9, 10
and 11 are decided by the HTTP outcome; states 1, 2 and 5 are the transient confirm /
in-flight / stale-version states that precede any decision. Within the operation-derived
states, **3a wins over 3, 4 and 4b** — a live lease means an attempt really is running.
So an application that is `approved` **and** has an operation row renders the operation
state (3, 3a, 4, 4b, 8 or 13), never states 6 or 12. State 12 applies only when the
application is decided and **no** operation row exists; state 6 applies only when the
approve route actually answered the 409, and **state 6 wins over state 12** in that case.

**PROPOSED copy contract** — all strings fixed, none derived from a backend message
(the transport discards prose, `server-api.ts:177-181`, and a structural guard forbids
prose parsing, `apps/web/src/lib/api/admin-architecture.test.mjs:188-194`):

| State | PROPOSED string |
|---|---|
| confirm heading | "Confirm approval" |
| confirm consequence | "This records the Admin decision to approve the application. Gymtrack then provisions the gym and its Owner. The Owner will still need to set a password before signing in." |
| in-flight | "Approving…" |
| approved — stalled (**resumable**) | "Approval accepted — provisioning pending. Provisioning has stalled. An Admin can retry provisioning." |
| approved — stalled (**escalated**) | "Approval accepted — provisioning pending. Provisioning has stalled and Gymtrack cannot confirm whether the credential step ran, so this application needs reconciliation." |
| approved — failed (known outcome, **resumable**) | "Approval was accepted, but provisioning did not finish at a known stage. An Admin can retry provisioning." |
| approved — failed (known outcome, **not resumable**) | "Approval was accepted, but provisioning did not finish. Gymtrack cannot confirm whether the credential step ran, so this application needs reconciliation." |
| reconciliation required | "This application needs reconciliation. Gymtrack did not confirm the outcome, so no automatic retry will be sent and no retry can be started until the outcome is reconciled." |
| retry provisioning (explicit Admin action) | "Retry provisioning" — an explicit command that resumes the same operation (§8.3), offered from the **stalled `claimed`/`auth_pending`** state and from the resumable **`failed`** state. It is **not** offered from `reconciliation_required`, which is not resumable |
| stale version | "The stored decision moved on. The application was reloaded; confirm again to approve with the current version." |
| already decided (state 6) | "This application was already decided. The stored decision was reloaded." |
| already decided (state 12) | "This application is already decided. Its decision state and audit trail are final." (`page.tsx:117`) |
| in progress (live lease) | "Approval is already in progress for this application." |
| provisioning complete | "Provisioning complete. The gym and its protected Owner exist, and the gym has no site yet." |
| held by a security stop | "Provisioning is on hold. An Admin must resume it." |
| denied / missing / unavailable / contract mismatch | the existing fixed sentences, unchanged |

**Where the state lives — PROPOSED: server component + Server Action + a thin Client
Component for the confirm**, i.e. exactly the shape of the reject flow:

- `apps/web/src/app/admin/applications/[applicationId]/_actions/approve-application.ts` —
  `"use server"`; local `FormData` validation before the API call; 401 → `redirect("/login")`;
  a four-way conflict branch on the sanitized code; `revalidatePath` for detail + queue on
  every outcome; never resubmits by itself.
- `.../_components/approve-form.tsx` — `"use client"`; `useActionState`; two-step confirm
  with focus management; closes the confirmation on conflict during render; hidden
  `decisionVersion`.
- `.../[applicationId]/page.tsx` — renders the state; the approve control inside the
  `decidable` branch.

**Why the reject action is the nearest established helper:** same decision family, same
`decisionVersion` optimistic-concurrency token, same two-step confirm, same "never
resubmit" rule, same `revalidatePath` pair; it is the **only** existing Admin decision
action in the applications segment (`apps/web/src/app/admin/actions.ts` owns the
*organization workspace* mutations and explicitly excludes the application flow `:20-27`);
and it already solves double-submit protection, conflict re-read, session-failure redirect
and the no-fake-success rule.

**The application/progress state must not live in client state.** Only the transient
confirm/pending/error affordance may. The rendered approval state comes from the server
render of the re-read persisted record — "Retry rechecks authorization and persisted
progress, never trusts UI state"
(`../architecture/sprint2-organization-onboarding-lifecycle.md:133-134`).

**What must not be built now (or in the future GYM-78 scope):** a first-site form; an
activation shortcut; credential display; staff assignment or invitations; notifications or
reopening a rejected application (**D7 OPEN**); a broad Admin redesign; automatic resubmit;
optimistic client state for provisioning; a `/v1` alias or a renamed Admin path.

---

## 9. The 409 classification problem (and its source-backed fix)

### 9.1 How a 409 is classified today

1. `server-api.ts:302-309` — a non-2xx becomes `GymtrackApiError(status = response.status,
   code = sanitizedCode)`. Backend prose is dropped `:177-181`; `readErrorCode` keeps only a
   `code` matching `SAFE_CODE_PATTERN` `:166`, `:211-222`.
2. `admin.ts:200-215` `adminErrorFromTransport` — a 409 falls to the final branch `:214`:
   `new AdminApiError(GENERIC_REQUEST_MESSAGE, 409, error.code)`. The **status is
   preserved** and a `code` is forwarded if the API sent one.
3. `admin.ts:1167-1180` `adminApiErrorMessage` — 409 → `LIFECYCLE_CONFLICT_MESSAGE`
   `:1174`, whose text is *"That change conflicts with the organization's current setup.
   Review the readiness requirements and try again."* `:136-138`. The comment at `:129-135`
   states the assumption plainly: "A 409 from the Admin API is always a lifecycle or
   readiness precondition".

### 9.2 Why that is wrong for an approval

**Five codes, six rows.** Five materially different conditions map onto five codes, and the
known-outcome `failed` case is the sixth row because it answers **200** rather than 409.
Rows (c) and (d) are *operationally opposite* — one needs patience, the other needs a
recovery step:

| Condition | Where it is surfaced | What the Admin must be told | What the current message says |
|---|---|---|---|
| (a) stale decision version | 409 `APPLICATION_DECISION_STALE` on the approve route | "the stored decision moved on; reload and confirm again" | "Review the readiness requirements" → wrong instruction |
| (b) decided by another path (e.g. rejected) | 409 `APPLICATION_ALREADY_DECIDED` on the approve route | "the stored decision was reloaded" — **path-neutral**, because the 409 does not say *who* decided it | same wrong message |
| (c) an operation is already running (live lease) | 409 `APPROVAL_IN_PROGRESS` on the **retry** route | "approval is in progress" — a **wait**, not an error | same wrong message |
| (d) the outcome is unknown (`reconciliation_required`) | 409 `APPROVAL_RECONCILIATION_REQUIRED` on the **retry** route | "an Admin must reconcile this" | same wrong message |
| (d') a **known** failure (`failed`) | the retry route resumes it and answers **200** with the recorded state — **provided the principal id is recorded (or `attempt = 0`)**; otherwise it is escalated to `reconciliation_required` | "provisioning stopped at a known stage; an Admin can retry it" | same wrong message — and a worker reading the code list would wrongly 409 a resumable operation |
| (e) held by a security stop | 409 `APPROVAL_HELD` on the **retry** route | "provisioning is on hold; an Admin must resume it" | same wrong message |

The lifecycle message is also **factually inapplicable**: for a successful GYM-78 approval
the readiness requirement is **zero sites** — "successful result reports zero sites"
(`../architecture/sprint2-organization-onboarding-lifecycle.md:356`). Telling the Admin to
satisfy readiness requirements for an approval that is *defined* to leave the organization
at zero sites is a false instruction.

### 9.3 PROPOSED fix — a sanitized application code, following an existing repo pattern

**The blocker:** Nest's default exception response carries `{message, error, statusCode}`
and **no `code`**, and the API has no global filter that adds one (the only `APP_FILTER`
is `DemoRequestScopedExceptionFilter`, `apps/api/src/app.module.ts:42`, which is scoped to
the anonymous intake). So today the browser receives no code for an Admin error and the
status is the whole classification surface.

**The precedent already in the repository:** `CustomerDomainError`
(`apps/api/src/customer-domain/errors/customer-domain.error.ts`) responds with
`{statusCode, error, code, message}` where `code` is a closed uppercase enum, and
`CustomerDomainExceptionFilter` writes that body. `server-api.ts:readErrorCode` already
reads `payload.code` and sanitizes it. **PROPOSED: reuse that pattern** for the approval
conflicts — a narrow, Admin-scoped error type carrying a code from a closed set, not a
global filter change.

**PROPOSED code vocabulary** (matches `SAFE_CODE_PATTERN`) — a **closed set of five**:

| Code | Meaning | Route | Admin action |
|---|---|---|---|
| `APPLICATION_DECISION_STALE` | The stored decision version moved on | approve | reload + re-confirm (like the reject conflict) |
| `APPLICATION_ALREADY_DECIDED` | The application was decided by another path | approve | show the stored decision; no further control |
| `APPROVAL_IN_PROGRESS` | An operation holds a live lease | retry | show "provisioning in progress"; no retry button |
| `APPROVAL_RECONCILIATION_REQUIRED` | The operation is `reconciliation_required` — the outcome is **unknown** | retry | show "reconciliation required"; recovery is an Admin action |
| `APPROVAL_HELD` | A security stop holds the operation | retry | show "provisioning is on hold"; an Admin must resume it |

**PROPOSED client shape:** a dedicated `AdminApprovalConflictError extends AdminApiError`
carrying a `reason` — the same subclass pattern as `AdminContractError`
(`admin.ts:114-124`) — and a classification rule inside `adminErrorFromTransport`
**before** the generic branch, applied only for a 409 whose `code` is one of the **five**
approval codes. An unknown or absent code falls back to today's 409 behavior, so the
existing lifecycle flow changes nothing (`LIFECYCLE_CONFLICT_MESSAGE` is a shared constant
pinned by `apps/web/src/lib/api/admin.test.mjs:1022-1051`, `:1124-1152`).

**Sequencing:** the API's 409 code vocabulary must land **before** any web branch exists.
Without it the web can only say "conflict", which is exactly the mislabeling this document
exists to prevent.

### 9.4 The 400 / 404 distinction

`adminApiErrorMessage` maps **both** 400 and 404 to the same generic sentence
(`admin.ts:1175`, string at `:128`), but the **status is preserved**
(`admin.ts:214`, exposed by `adminApiErrorStatus` `:1154-1156`) and the existing loaders
already branch on the status rather than the message (`application-detail-load.ts:28-33`;
`isMissingOrganizationStatus` `admin.ts:1035-1037` with its explicit comment that the
decision is "decided on the HTTP status alone"). An outage is a different status (5xx or
0, `admin.ts:211-213`, `server-api.ts:296-299`).

**PROPOSED:** the approve flow branches on `adminApiErrorStatus(error)` **first** and only
then chooses the sentence — 404 → "This application no longer exists. Reload the queue.";
400 → the existing generic sentence; 401 → the existing session sentence + a login
redirect; 403 → the existing denial sentence; 5xx/0 → the existing unavailable sentence.

---

## 10. Test matrix

### 10.1 Existing coverage that a future implementation reuses

| File | Content (source) | Reusable for GYM-78 |
|---|---|---|
| `apps/api/test/admin-applications.e2e-spec.ts` (200 lines, **no DB**) | describe `:21`; token map `:23-29`; application fixture `:30-42`; service mock `:43-47`; overrides `:49-79`; 401/403 without calling the service `:83-100`; the explicit fields and no receipt columns `:102-123`; id/status/pagination validation `:125-144`; the strict decision-version matrix `:146-166`; the validated version reaches the service `:168-175`; 404 vs 409 meaning `:177-191`; 500 stays 500 `:193-199` | The whole harness shape, the 401/403 matrix, the strict-body matrix, the 404/409 meaning test, the 500 test. **Runnable without a database.** |
| `apps/api/test/admin-applications.integration.test.ts` (323 lines, **real PG17**) | `startCustomerPostgres({observer:true})` `:45`; a second independent `gymtrack_runtime` connection `:54-61`; `createApplication()` `:69-75`; `auditEvents(resourceId)` `:93-98`; the exact 11-key projection `:110-122`; a revoked Admin denied with an unchanged token `:162-174`; one decision and one audit event `:176-188`; a repeat refusal `:190-201`; a stale version `:203-212`; **two Admins, one winner** `:214-248`; **audit-failure rollback** `:250-264`; paging beyond fifty `:266-284`; **no applicant PII to a non-Admin runtime transaction** `:286-309`; **"creates no Auth, organization or staff side effect"** `:311-322` | The two-connection race pattern, the audit-count helper, the audit-failure rollback pattern, the PII-isolation assertion, and the no-side-effect assertion — the last is exactly the shape GYM-78 must **invert** |
| `apps/api/test/admin-provisioning.e2e-spec.ts` (103 lines, **no DB**) | An 11-entry route matrix `:69-81`; 401 `:83-84`; 403 for four identities `:85-91`; `Cache-Control: private, no-store` `:96-98` | The guard matrix pattern and the no-store header assertion |
| `apps/api/test/owner-invitation-acceptance.e2e-spec.ts` (109 lines, **no DB**) | `it.each(['resolve','accept'])` 401 + body-token rules `:56-67`; **only the verified identity and the body token reach the service** `:69-106`; the token is absent from the response `:83`, `:101`; no-store `:77`, `:94` | The "only verified identity and body reach the service" assertion style |
| `apps/api/test/database-security.integration.test.ts` (1274 lines, **guarded PG17 socket**) | Socket guard `:18-23`; `pg17CreatorFixture` import `:33-36`; migrations applied in order `:74-94`; the restricted-login + FORCE RLS assertion `:257-275`; org/site provisioning with an injected audit-failure trigger `:277-332`; **the second-Owner `23505`** `:371-374`; the two-writer org-mutex test `:419-438`; invitation issue/replace/revoke `:456-572`; acceptance for the confirmed invited account `:574-812`; **`42501 'Owner membership requires a provisioning organization'`** `:713-741`; membership/consume/audit rollbacks `:752-802`; the **provisioning Owner context** `{id, name, role:'owner', status:'provisioning', sites: []}` `:850-855`; the identity-leak test `:944-979` | The whole restricted-login + FORCE RLS scaffolding, the injected-trigger rollback pattern, the `23505` assertion, the `42501` assertion, the two-writer mutex test, the provisioning-Owner context assertion |
| `apps/api/test/support/customer-postgres-harness.ts` | `POSTGRES_BIN` default `/usr/lib/postgresql/17/bin` `:13` (overridable by `GYMTRACK_TEST_PG_BIN`); `startCustomerPostgres` `:59-197` — `initdb -U postgres -A trust --no-locale -E UTF8` `:101-111`, a free port `:113-122`, `pg_ctl` `:125-134`, the `anon`/`authenticated`/`service_role` roles and `auth.users(id uuid PRIMARY KEY)` `:156-159`, **every migration applied in sorted order** `:161-181`, `ALTER ROLE gymtrack_runtime LOGIN` `:183`, a `DatabaseService` bound to `gymtrack_runtime` `:186-190` | The standard entry point for a new GYM-78 integration suite |
| `apps/api/test/support/customer-test-fixtures.ts` | Stable synthetic ids (`atlas`, `rif`, `suspendedOrg`, `provisioningOrg`, `atlasOwner`, `atlasManager`, `platformOnly`, `revokedManager`, `suspendedOwner`, `provisioningOwner`); the platform-admin row `:52` | `platformOnly` is the Admin identity; `provisioningOrg`/`provisioningOwner` model the provisioning-owner shape. **Prefer new ids** — the fixture is shared |
| `apps/web/src/lib/api/admin.test.mjs` (1303 lines) | transport delegation `:167-236`; unconfigured/unauthenticated/network `:239-298`; contract mismatch `:300-332`; malformed-row rejection `:334-340`; **status-based classification with no backend prose** `:342-412`; session-failure classification `:414-430`; organization/site/readiness/lifecycle/invitation `:436-1179`; presentation helpers `:1185-1206`; the **application block** `:1208-1303` — the queue page + a real total `:1226-1243`, a missing total is a contract failure `:1245-1257`, **a technical receipt field is refused** `:1259-1266`, **a rejection always sends the expected decision version** `:1268-1286`, **a missing application is a 404** `:1288-1302` | The Admin adapter's whole test surface, including the code-preservation proof `:395-411` and the "no code in a Nest default error" counter-case `:342-348`, `:362-364` |
| `apps/web/src/app/admin/applications/_components/application-queue.test.mjs` (105 lines) | filter `:22-36`; `describeApplicationStatus` `:38-42`; `canRejectApplication` `:44-48`; pagination `:50-81`; the queue href `:95-101`; the page size `:103-105` | The pure model for the queue |
| `apps/web/src/lib/api/admin-access.test.mjs` (200 lines) | authorized `:66-82`; denial `:84-100`; no session `:102-117`; **outage = unavailable, not forbidden** `:119-131`; a malformed capability fails closed `:158-175`; **the decision is total** `:192-200` | Platform Admin capability end-to-end |
| `apps/web/src/app/admin/_components/admin-shell-architecture.test.mjs` (595 lines) | the layout is the only authorization boundary `:74-97`; landmarks `:137-152`, `:332-357`; the unavailable state grants no identity `:216-237`; **no Admin client component value-imports a server-only module** `:271-304`; **no caught-exception text is rendered** `:392-415`; **every Admin page title is relative** `:483-511` | The guards any new approve form must still satisfy |
| `apps/web/src/lib/api/admin-architecture.test.mjs` (195 lines) | zero-real-network guarantees `:47-88`; explicit injection `:90-110`; **the Admin adapter contains no auth/header/URL/networking logic** `:175-186`; **no Admin error branch parses backend message prose** `:188-194` | The guard that forbids prose parsing — the reason §9.3 must use a code |

**Runner:** `apps/web/package.json` → `"test": "node --experimental-strip-types --test
\"src/**/*.test.mjs\""`; root `pnpm --filter web test` (`package.json:15`).

### 10.2 PROPOSED cases for a future implementation

| ID | Layer | Case | File that would hold it | Expected observable |
|---|---|---|---|---|
| W-01 | web unit | The approve body is exactly `{ decisionVersion }` | `apps/web/src/lib/api/admin.test.mjs` (extend) | The recorded body deep-equals `{decisionVersion: 0}`; no `organizationId`/`email`/`role`/`status`/`site*`/`authUserId`/`idempotencyKey`/`credential` key |
| W-02 | web unit | The approve path derives from `ADMIN_APPLICATIONS_PATH` and encodes the id | same | The URL equals `${ADMIN_APPLICATIONS_PATH}/<id>/approve`; a `/` in the id is percent-encoded |
| W-03 | web unit | 400 stays 400 (never a 404 or a 5xx) | same | `adminApiErrorStatus(error) === 400`; the message is the generic request sentence |
| W-04 | web unit | 401 is a session failure | same | `isAdminSessionFailure(error) === true` |
| W-05 | web unit | 403 is a denial, never "not found" | same | the loader's `kind === "denied"`, never `"missing"` |
| W-06 | web unit | 404 is a genuine absence, distinct from an outage | same | 404 → `kind === "missing"`; 503 → `kind === "unavailable"` |
| W-07 | web unit | A 409 is classified by the **code**, never by prose | same | Five 409 responses with distinct codes and **identical** prose map to five distinct reasons (§9.3); the prose never reaches the message |
| W-08 | web unit | A 409 with **no** code keeps today's lifecycle behavior | same | `LIFECYCLE_CONFLICT_MESSAGE` is unchanged for the organization/lifecycle paths |
| W-09 | web unit | A 5xx / network failure is unavailable | same | `kind === "unavailable"`; status 5xx (or 503 for status 0) |
| W-10 | web unit | The normalizer refuses a malformed approval body | same | Every variant throws `AdminContractError` (502 / `ADMIN_CONTRACT_MISMATCH`) |
| W-11 | web unit | The normalizer refuses technical receipt columns | same | `idempotencyKeyHash`, `requestFingerprint`, `operationFingerprint` each throw |
| W-12 | web unit | The normalizer refuses credential material and any applicant field **beyond** the four the `application` object already carries | same | `password`, `temporaryPassword`, `credential`, `token` in the `provisioning` object, and any applicant field beyond `fullName`/`email`/`phone`/`gymName`, each throw |
| W-13 | web unit | Double-click / double-submit protection | `.../[applicationId]/_components/approve-form.test.mjs` (new) | The confirm submit and the trigger are `disabled={pending}`; a second submit cannot fire |
| W-14 | web unit | The confirm is two-step and names the consequence | same | The confirmation panel only exists after a first click; cancelling returns focus to the trigger |
| W-15 | web unit | A stale version refreshes and re-confirms, with no auto-resubmit | same + the Server Action | The confirmation closes; the action revalidates both paths; **no second API call** is issued |
| W-16 | web unit | In-progress truthfulness | same | The copy says provisioning is in progress; it does **not** say the gym is ready, the Owner can sign in, or a credential was sent; no retry button is offered |
| W-17 | web unit | No credential in the DOM | same | The normalizer rejects an illegal payload **before** any render; the output contains no `password`/`credential`/`token` |
| W-18 | web guard | The approve control is **not** rendered for a decided application | a new source-scanning guard, or `admin-shell-architecture.test.mjs` (extend) | The approve control appears **inside** the `decidable` branch; the "already decided" paragraph still exists |
| W-19 | web guard | The approve copy never claims a completed onboarding | same | The page contains none of "approved and ready", "can log in", "credentials sent", "password emailed" |
| W-20 | web unit | The retry is an **explicit** command from a **resumable** state, never an automatic resubmit | `apps/web/src/lib/api/admin.test.mjs` (extend) + the approve-form test | The retry wrapper issues exactly one `POST .../provisioning/retry`; it is only reachable from the stalled-`claimed`/`auth_pending` (lease absent or expired, and for `claimed` only when `attempt = 0`) and the resumable-`failed` (lease absent or expired, id recorded or `attempt = 0`) states; it is **not** offered while a lease is live, nor from `reconciliation_required`; a page refresh, a replayed approve command and a timer issue **no** retry call |
| W-21 | web unit | A replayed approve command reports the recorded state and does **not** progress the operation | same | The second approve returns the recorded outcome; no `POST .../provisioning/retry` is issued by the client |
| W-22 | web unit | The normalizer accepts the **full persisted vocabulary** — every status and every stage, including the recovery-only ones | same | `status` ∈ {claimed, auth_pending, finalized, failed, reconciliation_required, held} and `stage` ∈ {claimed, principal_created, finalized, organization_created, owner_created} are all accepted; a value outside those sets throws `AdminContractError`. Without this a recovery-only stage would render as a 502 |
| W-23 | web unit | The GET-not-started body is representable | same | A response whose `provisioning` is `null` normalizes without throwing; every field **inside** a non-null `provisioning` object is still required and non-null (§8.3) |
| A-01 | API unit | The approve body accepts exactly `{ decisionVersion }` | `apps/api/src/admin-approval/admin-approval.validation.spec.ts` (new — the validator lives in the new module, §12.2) | Extra keys → 400; a negative or fractional version → 400; the service is never called |
| A-02 | API e2e (in-process) | The approve route's contract: 401 / 403 / 400 / 404 / 409 | `apps/api/test/admin-applications.e2e-spec.ts` (extend) | 401 without a bearer; 403 for `owner`/`manager`/`user`/`revokedAdmin`; 400 for a bad body; 404 for an unknown id; 409 for a stale version |
| A-03 | API e2e (in-process) | The 409 answers carry the sanitized code | same | The body carries `code: "APPLICATION_DECISION_STALE"` etc., with identical prose across the five reasons (§9.3) |
| A-04 | API e2e (in-process) | The approve response carries no receipt column and no credential | same | `JSON.stringify(body)` contains none of `idempotency`, `fingerprint`, `password`, `token` |
| A-05 | API e2e (in-process) | A non-Admin identity never reaches the service | same | `service.approve` is never called for a non-Admin |
| A-06 | API e2e (in-process) | The **retry** route answers the three operation-state conflicts with the sanitized codes | same (extend the harness with a provisioning-operation stub) | A held operation ⇒ 409 `APPROVAL_HELD`; a live lease ⇒ 409 `APPROVAL_IN_PROGRESS`; a reconciliation-required operation ⇒ 409 `APPROVAL_RECONCILIATION_REQUIRED`; the approve route is never used to express those three |
| P-01 | real PostgreSQL | Approval creates **exactly one** organization, **exactly one** protected Owner and **zero** sites | `apps/api/test/admin-applications.integration.test.ts` (extend) | One `app.organizations` row with `status='provisioning'`; one unrevoked `app.staff_memberships` row with `role='owner'`; `count(app.sites) = 0` |
| P-02 | real PostgreSQL | A retry creates **no** second organization and **no** second Owner | same | The org/Owner counts are unchanged; the operation id is stable |
| P-03 | real PostgreSQL | Two concurrent approvals produce exactly one winner | same | One org, one Owner and one decision-version increment; the loser receives the **recorded outcome** (a replay), not a second decision and not an error (§4.4, §5.3 row 7) |
| P-04 | real PostgreSQL | The Owner is bound to the submitted applicant email and to nothing else | same | The membership's `auth_user_id` is the identity bound to the submitted address; no membership exists for any other address |
| P-05 | real PostgreSQL | An existing-email collision fails closed | same | No Owner membership; no organization for that request; the audit holds only ids. **The persisted state is B2-dependent** — `failed` if the provider's answer counts as known, `reconciliation_required` if it does not (§11.1's B2) |
| P-06 | real PostgreSQL | The runtime role cannot forge an Owner or a second organization | `apps/api/test/database-security.integration.test.ts` (extend) | A direct runtime INSERT of an Owner for an approved request is denied; `gymtrack_runtime` holds only the narrow new grants |
| P-07 | real PostgreSQL | A failed audit write rolls the whole decision back | same | No organization, no Owner, no operation row survives; the external side effect is recorded as a reconciliation task |
| P-08 | real PostgreSQL | The lease/attempt decision table is enforced | `apps/api/test/admin-applications.integration.test.ts` (extend), using the real operation table | A `claimed` row with **no lease** and `attempt = 0` is resumable; a `claimed` row with `attempt >= 1` is **not** resumable and moves to `reconciliation_required`; a `claimed` row with a **live** lease is refused with `APPROVAL_IN_PROGRESS`; a `failed` row with `attempt >= 1` also refuses to call the provider; a **`failed` row with a recorded principal id resumes the finalize without any provider call**; an `auth_pending` row with a **live** lease is refused with `APPROVAL_IN_PROGRESS`; no case ever produces a second principal |
| P-09 | real PostgreSQL | The principal id is **write-once** | `apps/api/test/admin-applications.integration.test.ts` (extend), with a second write attempt | A second UPDATE of `auth_user_id` is rejected by the trigger; `organization_id`, `application_id` and `claimed_decision_version` are not writable by the runtime at all; a DELETE is denied |
| P-10 | real PostgreSQL + hosted Auth | Two workers on one claimed operation produce **one** provider call | `apps/api/test/admin-applications.integration.test.ts` (extend), with two independent connections against one operation row | Exactly one `createUser`; the second worker either sees a live lease (409 `APPROVAL_IN_PROGRESS`) or, with `attempt >= 1`, moves the operation to `reconciliation_required` — never a second principal |
| H-01 | hosted browser + Auth | The Admin sees the truthful in-progress state | a new `tests/e2e/` spec | The page says provisioning is in progress — never "ready", never "credentials sent" |
| H-02 | hosted browser + Auth | A double click produces one approval | same | Exactly one `POST .../approve` on the wire |
| H-03 | hosted browser + Auth | No credential, token or password in the DOM, the network log or the screenshot | same | The rendered HTML and the captured requests contain no secret |
| H-04 | hosted browser + Auth | The credential reaches the mailbox and the Owner can change it | same | **NEEDS MAIL** — GYM-73 **D5** is OPEN |
| H-05 | hosted browser + Auth | The Owner logs in and is **not** in business operations, and is **not** on `/no-sites` | same | The Owner sees the onboarding state, not the Manager no-sites recovery |

### 10.3 The four gates, explicitly separated

| Gate | Automatable with no service? | Cases |
|---|---|---|
| (a) **No service at all** — pure Node `--test`, Vitest unit, in-process e2e with stubbed providers | **Yes** | W-01…W-23, A-01…A-06 |
| (b) **Real PostgreSQL 17** (`pnpm test:database`) | No | P-01…P-09 |
| (c) **Hosted Auth** | No | P-10, H-01…H-03, H-05 |
| (d) **Browser and/or mail** | No | H-01…H-05 |

**(b), (c) and (d) are later gates and were NOT run.** No PostgreSQL, no hosted Auth, no
mail, no browser and no dependency install was available in this phase. Nothing in this
document is database, hosted, mail or browser acceptance, and no test result of any kind
is claimed.

**(b) needs PG17, not "some PostgreSQL":** `scripts/db/verify-state.mjs:20-21` pins the
creator fixture to `serverMajor: 17` and `:45` asserts the applied creator matches the
contract, so a PG16 cluster fails the catalog gate.

**(b) also requires a migration candidate.** GYM-78's row calls for "Unique
request-org-Owner link, reserved IDs, fenced operation/stage ledger and durable credential
handoff intent; approved-request Owner INSERT policy and audit"
(`../architecture/sprint2-organization-onboarding-lifecycle.md:356`), so
`AGENTS.md:44` and `docs/database-migrations.md` apply at implementation time — including
the single applied-but-unmerged candidate procedure. **This preparation phase claims no
SQL migration slot.**

### 10.4 Shared files a future change touches (sequencing)

| File:line | Asset | Interaction |
|---|---|---|
| `apps/api/src/admin-provisioning/admin-audit.service.ts:9-15` | The closed `resourceType` union | **A shared TypeScript file** (with `apps/api/src/database/schema/index.ts`, the schema barrel). An approval event needs a new member. Extend additively; never reorder. |
| `apps/api/src/database/schema/index.ts:1-16` | The schema barrel | A new schema module must be exported here |
| `apps/api/src/database/schema/staff-memberships.schema.ts:61-66` | `staff_memberships_role_exclusive_check` | **GYM-82 coupling.** A GYM-78 Owner insert must set `role='owner'` and leave `custom_role_id` NULL, or the constraint rejects it |
| `apps/api/src/database/schema/staff-roles.schema.ts:27-60` | `staffRoles` | **GYM-82.** A GYM-78 organization must have no custom role; GYM-78 must not create roles |
| `apps/api/src/authorization/permission-catalog.ts:23-40` | `PERMISSION_CATALOG_VERSION`, the permission keys | **No new key.** Platform Admin capability is `private.platform_admins`, not a customer permission. A GYM-78 change must not add an approval permission key. **GYM-92's and GYM-93's bindings are merged** in `apps/api/src/authorization/implemented-actions.ts` (`members.*`, `memberships.*`, `plans.read`, `periods.read`, `periods.generate`, `payments.read`); that registry answers "is this key bound to a route", so GYM-78 must add nothing to it |
| `apps/api/src/customer-domain/scope/customer-scope.ts:62-131`, `:174-202` | `resolveScope`, `assertCustomerPermission` | The "no business bypass" seam. **GYM-92** owns the `memberships.*` bindings; GYM-78 must not widen them. If GYM-78 must *prove* the denial, that proof belongs in `apps/api/test/customer-scope.integration.test.ts` — coordinate the fixture rather than fork the test |
| `apps/api/src/admin-provisioning/organization-write-lock.ts:7-14` | `acquireOrganizationMutex` | The shared serialization seam; GYM-72 §C.3 requires the mutex before any eligibility read or mutation |
| `supabase/migrations/<new>` | `private.provisioning_operations` | Created by the **migration owner**; `gymtrack_runtime` must not own it (`docs/agents/database-security.md:7`). It is not shared with GYM-82/GYM-92/GYM-93, but the **migration slot** is: only one applied-but-unmerged candidate may exist at a time (`docs/database-migrations.md:25`, `:51`). `develop` carried three registered candidates — `20261019200000_membership_permissions.sql` (GYM-92), `20261019210000_staff_role_management.sql` (GYM-82) and `20261019220000_financial_permissions.sql` (GYM-93). **They were applied to shared DEV on 2026-10-22** (`docs/database-migrations.md:58-70`), so no applied-but-unmerged candidate is outstanding at this revision and the slot is free for GYM-78 to claim when its implementation applies its own migration. The slot must still be established against the actual DEV history at that time (§12.1) |

---

## 11. Decision matrix

**Method note.** GYM-72's register lists blocked tickets per decision. The "blocks GYM-78
code?" column below narrows each row against what GYM-78's *code* actually needs, using
the baseline source. Narrowing is a proposal for the product owner's conversation, **not a
decision**, and the register remains the authority until it is re-scoped.

### 11.1 The blocking rows

| ID | Question | Existing CONFIRMED rule | Remaining OPEN choice | Recommended minimal option (UNAPPROVED) | Approver | Downstream impact | Blocks GYM-78 code? |
|---|---|---|---|---|---|---|---|
| **GYM-72 D1** | What persistence shape holds the provisioning attempt, stage, reserved ids and fence? | Separate dimensions; reuse `organizations.status` (GYM-72 §B) | The exact table/column/constraint set of the operation ledger and its RLS shape | One `private.provisioning_operations` row per application, with the columns, constraints, indexes, column grants and the **write-once `auth_user_id` trigger** **as listed in §4.2** (including `claimed_decision_version`, `lease_expires_at`, `identity_origin`, the write-once pair trigger and the `credential_intent_*` columns); the **lease/attempt decision table** of §4.4; `UNIQUE(application_id)`, `UNIQUE(organization_id)`, and the **origin-scoped** principal index of §4.3a — `UNIQUE (auth_user_id) WHERE identity_origin = 'created'`, **not** a flat partial index on the principal column; FORCE RLS + narrow column grants | Architecture / security reviewer | NEW migration; NEW `apps/api/src/database/schema/provisioning-operations.schema.ts`; EDIT `apps/api/src/database/schema/index.ts`; NEW `apps/api/src/admin-approval/*`; NEW `approved_request_owner_insert` policy. **B1 also fixes the identity-cardinality option of §4.3a** (flat vs origin-scoped principal uniqueness), because it is part of the reviewed ledger shape | **YES — B1** |
| **GYM-73 D6** | What happens when the submitted email already has a verified Auth principal? | Never overwrite the password, never attach on an email match; fail closed (GYM-73 §5.1) | (a) fail-closed hold; (b) verified claim; (c) auto-link (**forbidden**) | (a) fail closed: no Owner, no credential; the Admin sees "cannot be provisioned automatically" and never an account-existence oracle. **Which persisted state it lands in — `failed` (the provider's answer is known) or `reconciliation_required` (it is not) — is part of this same open choice**, so §5.3 row 5 and P-05 are B2-dependent until it is answered | Product owner + security | The finalize branch, the operation status vocabulary, the audit event, the provisioning read response | **YES — B2** (and unexecutable until B6) |
| **GYM-73 D7** | May an approval attach a membership to an identity that already exists (and may it touch its credential)? | Do not issue a second temporary password to an existing identity (GYM-73 §5.2) | (a) reuse the existing identity with no credential change; (b) issue a reset | (a), with any credential issuance treated as a rotation + global session invalidation with a new gate generation | Product owner + security | The finalize branch, the credential handoff intent, the GYM-73 `credential_gate` interplay, the audit event. **The chosen option also fixes the identity-cardinality shape of §4.3a**: reuse requires claim 3 to be origin-scoped rather than a flat `UNIQUE (auth_user_id)`, and it must never authorise attachment from an email match (B2). Recovery of an identity this operation created is *not* reuse and is already specified | **YES — B3** |
| **GYM-72 D8** | How is an in-flight attempt stopped, given `suspend` only accepts an `active` organization? | A security stop must be fail-closed; no automatic activation after suspension | (a) a durable hold on the provisioning attempt; (b) a reviewed lifecycle extension | (a) a **server-owned hold flag on the operation row**, checked and re-checked under the org mutex before the finalize; the Admin-facing hold/resume control stays in GYM-79/80 | Product owner + architecture/security | NEW `held_at` column; the finalize pre-check; `status: 'held'` in the provisioning read | **PARTIALLY — B4** (the minimal hold flag blocks; the Admin-facing control blocks only GYM-79/80) |
| **GYM-72 D11** | Which path prefix do the new approval routes use? | Keep existing prefixes; do not rename existing consumers | Confirm the convention for *this* family | Extend the existing unversioned `/admin/applications` family; no `/v1` alias, no second application table | Architecture reviewer | `apps/api/src/admin-approval/admin-approval.controller.ts`; `apps/web/src/lib/api/admin.ts` (`ADMIN_APPLICATIONS_PATH` unchanged) | **NARROWLY — B5** (a confirmation, not a design space) |
| **B6 — the Auth-administration capability** *(no register row covers it)* | Does the provider expose admin principal creation and a lookup the API can use, and how is an unknown outcome reconciled after a crash? | Creation: **yes**, `POST /auth/v1/admin/users` (service-role). Lookup: **creation and id lookup only — there is no email lookup.** *Researched 2026-10-22 against the installed `@supabase/auth-js@2.117.2`:* `GoTrueAdminApi.getUserById(uid)` (`dist/module/GoTrueAdminApi.d.ts:430`) and `listUsers(params?: PageParams)` with `page`/`perPage` only (`:356`, `dist/module/lib/types.d.ts:1925-1932`); the list call is `GET /admin/users?page&per_page` with no filter parameter (`dist/module/GoTrueAdminApi.js:432-437`). Admin sign-out by user id is also absent (GYM-73 §1). | **(1) Creation and duplicate detection need no lookup:** `createUser` refuses an address that already exists, and the exact status/code is the narrow environment fact **B6b**. **(2) Unknown-outcome reconciliation (B6a)** is a mechanism choice, and it needs **provenance**, not just existence: (a) a server-owned correlation tag written into `app_metadata` at creation time and matched on a bounded enumeration — the only option that proves *this* operation created the principal; (c) no automatic path — every unknown outcome stays `reconciliation_required` for an owner-approved operator step. **Matching by email is not an option:** after an unpersisted create, a hit shows only that *some* identity holds that address — it cannot distinguish this operation's creation from an unrelated pre-existing identity or a concurrent one — so it must never authorise recovery, and it is not an attach either (B2 refuses attach). Keeping the enumeration server-side avoids disclosure; it does not create provenance | (c) is the fail-closed default and needs no provider capability; (a) is the strongest automatic path, adds one metadata field and is the only one that can be automatic | B6b: environment owner (deployed duplicate-email response shape + that the secret key is deliverable). B6a: architecture/security + product owner |
| **B7 — the Auth-admin adapter transport** (GYM-73 **D8**) | Raw `fetch` to `/auth/v1/admin/users`, or an SDK dependency in the API? | The adapter **shape** is specified by GYM-73 §2/§2.1 (server-only secret, read once via `ConfigService`, fail closed, never exposed) | The transport | Raw `fetch`, mirroring `current-auth-account.service.ts:30-39`, so the API gains **no** Supabase dependency (`AGENTS.md:52`) | Architecture reviewer | `apps/api/src/auth-admin/*`; `apps/api/package.json` (unchanged under this option) | **YES — B7**, but **only for the adapter module** — not for the operation ledger, the SQL design or the API contract |
| **B8 — the organization slug derivation** *(no register row covers it — §11.3)* | How is the unique `app.organizations.slug` derived from the free-text submitted `gym_name`? | `app.organizations.slug` is globally unique (`organizations.schema.ts:8`); `gym_name` is a public free-text field | (a) a deterministic derivation with a stable discriminator; (b) a review queue for collisions | (a), decided together with B1 so the derivation is part of the reviewed operation-ledger shape. Until it is decided, a slug collision moves the operation to **`failed`** with a safe code — the outcome is known and the operation stays resumable **when the principal id is recorded (or `attempt = 0`)** (§5.3 row 18) — and the approval never renames a foreign organization to force the insert | Product owner + architecture reviewer | The finalize's organization INSERT (§4.4 step 4); §5.3 row 18; the migration's slug derivation | **YES — B8** (the finalize cannot insert an organization without it) |

### 11.2 The rows that do **not** block GYM-78 code

| ID | Why it does not block | Where it does block |
|---|---|---|
| GYM-72 **D2** (activation actor/event) | A zero-site organization cannot be activated by any path (`admin-lifecycle.service.ts:74-75`) | GYM-80/88 |
| GYM-72 **D3** (first-site fields) | GYM-78 creates zero sites | GYM-80 |
| GYM-72 **D4** (business duplicates) | **Answered 2026-10-19** (`../demo-requests.md:18-24`); GYM-78 handles one application → one org + one Owner and never links by email. The GYM-72 register still shows it OPEN because that document was left unchanged | GYM-76/77/88 (product behaviour only) |
| GYM-72 **D5** (wording/scheduling) | **Answered 2026-10-19** (`../demo-requests.md:22-24`); no scheduling is promised | GYM-76/88 |
| GYM-72 **D6** (provisioning/suspended reads) | GYM-78 provisions; it grants no reads | GYM-79/80/87/88 |
| GYM-72 **D7** (rejection reversal / notice) | The approval route accepts **only** `pending`, mirroring today's reject (`admin-applications.service.ts:177`); GYM-78 adds no reopen path | GYM-76/77 (product) |
| GYM-72 **D9** (legacy invitations/cutover) | The approval reserves a **new** organization id, so no legacy invitation can target it | GYM-87/88 |
| GYM-72 **D10** | The umbrella hand-off to GYM-73 | Only through D6 and D7 |
| GYM-73 **D8** (trusted-server boundary) *as a whole* | The adapter **shape** is already specified in GYM-73 §2/§2.1, so it does not block the operation ledger, the SQL design or the API contract. Only the **transport choice** inside it is open, and that is recorded as **B7** (§11.1) | The adapter module (§12.2), the config-repo secret delivery and GYM-79 |
| GYM-73 **D13** (password generation) | Only blocks under the option "GYM-78 issues the temporary password", which §7.3 recommends against | GYM-79 |
| GYM-73 **D1–D4, D5a, D9–D12, D14** | Expiry, single-use, reissue, recovery, the Auth mailer, change path, session proof, `/v1/me/context` allowlist, Admin gate scope, DB gate backstop | GYM-79/80 |

### 11.3 A gap this preparation found that no register row covers

**Organization slug derivation.** `app.organizations.slug` is globally unique
(`apps/api/src/database/schema/organizations.schema.ts:8`) while `gym_name` is a
free-text public field. `AdminProvisioningService.createOrganization` maps the collision
to `ConflictException('Organization slug already exists')`
(`apps/api/src/admin-provisioning/admin-provisioning.service.ts:179-181`), so two
applications named alike would collide on `23505`. **PROPOSED:** a deterministic
server-side derivation that includes a stable discriminator, reviewed together with D1.
**This gap should be added to the GYM-72 register, and it is recorded as blocker **B8**
(§1.1, §11.1).**

---

## 12. File-by-file implementation plan (change list only)

**Nothing in this list is implemented, and no line of it may be written before §1.1 is
closed.** The list exists so a later worker knows the exact seams.

### 12.1 SQL (one forward migration, GYM-78 claims the migration slot at implementation time)

| Change | File | Notes |
|---|---|---|
| NEW | `supabase/migrations/<timestamp>_provisioning_operations.sql` | The private operation table + its RLS/grants + the **write-once `auth_user_id` trigger** (§4.2) + the `approved_request_owner_insert` policy on `app.staff_memberships` (§4.2, §3.3). The table is created by the **migration owner**; `gymtrack_runtime` must not own it, be superuser, be BYPASSRLS or inherit a privileged role (`docs/agents/database-security.md:7`) |
| UNCHANGED | every existing migration | Applied SQL is never rewritten; no dashboard mutation |

**Sequencing constraint (not owned by GYM-78).** The repository keeps **one**
applied-but-unmerged schema candidate at a time (`docs/database-migrations.md:25`, `:51`).
The earlier staged GYM-77 review cutover — the expand step
`20261019170000_demo_request_receipts.sql` and the correcting step
`20261019180000_admin_application_review_isolation.sql`
(`docs/database-migrations.md:71-74`) — **has already been applied to shared DEV**, and
the runbook now records the full DEV history, which ends at
`20261019220000` (`docs/database-migrations.md:58-70`). The staged cutover is therefore no
longer the holder of the slot, and **no applied-but-unmerged candidate exists at this
revision**: GYM-92's `20261019200000`, GYM-82's `20261019210000` and GYM-93's
`20261019220000` were applied to DEV on 2026-10-22 and are already merged, so every
version DEV has applied is merged and every registered version is applied. A
merged-but-unapplied version would be the mirror image of a slot candidate, not one: the
slot rule covers a migration applied to DEV whose SQL/checksums are **not** yet merged,
which its owner must clear by merging it (`docs/database-migrations.md:51`).

Two separate requirements follow, and they are not the slot:

1. **Version ordering.** GYM-78's new migration must be registered after
   `20261019220000`, the highest registered version at this revision. It must not reuse a
   version, and it must not rewrite a registered migration.
2. **Application order.** GYM-78 must re-establish the actual DEV history before applying
   anything of its own (`docs/database-migrations.md:25`, `:114-121`, `:159-162`) rather
   than assume it still ends where this document last observed it, and the registered
   versions are applied in order. When GYM-78 applies its own migration ahead of its merge, that
   migration becomes the single applied-but-unmerged candidate and GYM-78 owns clearing
   it. GYM-78 must not change another ticket's SQL, grants or staging to make its own
   preparation pass. GYM-78's implementation ticket must claim the slot explicitly; **this preparation
phase claims no SQL migration slot.**

### 12.2 API

| Change | File | Notes |
|---|---|---|
| NEW | `apps/api/src/database/schema/provisioning-operations.schema.ts` | Drizzle mapping of the new private table, following the `privateSchema` pattern (`demo-requests.schema.ts:11`) |
| EDIT | `apps/api/src/database/schema/index.ts` | Add the export (the file currently ends at `:16`) |
| NEW | `apps/api/src/admin-approval/admin-approval.controller.ts` | The approve / provisioning-read / retry routes; the same guard stack as `admin-applications.controller.ts:35-36` |
| NEW | `apps/api/src/admin-approval/admin-approval.service.ts` | The orchestrator: claim → external → finalize; the retry path; the collision branch |
| NEW | `apps/api/src/admin-approval/admin-approval.validation.ts` | `adminApproveBody`, delegating to the existing `adminDecisionVersion` (`admin-applications.validation.ts:99-108`) |
| NEW | `apps/api/src/admin-approval/admin-approval.module.ts` | Imports `AuthModule`, `PlatformAdminModule`, `AdminProvisioningModule` (for the exported `AdminAuditService`, `admin-provisioning.module.ts:12`) and the future Auth-admin adapter module |
| NEW | `apps/api/src/auth-admin/` | The trusted Auth administration adapter (§7.2) — GYM-73 §2 shape; the transport choice is OPEN under D8 |
| EDIT | `apps/api/src/admin-provisioning/admin-audit.service.ts:9-15` | Add an approval-operation `resourceType` — **one of the shared files** (§10.4). Extend additively; never reorder. |
| EDIT | `apps/api/src/app.module.ts` | Register the new module (the pattern at `:37`) |
| UNCHANGED | `apps/api/src/admin-applications/**`, `apps/api/src/admin-provisioning/admin-provisioning.service.ts`, `apps/api/src/admin-lifecycle/**`, `apps/api/src/owner-invitations/**`, `apps/api/src/database/schema/{organizations,staff-memberships,sites,audit-events,demo-requests}.schema.ts` | GYM-78 reuses them; it does not fork them |
| UNCHANGED, but edited by GYM-92 and GYM-93 | `apps/api/src/customer-domain/**`, `apps/api/src/authorization/**` | GYM-78 reuses them and does not fork them, but they are **no longer untouched by other tickets**: GYM-92 added the cross-resource co-grant block, `isCustomerPermissionEffective` and the `memberships.*` bindings, and GYM-93 added the same-resource `alsoRequire` enforcement on reads plus the `periods.*`/`payments.read` bindings in `implemented-actions.ts`. A future GYM-78 change must be based on the merged content, not on this document's line numbers for those two trees |

### 12.3 Web

| Change | File | Notes |
|---|---|---|
| EDIT | `apps/web/src/lib/api/admin.ts` | The path builders, the body builder, the endpoint wrappers, the provisioning normalizer, the `AdminApprovalConflictError`, and the code-based classification (§8.3, §9.3). `ADMIN_APPLICATIONS_PATH` stays unchanged. |
| NEW | `apps/web/src/app/admin/applications/[applicationId]/_actions/approve-application.ts` | The Server Action, mirroring `reject-application.ts` |
| NEW | `apps/web/src/app/admin/applications/[applicationId]/_components/approve-form.tsx` | The two-step confirm Client Component, mirroring `reject-form.tsx` |
| EDIT | `apps/web/src/app/admin/applications/[applicationId]/page.tsx` | Move the approve control **inside** the `decidable` branch; render the provisioning state. **The control stays disabled in this phase.** |
| UNCHANGED | `apps/web/src/app/admin/applications/page.tsx`, `_components/application-queue.ts`, `application-queue-load.ts`, `_components/reject-form.tsx`, `_actions/reject-application.ts`, `apps/web/src/lib/api/server-api.ts`, `apps/web/src/lib/api/admin-access.ts`, `apps/web/src/app/admin/layout.tsx`, `apps/web/src/lib/auth/start-routing.ts`, `apps/web/src/app/no-sites/page.tsx` | Existing behavior is preserved |

### 12.4 Suggested sequence (PROPOSED, not a decision)

1. Close **B1** (D1) — the operation-ledger shape, including the lease/attempt decision
   table and the write-once `auth_user_id` rule — and **B5** (D11) — the route
   convention. Nothing is written before these.
2. Close **B8** — the organization slug derivation — together with B1, because the
   finalize cannot insert an organization without it.
3. Close **B2** and **B3** (GYM-73 D6/D7) with the product owner and security, and
   resolve **B6** (the provider capability) — these determine the finalize branch.
4. Close **B4** (D8) for the minimal server-owned hold flag.
5. Close **B7** (the Auth-admin adapter transport) before implementing the adapter module
   (§12.2). It does not gate the operation ledger or the SQL design.
6. Write the migration candidate; register it per `docs/database-migrations.md`; do not
   apply it to shared DEV without the migration owner's slot and receipt — and sequence it
   **after** the staged GYM-77 review cutover is reconciled (§12.1).
7. Land the **API's 409 code vocabulary** (§9.3) **before** the cases that assert it,
   then implement the Drizzle mapping, the module, the service and the validation; then
   the API e2e cases (A-01…A-06).
8. Implement the real-PostgreSQL cases (P-01…P-09) against the disposable harness, and
   the hosted-Auth concurrency case (P-10).
9. Only then add the **web** branch that classifies on those codes (§9.3 sequencing).
10. Implement the web client contract, the Server Action, the form and the guards
    (W-01…W-23). **Enable the Approve control last**, and only once the API contract is
    proven.
11. Hosted browser and mail acceptance (H-01…H-05) — the last gate, on a deployed SHA.
    **H-04 depends on GYM-73 D5b** (the application-sender decision; D5a, the Auth mailer,
is never on the credential path), so it cannot start before
    that decision is closed.

---

## 13. Preparation-phase Definition of Done — coverage

| GYM-78 preparation criterion | Answered by | Verdict |
|---|---|---|
| Source-backed inventory/file map reflecting develop `ebf4d16`, including GYM-77's `/admin/applications` routes and the disabled Approve | §2, §8.1, §8.2, §17 | **Met.** Every row cites `path:line` at the baseline SHA, re-verified after the GYM-92/82/93 merges. The reviewers' citation audit sampled ~175 citations in the first three rounds (~70 + ~60 + ~45) and a further ~60 in rounds 4–9 — **~235 in total** — and found **one** wrong range (`staff_memberships_role_exclusive_check`), which was corrected — see R1-7 |
| Required decisions, approvers and exact blocking edges are explicit; no recommendation, merged design or Done status is treated as policy approval | §1.1, §1.2, §1.3, §11 | **Met.** Eight blockers named (B1–B8), with the non-blocking set separated. Each blocker names its register row, or states that no register row covers it (B6, B8) |
| Proposed endpoint, state/claim/idempotency/uniqueness, SQL ownership and Auth adapter contracts are concrete enough for a later worker without implementing them | §4, §7, §8.3 | **Met** |
| Every DB/Auth/mail failure boundary has a recovery and concurrency case; legacy invitation race and protected Owner constraints are covered | §3, §5, §6 | **Met.** 18 failure/concurrency rows; the four blocked rows are marked as such |
| Test plan reuses the named existing suites; no fabricated runtime proof | §10 | **Met.** The five named API suites plus the web Admin tests are inventoried with what they assert; the four gates are separated; **no result is claimed** |
| Independent review checks source fidelity, decision gaps, minimal scope and feasibility; documentation link/diff checks pass | §14, §17 | **Met.** 23 rounds of independent review are recorded in §14.1 with every finding and its resolution; the link check resolves 11/11 relative links and the diff check reports 1 file / 2023 insertions (§14.2). The refresh at `ebf4d16` re-verified every citation that names a file the GYM-92/82/93 merges changed and is recorded in §17 |
| Handoff includes baseline, commit, file changes, unresolved decisions and the proposed implementation sequence; reports **preparation complete / implementation blocked**, not GYM-78 Done | §12, §14, §15 | **Met** |

**GYM-78 is NOT Done.** The product issue remains open; its implementation is blocked by
B1–B8.

---

## 14. Review record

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
| Source baseline | `ebf4d165660f726ebff0133967719715eeefdd6b` (`origin/develop`, fetched 2026-10-21). The preparation revision was written at `5904c7cb198754cda93fd2efbc9ef7f4a217e524`; §17 records the refresh that moved it |
| Branch | `docs/78-approval_provisioning_plan` |
| Worktree | `/home/ubuntu/gymsas-gym78` |
| Files changed | `docs/implementation/gym-78-approval-provisioning-plan.md` (new; the only file this branch adds, and the only file it edits) |
| Commit chain | `64282ce978b0a6449ad56873742cef4743da4863` — the packet as reviewed by R1 and R2 (round 1). `605e4c8f4025085d2972f03d5b882e41b61c16ef` — the round-1 fixes, re-reviewed by R1′ and R2′ (round 2). `4b5d124849273430ca787947f48d5566d8a436b0` — the round-2 fixes, verified by R1″ and R2″ (round 3). `fb00365a8768f2109bed46cf2b2faef11e01b85e` — the round-3 fixes, verified by R1‴ and R2‴ (round 4). `4582c6186639d5847aa7454c4ff857f7de2eda78` — the round-4 fixes, verified by R1⁗ (round 5). `34f12c09bce15426cbda98670c0eece5480a48b3` — the round-5 fixes, verified by R1⁗⁗ (round 6). `26135f70841562fc0d2240e3277dac0b75f4ca02` — the round-6 fixes, verified by R1⁗⁗⁗ (round 7). `e7661824361d395113de61cf96b8c1be00f30307` — the round-7 fixes, re-reviewed by R1⁗⁗⁗⁗ and R2⁗⁗⁗⁗ (round 8). `c762efe6a484d50ce52242741da5f4d641145f40` — the round-8 fixes, verified by R1⁗⁗⁗⁗⁗ (round 9). `ffe9f61eb050615e3d272f109647c39f2831f6c8` — the round-9 fixes, verified by R1⁗⁗⁗⁗⁗⁗ (round 10). `6cc7140e71a350f95562a396a0b763c65e875a88` — the round-10 fixes, re-reviewed by R1⁗⁗⁗⁗⁗⁗⁗ and R2⁗⁗⁗⁗⁗⁗⁗ (round 11). `729c16cf8dc4e205eb9947148b98ca605f443ba8` — the round-11 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗ (round 12). `0776872803272c270deff14997403d915515c643` — the round-12 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 13). `e7849b30eef994745f8e98cd0fe77f7158037c0f` — the round-13 fixes, re-reviewed by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ and R2⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 14). `802f335695d498847adf7c8929169323ed31eacf` — the round-14 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 15). `fdb6fd280eef2c242118faa2ae861c5997e3f8b5` — the round-15 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 16). `4a78ec725996557d814c4477922651ed7dd4df8b` — the round-16 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 17). `91115452e46289452679292b8755676c34d4944f` — the round-17 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 18). `562c657d69c62c2292762348bd27924b12306e46` — the round-18 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 19). `0f31a39e244a414ac3da4a26b6c84bdd1beb806b` — the round-19 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 20). `414e794ba0cbe59c07b43b842a25f8eaeb18856d` — the round-20 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 21). `4f2deccded39f89c8b8e92f8b026267a81ef089f` — the round-21 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 22). `17c9a95bed530a9acdc89e1f8f10723658916a9d` — the round-22 fixes, verified by R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗ (round 23). The commit that carries this record applies the round-23 fixes and the round-23 record; its SHA and the round-24 verification verdict are reported in the task handoff |
| Reviewer verdicts | R1: **APPROVE WITH FIXES**, 8 blocking findings, all fixed. R2: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R1′: **APPROVE WITH FIXES**, 10 blocking findings, all fixed. R2′: **APPROVE WITH FIXES**, 7 blocking findings, all fixed. R1″: **APPROVE WITH FIXES**, 13 blocking findings, all fixed. R2″: **APPROVE WITH FIXES**, 5 blocking findings, all fixed. R1‴: **APPROVE WITH FIXES**, 9 blocking findings, all fixed. R2‴: **APPROVE WITH FIXES**, 12 blocking findings, all fixed. R1⁗: **APPROVE WITH FIXES**, 9 blocking findings, all fixed. R1⁗⁗: **APPROVE WITH FIXES**, 7 blocking findings, all fixed. R1⁗⁗⁗: **APPROVE WITH FIXES**, 9 blocking findings, all fixed. R1⁗⁗⁗⁗: **APPROVE WITH FIXES**, 7 blocking findings, all fixed. R2⁗⁗⁗⁗: **APPROVE WITH FIXES**, 5 blocking findings, all fixed. R1⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 6 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 5 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 5 blocking findings, all fixed. R2⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 7 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 3 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R2⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 2 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 5 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 4 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 3 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 3 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 2 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 2 blocking findings, all fixed. R1⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗⁗: **APPROVE WITH FIXES**, 2 blocking findings, all fixed. See §14.1 |
| Implementation status | **Blocked** by B1–B8 (§1.1, §1.2) |
| Product issue status | **Not Done.** GYM-78 stays open. |
| Deferred evidence | Real PostgreSQL (PG17) acceptance, hosted Auth, mail, browser, CI on the final SHA, and independent code/SQL review of the future implementation |
| Explicitly not done | No Approve enablement, no production behavior, no credential issuance, no migration authored or applied, no Auth/provider/mail/RBAC activation, no database connection, no deployment, no product decision taken. **This MR publishes the document for review**; its merge state is recorded in the MR and the issue, never assumed here (§17). The *feature* is neither implemented nor approved |

### 15.1 What a later worker must not infer from this document

- That any OPEN decision has been answered. Recommendations are labelled **UNAPPROVED**.
- That any route name, response shape, table name, column name or status code is fixed.
  They are proposals.
- That the SQL is safe. **No migration was authored, no SQL was executed, and no
  restricted-runtime acceptance was run.** The RLS/grant reasoning in §2.4 and §3.3 is
  read from the migration files, not from a live catalog.
- That the Auth administration capability exists. It does not (§1.2, §7.1).
- That the organization will be operational after approval. It will not be: zero sites
  means `activate` cannot succeed (`admin-lifecycle.service.ts:74-75`).

---

## 16. Linked documents

| Document | Relationship |
|---|---|
| [GYM-72 — Sprint 2 organization onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) | The design gate. D1–D11, the T1–T13 transition table and the E failure matrix. **Its register still shows D4/D5 OPEN, although both were answered on 2026-10-19** (see `../demo-requests.md:18-24`) |
| [GYM-73 — Temporary-password onboarding security contract](../security/gym-73-temporary-password-onboarding.md) | The security gate. D1–D14 (the mail decision split into D5a, the Auth mailer, and D5b, the application sender), the capability matrix, the trusted-server boundary and the gate design. **Its register is entirely OPEN** |
| [GYM-76 — Public Book a Demo requests](../demo-requests.md) | The approved D4/D5 answers and the public intake contract that produced `private.demo_requests` |
| [GYM-77 — Platform Admin reviews and rejects applications](https://linear.app/egawilldoit/issue/GYM-77) | The implemented `/admin/applications` boundary this plan extends |
| [Database security](../agents/database-security.md) | RLS, grants and the restricted-runtime rules |
| [Database migrations](../database-migrations.md) | The migration runbook and the single applied-but-unmerged candidate procedure |
| [Architecture and design](../agents/architecture-and-design.md) | The design rules a future implementation must follow |
| [Testing and debugging](../agents/testing-debugging.md) | The focused-check matrix and the four evidence gates |
| [Task workflow](../agents/task-workflow.md) | Verification and handoff duties |
| [CONTEXT.md](../../CONTEXT.md) | Domain vocabulary |

---

## 17. Refresh record (2026-10-21)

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

## 18. Decision-packet repair (2026-10-22)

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

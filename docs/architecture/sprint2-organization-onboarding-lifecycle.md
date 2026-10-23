# Sprint 2 organization onboarding lifecycle (GYM-72)

Status: **design register; decision state per row and §H.** Product decisions recorded 2026-10-22 and 2026-10-23 are listed in §H.1; technical resolutions made by GYM-78/79 are separated in §H.2. Current implementation status and gaps are summarized in §A.1. GYM-72 D6/D7 are decided; GYM-73's D10 decisions are resolved in its owning register.
This document records decisions and design; it is not evidence of delivery.

## Authority and evidence

- [GYM-72](https://linear.app/egawilldoit/issue/GYM-72) defines this design gate;
  [GYM-71](https://linear.app/egawilldoit/issue/GYM-71) defines Sprint 2 scope.
- [Round 1 Q1–Q14 decision index](https://linear.app/egawilldoit/document/gymtrack-sprint-2-round-1-confirmed-decisions-q1-q14-b36a036e188a)
  is the retrieved approved business reference. It explicitly describes itself as
  an index of the original v2.0 artifact, not the full 45 KB document. That original
  artifact was not available in this checkout; discrepancies require product review.
- **Historical source inspection baseline:** fetched `origin/develop`,
  `16bc1f9e6b0d4a7c7e67539a805f65108b792f13`. The ticket's `14d71289` is historical.
  Section A records that earlier Wave 1 comparison; later implementation is reconciled
  in §A.1. Neither source inspection certifies deployed code, hosted Auth or DEV SQL.
- **CONFIRMED** means an explicit Round 1 answer. **DERIVED** denotes a security or
  consistency requirement. **PROPOSED / OPEN** requires the named approval before
  dependent implementation; it is not a new product answer.

Follow [architecture guidance](../agents/architecture-and-design.md),
[database security](../agents/database-security.md),
[migration workflow](../database-migrations.md) and
[delivery controls](../simple-delivery.md). Keep the existing modular API,
identity transactions, organization mutex and versioned SQL history.

## A. Implemented behavior versus approved target

Repository links below are relative to this document and resolve against its branch.
The following table is a **historical Wave 1 baseline**, not a description of current
Sprint 2 implementation. The baseline SHA above identifies the inspected source version.

| Concern                | Observed Wave 1 source                                                                                                                                                                                                                                             | Confirmed Sprint 2 delta / unresolved boundary                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization creation  | [Admin provisioning](../../apps/api/src/admin-provisioning/admin-provisioning.service.ts) creates a `provisioning` organization, requiring name/slug; currency defaults to MAD, timezone to Africa/Casablanca                                                      | Q1/Q3: dashboard approval automatically provisions one organization and one protected Owner; application submission grants nothing                                          |
| First site             | [Controller](../../apps/api/src/admin-provisioning/admin-provisioning.controller.ts) requires JWT plus `PlatformAdminGuard`; service validates name, optional timezone inherited from organization, with no organization-status restriction on Admin site creation | Q4: approved Owner creates first site after password change; no Admin/default site in this new flow; required form fields remain OPEN                                       |
| Activation authority   | [Lifecycle controller](../../apps/api/src/admin-lifecycle/admin-lifecycle.controller.ts) is Admin-only; [service](../../apps/api/src/admin-lifecycle/admin-lifecycle.service.ts) locks organization and requires at least one site and exactly one unrevoked Owner | Preserve readiness invariants; Sprint 2 activation actor/event remain OPEN; approval cannot activate a zero-site organization                                               |
| Organization states    | [Schema](../../apps/api/src/database/schema/organizations.schema.ts): `provisioning`, `active`, `suspended`; activate accepts provisioning or suspended, suspend only active                                                                                       | Reuse these states; applicant, provisioning-job and credential progress belong to separate records                                                                          |
| Owner account          | [Invitation acceptance](../../apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts) binds current confirmed Auth email and token; inserts Owner, consumes invite and audits atomically                                                            | Q2/Q12: initial password emailed to submitted address, mandatory change, exactly one protected Owner; GYM-73 must prove security/identity handling                          |
| Owner uniqueness       | [Staff schema](../../apps/api/src/database/schema/staff-memberships.schema.ts) has a partial unique index for at most one unrevoked Owner                                                                                                                          | Exactly one is a successful-provisioning and activation invariant; the index alone does not prevent revoking/deleting the last Owner or confer all future Owner protections |
| Provisioning context   | [MeService](../../apps/api/src/me/me.service.ts) returns organization/role/status, but no operational sites for provisioning Owner or Manager                                                                                                                      | Add a separate minimal, server-derived onboarding indication; empty `sites` alone cannot identify first-site readiness                                                      |
| Business authorization | [Customer scope](../../apps/api/src/customer-domain/scope/customer-scope.ts) resolves live membership/site, rejects non-active writes; existing read rules do not universally reject provisioning                                                                  | New onboarding capability must grant no ordinary business operations; preserve legacy read contracts rather than silently changing them                                     |
| Sign-in routing        | [Start policy](../../apps/web/src/lib/auth/start-routing.ts) prioritizes pending invitation, then Admin/staff workspace; no password gate                                                                                                                          | Add trusted credential gate and Owner bootstrap routing in downstream tickets, coordinated with legacy cutover                                                              |
| No-site screen         | [Current page](../../apps/web/src/app/no-sites/page.tsx) is recovery for active unassigned Managers; dashboard retains provisioning workspace                                                                                                                      | Owner first-site setup is a distinct journey, not a repurposed Manager denial page                                                                                          |
| Identity/RLS           | [JWT verifier](../../apps/api/src/auth/supabase-jwt.service.ts), [database service](../../apps/api/src/database/database.service.ts), restricted runtime and FORCE RLS                                                                                             | Preserve these boundaries; neither client selection nor JWT business-role claims authorize onboarding                                                                       |

### A.1 Current implementation reconciliation

The following source implementation was inspected at baseline
`ede9b73a44da649a9c228b2cf1ae1069d9ba39d9` (the documentation series base):

| Ticket | Current source behavior | Evidence |
|---|---|---|
| GYM-78 approval/provisioning | Admin approval provisions one organization and protected Owner through a fenced operation; it starts with zero sites. Admin provisioning read/retry and credential reissue commands are implemented. | [Admin approval controller](../../apps/api/src/admin-approval/admin-approval.controller.ts), [service](../../apps/api/src/admin-approval/admin-approval.service.ts) |
| GYM-79 credentials | A live credential gate, onboarding status and password-change API are implemented; initial/reissued credentials use the application-owned Resend sender. GYM-73 decisions govern expiry, repeat sign-in, reissue and email collision. After credential completion the gate allows normal authorization; current customer scope permits scoped reads in provisioning, so it does not enforce D6's no-business-access rule for new provisioning users. | [Credential controller](../../apps/api/src/credentials/credentials.controller.ts), [gate](../../apps/api/src/auth/credential-gate.service.ts), [customer scope](../../apps/api/src/customer-domain/scope/customer-scope.ts), [GYM-73 §§7.1–7.3](../security/gym-73-temporary-password-onboarding.md#71-owner-decisions-recorded-2026-10-22) |
| GYM-77 application decisions | Admin rejection is conditional on pending status and decision version, and writes an audit event. Rejection sends no automatic email; a rejected application cannot be reopened or reversed. | [Admin applications controller](../../apps/api/src/admin-applications/admin-applications.controller.ts), [service](../../apps/api/src/admin-applications/admin-applications.service.ts) |
| GYM-80 first site/activation | The approved Owner can create the first site during provisioning after the credential change; activation is internal and follows the approved readiness conditions. | [Owner onboarding controller](../../apps/api/src/owner-onboarding/owner-onboarding.controller.ts), [service](../../apps/api/src/owner-onboarding/owner-onboarding.service.ts) |
| GYM-87 cutover | Public `/signup` redirects to legacy invite account creation; legacy invitation issuance is retired while valid existing invitations retain their prior acceptance/expiry behavior. | [Signup page](../../apps/web/src/app/signup/page.tsx), [legacy account eligibility](../../apps/api/src/owner-invitations/owner-invitation-account.service.ts), [invitation service](../../apps/api/src/owner-invitations/owner-invitations.service.ts) |
<<<<<<< HEAD
| GYM-83 staff creation | A live Owner creates one custom-role staff member with zero or more active sites through `POST /staff`. The API reserves a principal id, creates the Auth identity outside the database transaction, then finalizes the membership, site assignments, credential gate, delivery intent and audit atomically. A stable idempotency key plus request fingerprint makes retries safe; provider `unknown` is durably recorded and reconciled before any retry. Zero sites yields no site-scoped access while organization-wide grants still apply; an existing profile email fails closed before an identity is created. | [Staff controller](../../apps/api/src/staff/staff.controller.ts), [write service](../../apps/api/src/staff/staff-write.service.ts), [creation SQL](../../supabase/migrations/20261023020001_staff_creation.sql) |
=======
| GYM-83 staff creation | A live Owner creates one custom-role staff member with zero or more active sites through `POST /staff`. The API reserves a principal id, creates the Auth identity outside the database transaction, then finalizes the membership, site assignments, credential gate, delivery intent and audit atomically. A stable idempotency key plus request fingerprint makes retries safe; provider `unknown` is durably recorded and reconciled before any retry. Zero sites yields no site-scoped access while organization-wide grants still apply; an existing profile email fails closed before an identity is created. | [Staff controller](../../apps/api/src/staff/staff.controller.ts), [write service](../../apps/api/src/staff/staff-write.service.ts), [creation SQL](../../supabase/migrations/20261023000001_staff_creation.sql) |
>>>>>>> 771de6b (chore(gym-89): order the assignment migration after GYM-83)
| GYM-89 staff reassignment | An Owner previews one exact replacement custom role and complete site set, then confirms the reviewed intent. The intent binds the actor, gym, membership `assignment_revision`, proposed role and a digest of that role's stored permissions. Confirmation rechecks live revision/role-permission state, replaces the role link, revokes removed site grants and inserts new ones, advances the revision and audits the before/after identifiers in one organization-serialized transaction. A no-op is stable; a replayed or stale intent conflicts. Legacy Managers are refused rather than silently converted. | [Staff controller](../../apps/api/src/staff/staff.controller.ts), [write service](../../apps/api/src/staff/staff-write.service.ts), [assignment SQL](../../supabase/migrations/20261023030000_staff_assignment_editing.sql) |

These are repository-source observations only. They do not certify hosted deployment,
Auth/mail configuration, DEV migration application or functional QA; those are separate
delivery and acceptance evidence. The design requirements and historical Wave 1 notes
below should not be read as saying these four implementation slices are still pending.

### Existing HTTP contracts (not proposed routes)

- `GET/POST /v1/admin/organizations`, `GET/PATCH /v1/admin/organizations/:organizationId`.
- `GET/POST /v1/admin/organizations/:organizationId/sites`,
  `GET/PATCH /v1/admin/organizations/:organizationId/sites/:siteId`.
- `GET /v1/admin/organizations/:organizationId/readiness`,
  `POST /v1/admin/organizations/:organizationId/activate`,
  `POST /v1/admin/organizations/:organizationId/suspend`.
- [Owner invitation controller](../../apps/api/src/owner-invitations/owner-invitations.controller.ts)
  retains its Admin organization-scoped issuance/list/revoke contracts;
  [acceptance controller](../../apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts)
  exposes `POST /v1/staff-invitations/resolve` and `/accept`.
- [Context controller](../../apps/api/src/me/me.controller.ts): `GET /v1/me/context`.
  Customer routes remain unprefixed: see [customer contract](../customer-domain-api-contract.yaml)
  and [financial contract](../payment-periods-api.yaml). Financial source currently
  provides reads and period generation, not cash collection/reversal HTTP commands.

The command names below are **design contracts**, not necessarily literal endpoint
names. Existing consumers retain their established paths. Historical note: the
GYM-78 implementation resolved D11 by extending the existing unversioned
`/admin/applications` family without adding `/v1` aliases or renaming existing
routes; see §H.2.

### SQL evidence and limits of current guarantees

- [Access foundation](../../supabase/migrations/20260930120000_auth_access_foundation.sql)
  defines the partial unique active-Owner index;
  [security foundation](../../supabase/migrations/20261001100914_database_security_foundation.sql)
  defines self-membership/site context visibility and FORCE RLS.
- [Admin reconciliation](../../supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql)
  provides Admin organization/site policies. Its runtime grants are **not** all
  column-scoped: `app.organizations` and `app.sites` both carry table-level
  `GRANT SELECT, INSERT` (`GRANT SELECT, INSERT ON app.sites TO gymtrack_runtime`),
  and only `UPDATE` is column-scoped (`GRANT UPDATE (name, timezone, updated_at)`).
  Because the table-level `INSERT`/`SELECT` grants already exist, any newly added
  permissive policy applies to `gymtrack_runtime` with no further grant, so the
  bootstrap barrier must be the narrow policy plus an insert guard, never a
  withheld grant. Its Admin site INSERT policy does not require an active
  organization; the customer-business suspended-write restriction must not be
  misreported as a universal prohibition on all existing privileged Admin writes.
- [Lifecycle access](../../supabase/migrations/20261002180000_add_organization_lifecycle_commands.sql)
  allows scoped Admin Owner-count reads and grants status UPDATE. Readiness and
  allowed lifecycle transitions are currently checked by the API service, not a
  database constraint proving all activation prerequisites on every raw UPDATE.
- [Invitation issuance](../../supabase/migrations/20261002181000_owner_invitation_runtime_access.sql)
  authorizes an Admin `INSERT` of the *invitation* itself
  (`admin_staff_invitations_insert` on `private.staff_invitations`), bound to live
  Platform Admin identity, a `provisioning` organization and no active Owner; it
  does **not** insert an Owner membership.
  [Acceptance](../../supabase/migrations/20261002182000_accept_owner_invitation.sql)
  binds token digest and the current confirmed email to the recipient Owner
  membership (`invitation_recipient_owner_insert` on `app.staff_memberships`); the
  invoker trigger rejects runtime Owner INSERT outside provisioning. The API
  obtains confirmation/current email from Auth before entering this SQL scope.
- [Customer policies](../../supabase/migrations/20261004120849_customer_memberships.sql)
  require live role/site access for reads and additionally active organization for
  writes. Provisioning reads are not uniformly forbidden today. New initialization
  checks must cover the applicable new-principal policy branches as well as API
  authorization; simply adding a restrictive-looking permissive policy is insufficient.

PostgreSQL trusts the runtime connection's transaction-local identity setting;
it does not independently verify a Supabase JWT. Retain both API verification and
RLS/constraints rather than presenting either as a substitute for the other.

## B. Separate state dimensions and transitions

The following labels describe separate lifecycle dimensions, not new values for
`organizations.status`. GYM-78/79/80 implement these records and flows additively:

| Dimension                 | Logical values / facts                                                             | Trust and ownership                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Application decision      | pending, rejected, approved; immutable submitted address and versioned decision    | Private request data; Admin decides; visitor cannot inspect or mutate decisions                              |
| Provisioning attempt      | not started, in progress, succeeded, failed/reconciliation required                | Backend operation ledger linked uniquely to request; stable reserved org/Auth references and attempt version |
| Credential delivery       | pending, submitted to provider, delivered if supported by evidence, failed/unknown | GYM-73/79; delivery receipt is not proof of password change or mailbox ownership                             |
| Credential initialization | change required, completed; 72-hour expiry, repeat sign-in and Admin-only rotating reissue decided in GYM-73 | Server-owned verified Auth-user binding and credential generation; never editable user metadata              |
| Site setup                | zero persisted sites, first-site reference committed                               | Existing `app.sites`; durable first-site command receipt; not derived from filtered context sites            |
| Organization lifecycle    | provisioning, active, suspended                                                    | Existing organization state; no parallel active flag or artificial combined status                           |

An internal approval decision may be durably committed before external provisioning
finishes. UI must display **approval accepted — provisioning pending/failed**;
it must not report completed approval/onboarding with no Owner. Successful approval
means one linked org and Owner, never merely changing a request label. GYM-78
implements this orchestration; its route, ledger and failure matrix are recorded in
the GYM-78 plan.

All database transitions and their audit/receipt are atomic. External Auth/mail calls
run outside database transactions; claim work first and finalize with a fenced attempt
version. Retry rechecks authorization and persisted progress, never trusts UI state.

| ID  | From → event → result                                                                                  | Authorized actor and preconditions                                                                                              | Allowed operations after transition                                                                | Failure, retry and audit contract                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | No application → submit → pending                                                                      | Anonymous visitor; four Q1 fields validated, bounded input and abuse protection                                                 | Submit only; no Auth creation, tenant membership or public PII lookup                              | Persist request and minimal event atomically; technical same-key/same-body replay returns neutral receipt; separate submissions per resolved D4 (`docs/demo-requests.md`)                                           |
| T2  | pending → reject → rejected                                                                            | Live Platform Admin; expected request version; dashboard action                                                                 | Admin review; no provisioning                                                                      | Atomic decision/audit; same decision replay returns existing outcome; competing approve/reject loses with conflict; no automatic email and no reopen/reversal; a fresh submission follows existing D4 duplicate rules                                  |
| T3  | pending → approve → approved + provisioning in progress                                                | Live Platform Admin; expected version; unique operation per request; no conflicting final decision                              | Admin sees progress; applicant still has no tenant access                                          | Atomically claim, reserve identifiers and audit approval intent; retries resume same operation; no browser-supplied Owner identity                                                                                     |
| T4  | approved/in progress → Auth/DB stages complete → succeeded + org provisioning + one Owner + zero sites | Trusted orchestrator for recorded Admin command; bound submitted email, approved identity policy, no existing conflicting Owner | Minimal authenticated onboarding only; credentials still gated                                     | Auth call outside tx; org/membership/link/gate/delivery intent committed together; unique links and Owner index; completion audit; uncertain Auth result reconciled before retry                                       |
| T5  | in progress → stage failure → failed/reconciliation required                                           | Same backend operation; safe stage code and durable references                                                                  | Admin recovery view; no operational access                                                         | Record non-secret failure and attempt; bounded retry with same IDs after rechecking Admin authority/approval/hold; never reset to pending or silently delete Auth identity                                             |
| T6  | succeeded + credentials pending → mail attempt → submitted/delivered or failed/unknown                 | Trusted credential service; exactly linked Owner; approved generation and delivery design from GYM-73                           | Login when actual credential available; still only initialization allowlist                        | Audit generation/delivery IDs, not password; provider acceptance is not delivered; timeout reconciles receipt or approved reissue, no blind resend of an unavailable plaintext password                                |
| T7  | change required → initial sign-in → change still required                                              | Verified Auth identity matching protected Owner; GYM-73 validity rules                                                          | Minimal onboarding status, credential change and logout only; Admin-only rotating reissue is an operator command, not self-service recovery; no business operations | Repeat sign-in is allowed until change or 72-hour expiry; expired gates deny; old/fresh JWT cannot bypass; failure remains recoverable and secret-free                                                               |
| T8  | change required → verified password change → completed, zero sites                                     | Verified bound identity; trusted proof of successful provider change, generation/version matches; no client completion boolean  | Onboarding status + first-site command if eligible; no ordinary business access while provisioning | GYM-73/79 define crash between provider update and gate commit, session invalidation and safe recovery; audit completion only after proof; do not require a successful old password on retry                           |
| T9  | provisioning + zero sites → create first site → provisioning + committed site                          | Approved protected unrevoked Owner; credential change completed; no hold; zero sites under org mutex; valid approved fields     | Read own setup receipt/status; wait for activation or invoke approved activation path              | Site + receipt + audit atomic; same-key/same-body replay returns original site if still authorized; different second submission conflicts; no implicit activation claim                                                |
| T10 | provisioning + site → activate → active/operational                                                    | Internal activation after password change, exactly one active Owner, a site and no hold (D2 DECIDED)                             | Existing business operations under live role/site/RLS, not blanket access                          | GYM-80 checks readiness and hold under the organization mutex and records activation; existing legacy Admin lifecycle endpoint retains its own conflict contract                                                       |
| T11 | active → suspend → suspended                                                                           | Existing live Platform Admin via lifecycle command                                                                              | Existing scoped historical reads; no business writes or bootstrap                                  | Atomic state/audit under org mutex; repeat legacy call currently conflicts; racing write serializes; no bootstrap reactivation                                                                                         |
| T12 | suspended → reactivate → active                                                                        | Existing Admin authority; current readiness plus applicable new-onboarding gates                                                | Ordinary live permissions only after successful reactivation                                       | Preserve explicit Admin action and audit; site/password completion must never reactivate suspension automatically                                                                                                      |
| T13 | onboarding in progress → security stop → onboarding held (org remains non-operational)                 | Server-owned operation hold (technical mechanism resolved); no Admin hold/resume command is exposed in the inspected API | At most explicitly safe status/recovery; no site create, credential issue or activation            | Approval finalization, credential issuance and first-site activation enforce the recorded hold; an operator command to set or clear it is not present in the inspected API. Organization suspension is a separate lifecycle state                         |

```mermaid
flowchart TD
  A[Application pending] -->|Admin rejects| R[Rejected - no tenant]
  A -->|Admin approval| P[Approved - provisioning in progress]
  P -->|Failure| F[Reconciliation required]
  F -->|Same operation retry| P
  P --> O[Org provisioning - one Owner - zero sites]
  O --> C[Credentials pending / delivered]
  C --> W[Initial password change required]
  W -->|Verified change| Z[Owner first-site setup]
  Z --> S[Site committed - awaiting activation]
  S -->|Internal activation after approved readiness| V[Organization active]
  V -->|Admin suspends| X[Organization suspended]
  X -->|Explicit Admin reactivation and readiness| V
```

This diagram is a happy-path projection of separate states. It does not imply a
single DB enum, atomic Auth+SQL+email, email-delivery proof, or an approved activation trigger.

## C. Owner-only first-site bootstrap contract

**DERIVED security contract; implemented by GYM-80 after product gates close.**

1. **HTTP/API:** verify JWT through existing guard, extract identity only from
   `CurrentUser`, validate unknown input with an allowlist. Requested organization
   identifies a target only. Never accept actor, role, approval status, credential
   completion, membership ID or Admin capability from browser as authority.
2. **Application service:** resolve live unrevoked Owner membership for that exact
   organization, protected Owner linkage to the successful approved application,
   completed credential generation and org `provisioning`. Refuse missing approval,
   staff/Manager, foreign Owner, revoked Owner, active/suspended org and held attempt.
   An Admin without that Owner relationship cannot use this Owner command. Reuse
   validation and insert/audit building blocks, not an Admin controller impersonation.
3. **Transaction:** use `withIdentityWrite`, keep all queries on its `tx`, take the
   existing `acquireOrganizationMutex` before checking eligibility/count or mutating.
   Owner has no organization UPDATE privilege, so do not reuse an Admin `FOR UPDATE`
   lock by widening grants. Re-read states after lock. Persist command receipt,
   immutable request fingerprint, first-site reference and audit together. All site
   writers, activation, security holds and Owner mutation paths must share this
   serialization protocol; use a consistent request-before-organization lock order
   when both scopes are involved. No Auth/mail calls inside this transaction.
4. **RLS and integrity:** add a narrow Owner first-site INSERT policy and only needed
   setup SELECT, backed by server-owned approval/credential/hold state and live self
   membership. No site UPDATE/DELETE, staff INSERT, organization-status UPDATE or
   customer-domain grants follow from bootstrap. Keep FORCE RLS, non-owner/non-BYPASSRLS
   `gymtrack_runtime` and no browser-role business grants. RLS policies combine with
   OR by default: a new policy must not broaden legacy business predicates.
5. **Race defense at DB boundary:** an INSERT policy with `NOT EXISTS(site)` alone
   does not prevent two concurrent inserts. GYM-80 enforces the mutex and fresh
   zero-site test for direct runtime inserts as well (for example a narrow invoker
   trigger), and constrain receipt/resource linkage. Do not add a unique organization
   index on all sites: existing gyms legitimately have multiple sites. Test under
   the actual runtime login with independent connections, not only API mocks.
6. **Policy feasibility:** design non-recursive dependencies for policy lookups and
   receipt returning; no policy should require SELECT of the just-inserted site
   only while count is zero. Scope setup reads to the verified relationship and
   committed first-site reference. A caller-set GUC is context, not approval proof.
   If a definer helper is unavoidable, justify owner/search path/EXECUTE restrictions
   and abuse tests separately; no blanket privilege escalation.

Bootstrap never grants Members, Plans, Memberships, Payments, period generation,
staff/role administration or creation of a second Owner. The credential gate blocks
business access while the initial change is required. After credential completion,
the gate allows normal authorization. The inherited customer-domain contract permits
scoped Owner/Manager reads for non-active organizations and denies writes until
activation; Manager site choices are omitted for provisioning/suspended states. D6
decides that established staff retain current scoped historical reads in suspended
gyms, while new provisioning users have only credential, setup, status and recovery
routes, with no business access. Current source does not yet enforce that provenance
distinction after a new Owner completes the credential change. The authorization
change is a separately scoped implementation delta; this design document does not
implement it.

### Minimal onboarding read and route

GYM-79/80 implement a server-derived onboarding status and first-site command. The
status exposes only the current account's required step, selected authorized
organization, own committed site receipt and safe retry state. No application PII,
credential or raw token. It distinguishes zero physical sites from `MeService`'s
intentionally omitted operational sites; an outage is unavailable, never zero/no-access.

Credential initialization gates every protected business operation server-side,
including direct HTTP with an existing JWT. `/start` selects authentication, required
password change, suspension/hold, eligible Owner site setup, pending activation, or
normal workspace. Pending legacy invitation cannot override the new credential gate
or bypass approval after cutover. Dual Admin/staff choice and authorized multi-org
selection remain; GYM-73 defers automatic reuse/attachment of existing identities.
`/no-sites` retains its Manager semantics.

## D. Readiness and activation ownership

The existing readiness is **siteCount >= 1 AND activeOwnerCount = 1**. Here
"active Owner" means `revoked_at IS NULL`, not "already completed password change".
Do not equate delivery, Auth login or an empty context site list with readiness.

The readiness gate already settles one boundary the ticket asks about: **Admin
activation cannot precede the first site.** `AdminLifecycleService.activate`
evaluates `siteCount >= 1` itself, so a zero-site organization cannot be activated
by Admin, by a system activation command, or through the Owner bootstrap
capability. Q4 is therefore order-consistent with current code: credentials, then
the Owner's first site, then activation.

For newly approved Sprint 2 organizations, derived readiness additionally requires
successful approved request linkage, the same protected Owner, verified first
password-change completion and no security hold. The site must be committed in
the same organization. No invented `site.isActive` field or guessed required address
is part of this contract. Legacy orgs do not acquire fabricated application records.

**D2 DECIDED (2026-10-22):** activation is internal after first-site
commit, using the existing lifecycle rules and mutex. GYM-80 implements this
activation command. Never grant Owner
the existing Admin endpoint, impersonate an Admin or use service-role SQL. Any
system authority requires a narrow reviewed database authorization path with
auditable initiator/causation; the current Admin-only RLS does not provide one.

Readiness checks and mutation must run together under the organization mutex,
with a conditional status update and audit. A retry after activation returns the
recorded new-workflow result without a second transition event; do not silently
change the existing Admin API's `409` on already-active activation. If site commit
and activation are separate, display awaiting activation and retry the activation
command safely. Approval, login and email delivery can never activate zero sites.

Legacy reactivation stays an explicit Admin command. Suspension wins over any
asynchronous setup/activation continuation; no automatic `suspended -> active`.

## E. Failure, concurrency and recovery matrix

Each row is a required acceptance scenario, not a claim that current code handles
the new flow. Audit stores correlation/resource IDs, actor or trusted service
causation, prior/result state, timestamp and safe reason; never passwords, tokens,
raw request bodies or provider errors. Denials use separate sanitized security
telemetry where transaction rollback would discard a mutation audit.

| Scenario                                               | Security invariant and deterministic outcome                                                                          | Safe recovery / evidence                                                                                                                                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate applications                                 | Technical retry is distinct from two business requests; no public account/email-existence oracle; no approval implied | Same-key/body retry collapses; distinct submissions remain separate. D4 in `docs/demo-requests.md` confirms no email deduplication or uniqueness policy                                          |
| Double Admin approval or approve/reject race           | One request decision/version wins, one org and protected Owner linkage                                                | Atomic claim and unique request/operation linkage; loser returns current result or conflict; audit decision once                                                                                    |
| Two provisioning workers                               | Stale worker cannot finalize or issue competing credentials; at most one resulting org/Owner                          | Durable stage checkpoints, leased claim with fencing version, unique org/request/identity references; reconcile stale external completion; audit attempts                                           |
| Auth creation succeeds, SQL fails                      | Auth principal alone gains no tenant/business access; no duplicate principal or unsafe deletion                       | Persist correlation before external call; reconcile exact provider identity/reference before retry; GYM-73 defines quarantine/compensation; never delete a possibly pre-existing/multi-org identity |
| SQL succeeds, email fails                              | Org remains provisioning, one Owner, change-required gate retained; no activation or claim of delivered email         | Durable delivery intent/receipt after SQL commit; approved reissue strategy with generation invalidation; Admin sees failure without credential disclosure                                          |
| Request times out after commit                         | Unknown response does not imply rollback or authorize a new resource                                                  | Re-read safe operation status / same idempotency key and fingerprint; replay resolves existing resource under fresh permissions                                                                     |
| First-site submitted twice                             | One first site, receipt immutable; a different second command cannot become multi-site creation                       | Same-key/body replay returns original; same key/different body or second distinct submission conflicts; compare original receipt, count, audit                                                      |
| Conflicting site details / concurrent Admin site write | At most one accepted bootstrap transition; no unintended extra site or overwritten details                            | Shared org mutex plus DB insert guard; if legacy Admin created a site first, reconcile setup status and refuse new bootstrap insert; D3 determines field validation                                 |
| Existing email/Auth collision                          | No reset, attachment or takeover of an unrelated/global account solely from matching email                            | GYM-73 resolves fail-closed handling: mark delivery failed, do not attach/overwrite; a verified claim path is not implemented. Audit conflict reference, not password or public account existence                                        |
| Legacy invitation replay or pending token              | Cannot create second Owner or bypass approved acquisition; no implicit migration of an invite to approval             | Retain consumed/revoked history; GYM-87 server + RLS cutover; test live/expired/revoked/replayed links under old/new deployment combinations                                                        |
| Owner logs in while provisioning                       | Login is not operational authorization; same JWT cannot bypass change/site/activation gate                            | Show actual pending step; minimal status/logout/recovery allowlist; no redirect to Manager no-sites screen                                                                                          |
| Suspension / hold during onboarding                    | Pending work cannot make gym operational or continue credential/site grants after security stop                       | Recheck org and hold under mutex/attempt fence before finalization, delivery/reissue and activation; D8 resolves the durable hold state and enforcement, but no Admin hold/resume command is exposed; no automatic resume                                     |
| Cross-tenant/site or wrong role                        | No resource, PII, idempotency response or bootstrap grant exposed to foreign Owner, staff or unapproved applicant     | Reauthorize original tenant on every replay/read; negative HTTP and direct restricted-role SQL tests with two tenants; generic scoped errors                                                        |
| Audit/receipt write fails                              | No partial SQL success reported and no unaudited site/Owner/activation mutation                                       | Inject DB failure; all associated rows roll back. External side effect remains a recorded reconciliation task, never falsely claimed rolled back                                                    |

## F. Compatibility, migration and rollout contract

- Reuse `app.organizations`, `app.sites`, staff membership and lifecycle services;
  no reset, copied lifecycle, second site table or edits to historical migrations.
  Existing site names are not unique per organization; duplicate bootstrap handling
  must not impose a new general site-name uniqueness rule without review.
- Keep current Owner/Manager membership, site scope, active/suspended historical
  data access and Owner-only plan writes. New-user credential gates need explicit
  enrollment/provenance; absence of a new credential row must not lock out every
  historical account or grant access to a newly created incomplete account.
- Preserve [workspace lifecycle distinctions](../staff-workspace-lifecycle.md),
  JWT verifier, callback code exchange, login/logout and private no-store API transport.
  Existing code has no full password-recovery UI; GYM-73/79 must define it rather
  than claim that preserving login also delivers recovery.
- Legacy Admin Lite provisioning/site/lifecycle endpoints remain functional before
  cutover. Q4 replaces Admin-first-site behavior **for new approved applications**;
  Admin site creation must not quietly satisfy that new flow. GYM-87 implements the
  provenance cutover while preserving legitimate legacy/multi-site administration.
- The existing invitation `INSERT` grant lets a Platform Admin create an
  *invitation*; recipient acceptance lets the invited identity insert *its own*
  Owner membership. Neither path authorizes an Admin to insert the applicant as
  Owner for a dashboard-approved request. GYM-78 needs a narrow approved-request
  provisioning path, not fake invitation GUCs, broad staff grants, a migration
  connection or an Auth admin key used as business authorization.
- Preserve current one-unrevoked-Owner index and provisioning-only runtime Owner
  INSERT trigger; new protected-Owner semantics must also constrain mutation/deletion
  paths and their interaction with GYM-75/85. No ownership transfer in Sprint 2.
- Add request/operation/credential/receipt structures only in implementation tickets,
  with FORCE RLS, narrow column grants, nonrecursive policies and Drizzle mappings.
  Public request submission must be a validated, limited API operation; do not grant
  `anon`/`authenticated` direct business-table access or public request SELECT.
- Introduce additive schema first, then compatible API and web behavior. Keep new
  acquisition disabled until approval, credential enforcement, first-site readiness
  and legacy cutover are available together. Test old web/new API and new web/old API:
  unsupported setup must fail safely, never bypass the gate. Final flag/config names
  and operational owner belong to implementation/delivery review, not this document.
- GYM-87 implements the decided cutover: outstanding valid legacy invitations are
  grandfathered through their existing expiry; issuance is retired. Direct provider
  signup creates identity only. Preserve callback contracts and invitation audit
  data; hosted Auth settings and rollout still require environment evidence.
- Rollback of web/API does not undo SQL or approval. Keep schema backward compatible;
  disable new acquisition safely and retain initialization enforcement during
  recovery. Never deploy an old API that ignores credential gates for newly created
  principals. Use forward SQL fixes, not dashboard mutation or migration rewrites.
- Shared DEV application requires the migration owner, single applied-but-unmerged
  candidate, reviewed committed SQL, registration/catalog/checksums and apply receipt
  per the migration runbook. No hosted apply or configuration write in GYM-72.

## G. Downstream implementation handoff

This table records the historical implementation plan, not current delivery status.
See §A.1 for the merged GYM-78/79/80/87 source. Acceptance and hosted certification
remain separate. The final HTTP paths and response shapes were set by implementation;
do not infer them from this earlier plan.

| Ticket                                                | Expected code / contract changes                                                                                                                                     | Additive database work                                                                                                                                                 | Security and acceptance boundary                                                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [GYM-76](https://linear.app/egawilldoit/issue/GYM-76) | Public home/request form and validated, rate-limited request submission module; four Q1 fields; neutral success/error/retry                                          | One private application table, submitted snapshot, decision version, technical replay receipt and minimal events; restricted insertion path, no public reads           | D4/D5 policy gates; mobile/keyboard and timeout tests; no Auth/org/member creation; anonymous direct SELECT/guessed-ID denial                                                    |
| [GYM-77](https://linear.app/egawilldoit/issue/GYM-77) | Extend existing `/admin` and server-only Admin adapter; queue/detail/reject; live PlatformAdminGuard; GYM-78 adds the approve/provisioning commands                                  | Reuse request table; decision version/actor/time and audited conditional transitions, narrow Admin grants if not in GYM-76                                             | T2 approve/reject race; non-Admin PII denial; D7 rejection/resubmission gates; no fake approval                                                                                  |
| [GYM-78](https://linear.app/egawilldoit/issue/GYM-78) | Trusted approval orchestrator using existing provisioning/lifecycle components; separate Auth admin adapter; operation status/retry; no site creation                | Unique request-org-Owner link, reserved IDs, fenced operation/stage ledger and durable credential handoff intent; approved-request Owner INSERT policy and audit       | Uses the recorded GYM-72/73 decisions; T3–T6 and failure matrix; exactly one org/Owner on retries, no email collision takeover, no business bypass; successful result reports zero sites          |
| [GYM-79](https://linear.app/egawilldoit/issue/GYM-79) | GYM-73-approved credential/email service, password-change/recovery journey, server allowlist and `/start` gate; real delivered-email evidence                        | Server-trusted initialization generation/state, safe delivery metadata/receipts; no plaintext credential storage; scoped RLS and compatible legacy enrollment          | GYM-73 expiry/reissue/session/shared-identity gates; T6–T8; direct API old JWT denial, provider/DB failure recovery, no credential leakage                                       |
| [GYM-80](https://linear.app/egawilldoit/issue/GYM-80) | Owner first-site page and logical bootstrap command; reuse site validation/insert seam; trusted onboarding context; reuse activation domain rule with approved actor | Existing sites plus narrow setup SELECT/INSERT policies, insert concurrency defense, first-site receipt/resource link, activation authorization only after the recorded D2 rule | D2/D3/D6/D8 gates; T9/T10/T13; two-connection race, cross-tenant/staff/initial-password/suspended denial; preserve Manager no-sites; accurate awaiting-activation state          |
| [GYM-87](https://linear.app/egawilldoit/issue/GYM-87) | Reconcile `/signup`, `/invite`, `/start`, callback and Admin creation flows; server-enforced provenance/cutover, preserve existing login                             | Conditional additive provenance/cutover rules; outstanding valid legacy invitations grandfathered to expiry (no data drop or Auth-table reset)                                                | D9 outstanding-token policy and coordinated rollout; replay/direct old endpoint tests, new-flow Admin site bypass denied, old/new client/API skew and safe recovery              |
| [GYM-88](https://linear.app/egawilldoit/issue/GYM-88) | Hosted browser/API/email certification, including wider RBAC/staff dependencies outside GYM-72                                                                       | No new product schema; verify applied versions/checksums/catalog and runtime role                                                                                      | Actual web/API SHA, email receipt, controlled synthetic tenants, restricted-role denials, all onboarding failure paths, CI association and product acceptance; no PROD inference |

GYM-73 §§7.1–7.3 resolve the credential product/security decisions referenced here.
GYM-74/custom RBAC and GYM-75/retention remain separate gates;
this ticket must not implement their child tickets or grant staff new permissions.

### Required executable acceptance specifications

Extend existing boundaries rather than adding tests that merely assert prose:

- [Admin HTTP tests](../../apps/api/test/admin-provisioning.e2e-spec.ts): live-role
  guard outcomes, scoped validation and response contracts for added commands.
- [Database security acceptance](../../apps/api/test/database-security.integration.test.ts):
  actual restricted login, FORCE RLS on all added private/business tables, no browser
  grants, no missing-identity/session leakage, atomic audit/receipt rollback, preserved
  readiness and invitation replay behavior.
- [Customer scope acceptance](../../apps/api/test/customer-scope.integration.test.ts)
  plus Member/Plan/Membership/payment suites: approved-but-initializing principal
  denied direct reads/writes as specified, legacy active access retained, suspended
  historical access retained, no bootstrap grant leaks into business operations.
- New operation integration cases with independent SQL connections: each E-matrix
  race, same-key/body replay, changed body conflict, stale worker fencing, suspended
  replay denial and direct runtime INSERT cannot create second bootstrap site.
- [Start routing tests](../../apps/web/src/lib/auth/start-routing.test.mjs),
  [proxy policy tests](../../apps/web/src/lib/auth/proxy-routing.test.mjs),
  [workspace routing tests](../../apps/web/src/lib/ui/staff-workspace-routing.test.mjs):
  credential gate, correct Owner setup, no Manager loop, unknown/malformed/outage
  states, pending legacy invitation, dual roles, multi-org and fresh access changes.
- GYM-88 browser/mail: hard refresh/direct navigation, tab/account switch, expired
  link, wrong email identity, failed/reissued credential mail, interrupted setup,
  keyboard/mobile, no secrets in screenshots/traces and truthful recovery.

**GYM-33 needs an additional Sprint 2 journey.** Its legacy Admin → site → invite →
activation certification cannot prove approval → credentials → forced change →
Owner site → activation. Keep its remaining Wave 1 evidence and GYM-44 customer
acceptance distinct; GYM-88 records the new path and explicitly cross-references
unfulfilled legacy checks rather than closing them by association.

## H. Decision register and delivery gates

Security-derived proposals above are reviewable implementation constraints, not
additional Q1–Q14 answers. No OPEN item becomes confirmed by merging this document.

| ID / decision                                         | Current evidence                                                                                                            | Proposed resolution                                                                                                                                        | Status                     | Required approver / blocked tickets                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------- |
| Q1/Q3 acquisition and decision channel                | Round 1 Q1/Q3                                                                                                               | Request four fields; dashboard Admin approval/rejection; no public gym signup                                                                              | CONFIRMED                  | Preserve; GYM-76/77/78/87                                              |
| Q2/Q4 credentials then first site                     | Round 1 Q2/Q4                                                                                                               | Email initial password, forced change, Owner creates site; no Admin default                                                                                | CONFIRMED                  | Preserve; GYM-78/79/80; technical proof GYM-73 required                |
| Q12/Q13 protected Owner                               | Round 1 Q12/Q13; current partial unique Owner index                                                                         | Exactly one protected Owner on successful provisioning/activation; no transfer                                                                             | CONFIRMED                  | Preserve; GYM-78/80/87; mutation protection review alongside GYM-75/85 |
| D1 separate lifecycle dimensions                      | Existing three org states; GYM-72 criteria                                                                                  | Separate private request, operation, credential and setup progress; reuse organization state                                                               | **RESOLVED — technical** (H.2) | Architecture/security reviewer; GYM-76/78/79/80                  |
| D2 activation readiness, actor and event              | Current Admin activation needs site + exactly one Owner; Q4 order                                                           | Internal activation after changed credential, exactly one active Owner, a site and no hold; see H.1                                                        | **DECIDED 2026-10-22** (H.1) | Product owner; implemented by GYM-80                               |
| D3 minimum first-site fields                          | Current API name required, timezone optional/inherited; organization default Africa/Casablanca                              | Name only; inherit `Africa/Casablanca`, allow valid timezone override; see H.1                                                                            | **DECIDED 2026-10-22** (H.1) | Product owner; implemented by GYM-80                               |
| D4 business duplicates                                | Distinct submissions are persisted; technical idempotency is separate                                                       | No email deduplication; only same-key/same-body technical retries collapse (`docs/demo-requests.md`)                                                        | **RESOLVED 2026-10-19**    | Product owner; recorded in GYM-76 / `docs/demo-requests.md`             |
| D5 actual demo scheduling and wording                 | Request form is not a calendar booking                                                                                       | Receipt confirms a request for review; no appointment, calendar or approval promise (`docs/demo-requests.md`)                                               | **RESOLVED 2026-10-19**    | Product owner; recorded in GYM-76 / `docs/demo-requests.md`             |
| D6 provisioning and suspended reads                   | Existing API allows role/site-scoped legacy reads in nonactive orgs; writes are denied. The credential gate allows a new onboarding identity after password change; Manager context omits sites in provisioning/suspended | Established staff retain current scoped historical reads in suspended gyms. New provisioning users have only credential, setup, status and recovery routes, with no business access. Current source still permits inherited scoped reads for a credential-completed new Owner in provisioning; that authorization gap needs a separate implementation change. | **DECIDED 2026-10-23** | Product owner; implementation gap for GYM-79/80 follow-up |
| D7 rejection notice / reversal                        | Q3 confirms rejection; existing conditional decision accepts pending only and audits the transition                                                   | No automatic email on rejection; rejection cannot be reopened or reversed. A fresh submission follows existing D4 duplicate rules. Current rejection path matches these choices. | **DECIDED 2026-10-23** | Product owner; current GYM-77 source |
| D8 security stop before activation                    | Existing suspend accepts active only                                                                                        | Server-owned operation hold checked before finalization; no Admin hold/resume command is exposed in the inspected API; no automatic activation after suspension | **RESOLVED — technical mechanism** (H.2) | GYM-78/79/80 source; GYM-88 hosted certification                       |
| D9 outstanding invitations and legacy cutover         | Current recipient RLS/acceptance can create first Owner for legacy provisioning org                                         | Grandfather outstanding valid invitations to expiry, retire new issuance, and prevent new acquisition bypass; no data deletion                               | **DECIDED 2026-10-22** (H.1) | Product owner; implemented by GYM-87; hosted evidence GYM-88        |
| D10 temporary-password safety and existing identities | GYM-73 §§7.1–7.3 records owner-approved credential behavior and technical resolutions                                            | 72-hour expiry; repeat login until password change or expiry; Admin-only reissue; application-owned Resend; email collision fails closed with no attachment/overwrite | **RESOLVED in GYM-73**     | See owning register §§7.1–7.3; no new product question                 |
| D11 new-route versioning and prefixes                 | Existing Admin routes are `/v1/admin/...`; customer routes have no `/v1`; this ticket must not rename them                   | Keep existing prefixes; new logical commands pick paths under a convention reviewed here, not assumed "unversioned"                                        | **RESOLVED — technical** (H.2) | Architecture reviewer; GYM-76/77/78/79/80/87                           |
| D12 organization slug derivation                      | `app.organizations.slug` is globally unique; `gym_name` is a public free-text field (`docs/implementation/gym-78-approval-provisioning-plan.md` §11.3) | A deterministic name-based derivation with a stable discriminator, decided with D1                                                             | **RESOLVED — technical** (H.2) | Product owner plus architecture reviewer; GYM-78                        |
| D13 Auth-administration capability                    | The API had no admin principal lookup and no creation capability; GoTrue accepts a custom principal id and an app_metadata correlation in one transaction (`supabase/auth` `internal/api/admin.go`) | Creation plus a recovery read by the reserved principal id; no email lookup and no blind create after an unknown outcome                          | **RESOLVED — technical + source capability** (H.2) | Architecture/security reviewer plus environment owner; GYM-78/79      |

### H.1 Owner decisions recorded (2026-10-22 and 2026-10-23)

The product owner recorded D2/D3/D9 in the GYM-78 thread on 2026-10-22 and D6/D7
for this design on 2026-10-23.
They are **product (or product/security) choices**. A decision here is not
evidence of delivery, and it does not close a technical row.

| Row | Owner decision | Consequence |
|---|---|---|
| **D2** | Activation is internal and happens only after the credential was changed, exactly one active Owner exists, the organization has a site, and no hold stands. | GYM-80 implements internal activation after readiness; GYM-78 provisions with zero sites. |
| **D3** | The first site carries a name only. The organization timezone (`Africa/Casablanca`) is inherited, with an optional valid timezone override. | GYM-80 implements first-site creation under these fields. |
| **D9** | **Grandfather** outstanding legacy invitations through their existing expiry; retire issuance. | GYM-87 implements the cutover; GYM-78 reserves a fresh organization id for every approval, so legacy invitations cannot target an approved application's organization. |
| **D6** | Established staff retain current scoped historical reads in suspended gyms. New provisioning users have no business access and may use only credential, setup, status and recovery routes. | Current source allows a credential-completed new Owner in provisioning to pass the credential gate and inherit scoped reads; implement this provenance restriction in a separately scoped change. |
| **D7** | Rejection sends no automatic email; a rejected application cannot be reopened or reversed. A fresh submission follows existing D4 duplicate rules. | Current GYM-77 rejection is a conditional, audited pending-to-rejected transition with no notification or reopen route. |

D4 and D5 were confirmed on 2026-10-19 in the GYM-76 thread
(`docs/demo-requests.md`). D6/D7 are decided above. GYM-73 D10 is resolved in its
owning register and is cross-referenced here; it is not a new product question.

### H.2 Technical resolutions recorded by the GYM-78 implementation (2026-10-22)

These are **architecture/implementation choices**, authorized by the GYM-78
task. They are not owner product decisions and are not presented as policy.

| Row | Resolution | Evidence |
|---|---|---|
| **D1** | One private `provisioning_operations` row per application, carrying the reserved organization and principal ids, stage/status, lease/fence, write-once principal and the credential-delivery intent. The reserved principal id is the immutable correlation. | `supabase/migrations/20261019230000_provisioning_operations.sql`; `docs/implementation/gym-78-approval-provisioning-plan.md` §4.2 |
| **D8** | The stop is a server-owned `held_at`/`held` state on the operation row and is enforced by provisioning, credential issuance and first-site paths. No Admin hold/resume command was found in the inspected API; the database state does not establish an operator control. | Same migration and plan §5.2–§5.3; [Admin approval controller](../../apps/api/src/admin-approval/admin-approval.controller.ts), [credentials controller](../../apps/api/src/credentials/credentials.controller.ts), and service checks. |
| **D11** | Extend the existing unversioned `/admin/applications` family: approve, provisioning read and provisioning retry. No `/v1` alias, no route renamed. | `apps/api/src/admin-approval/admin-approval.controller.ts` |
| **D12** | Deterministic slug `<normalized name>-<12 hex of the operation id>`, with a fallback name for an empty normalization. | `apps/api/src/admin-approval/provisioning-identifiers.ts` |
| **D13** | Server-only admin adapter: create with the reserved UUID plus `app_metadata` operation correlation; read back by reserved id; no email lookup; no blind recreate. Native `fetch`, no SDK. | `apps/api/src/auth-admin/`; upstream `supabase/auth` `internal/api/admin.go` read as source evidence. |

### H.3 Environment evidence

**None for this implementation.** No hosted Auth, mail, PostgreSQL, catalog
generation, browser, deployment or CI artifact was observed in the GYM-78
implementation worktree. The upstream source reading in D13 is not a deployed
capability test; the hosted round trip remains a parent/environment gate.

### GYM-72 acceptance coverage
| Acceptance criterion                                   | Evidence in this design                         | Verdict                                                            |
| ------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------ |
| Named actors, operations, states, failure/retry        | B transition table T1–T13; E failure matrix; GYM-78/79/80 source in A.1 | PASS as specification; implementation exists for GYM-78/79/80, while GYM-88 hosted certification remains separate |
| Current versus Round 1, no duplicate migration/reset   | A source comparison, F compatibility, G handoff | PASS; no applied SQL rewritten by GYM-78                          |
| Owner bootstrap at zero sites without business access  | C layered checks, T7–T10, G negative tests; GYM-78 finalize    | Satisfied as design; current implementation does not provide a bootstrap path without business access, and D6's provisioning read restriction remains a separate implementation gap. The [GYM-72 TNR report](../qa/GYM-72-TNR-REPORT.md) records historical legacy coverage only and is not bootstrap proof; separately blocked PG17 security-suite cases remain distinct |
| No unapproved/wrong-Owner/suspended operational access | C API/service/tx/RLS contract; E races; T11–T13 | Design invariant recorded; D6's no-business-access rule is not enforced for a credential-completed new Owner in provisioning and needs a separate implementation change |
| Undecided site/activation policy not invented          | D and H D2–D11                                  | D2/D3 and D6/D7 are decided; D6's new-provisioning read restriction remains an implementation gap; GYM-73 D10 is resolved |
| Audit, concurrency, migration, compatibility testable  | E cases, F rollout, G test boundaries           | PASS as acceptance specification; local tests plus parent real-DB/CI gates |
| GYM-33 delivery note / new hosted journey              | G hosted certification paragraph                | PASS; new GYM-88 evidence required, no hosted acceptance claimed   |

The design decisions D2–D5, D9 and credential decisions in GYM-73 D10 are resolved.
The GYM-72 product choices D6 and D7 are **decided**; the D6 authorization gap is
not implemented by this design reconciliation. Independent review of
the exact final SHA, current-head CI association and mergeability follow
[Git/CI controls](../agents/git-ci-shipping.md). Local checks and a clean branch
do not establish future conflict freedom, hosted acceptance, deployment or approval.

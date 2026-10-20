# GYM-87 — Signup and legacy invitation cutover plan (preparation)

**Status: preparation complete / implementation gated.** This document is the
authorized *preparation* deliverable for
[GYM-87](https://linear.app/egawilldoit/issue/GYM-87) — "Sprint 2 — Retire
public signup and safely cut over legacy invitations". It is a source-backed
plan, not an implementation. **GYM-87 is not Done.** No application behavior,
provider setting, token, database state or migration changes are made or
proposed as done here.

| Item | Value |
|---|---|
| Issue | GYM-87 (parent GYM-71); blocked by GYM-76, GYM-78, GYM-79, GYM-80 |
| Repository | `trackgym101/gymsas` |
| Baseline reviewed | `develop` @ `5904c7cb198754cda93fd2efbc9ef7f4a217e524` (MR !94 merged GYM-77/90/91) |
| Branch | `docs/87-signup_invitation_cutover_plan` |
| Worktree | `/home/ubuntu/gymsas-gym87` (created from freshly fetched `origin/develop`) |
| Phase | Source inventory, cutover design, decision packets, regression planning. **No application or migration changes.** |
| Companion records | [Sprint 2 onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) (D1–D11), [GYM-73 temporary-password contract](../security/gym-73-temporary-password-onboarding.md) (D1–D14) |

**What this document is.** A complete acquisition/access map at the reviewed
SHA; a per-path disposition matrix; the exact file/change map for the later
implementation; the outstanding-invitation decision packet; the database
bypass-resistance analysis; a cutover ordering; the provider-owned settings
inventory; the fallback/ownership checklist; and the regression matrix.

**What this document is not.** It does not disable `/signup` or any
invitation, change app behavior, invalidate tokens, author a migration, or
decide a product or security policy. Where a decision is missing it is
recorded as **OPEN** with its owner, not guessed.

---

## 1. The three creations this cutover must not confuse

The single most common error in this area is treating "signing up" as
"getting a gym". The system has three separate creations with three different
owners, and the cutover has to keep them apart.

| # | Creation | Who performs it | Where | Side effects | Never happens here |
|---|---|---|---|---|---|
| **A** | **Auth account** (a Supabase Auth principal) | The **browser**, against the **provider**, using the publishable key | `supabase.auth.signUp` in `apps/web/src/lib/auth/signup-submit.ts:63-67`, called by `apps/web/src/app/signup/signup-form.tsx:64-72` | One provider user row. Nothing else. | No organization, no site, no membership, no role, no service-role call (`apps/web/src/lib/gym-31-architecture.test.mjs:571-603` asserts the publishable client only) |
| **B** | **Organization** (and site) | The **NestJS API** under a live Platform Admin check | `POST /v1/admin/organizations` → `apps/api/src/admin-provisioning/admin-provisioning.service.ts:139-183` | INSERT `app.organizations` with `status='provisioning'`; INSERT audit `organization.created` | No Auth user, no Owner, no application linkage (RLS `admin_organizations_insert` requires `status='provisioning'`, `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:210-214`) |
| **C** | **Owner / staff membership** (the entitlement) | The **NestJS API**, in one transaction, under the invitation-recipient policies | `POST /v1/staff-invitations/accept` → `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:132-233` | INSERT `app.staff_memberships` (`role='owner'`); UPDATE `private.staff_invitations` (`consumed_at`); INSERT `private.audit_events` | The web layer never grants a membership; the browser never writes a business table |

**Consequence for GYM-87.** Creation **A** is a *provider* capability that the
web app can only stop *offering*. It can never be withdrawn from the app —
any holder of the publishable key can call the provider directly. The design
record states this: "Hiding signup links is insufficient; direct provider
signup creates identity only, and direct old Owner acceptance must not confer
unapproved tenant access"
(`docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-336`).
Creation **C** is the only thing that confers a tenant, and its server-side
enforcement is what a cutover must change — not the button that starts it.

---

## 2. Complete acquisition and access map

Dispositions in this section are **proposals for the coordinator**, not
decisions. `OPEN` marks a path whose final shape needs a product or security
decision (GYM-72 D9/D11, GYM-73, GYM-78). Every `RETIRE` is **gated** — see
§4.2.

### 2.1 Web entry points (34 paths)

| # | Actor | Route / method | Caller → service | Identity check | Transaction / RLS / grant | Side effect | Disposition | Source |
|---|---|---|---|---|---|---|---|---|
| W1 | Public visitor | `GET /book-demo` (link) | `apps/web/src/app/page.tsx:36` | none | n/a (navigation) | none | KEEP | `apps/web/src/app/page.tsx:36` |
| W2 | Public visitor | `GET /book-demo` (link) | home hero `apps/web/src/app/page.tsx:48` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:48` |
| W3 | Public visitor | `GET /login` (link) | home hero `apps/web/src/app/page.tsx:49` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:49` |
| W4 | Public visitor | `GET /book-demo` (link) | closing panel `apps/web/src/app/page.tsx:143` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:143` |
| W5 | Public visitor | `GET /login` (link) | closing panel `apps/web/src/app/page.tsx:144` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:144` |
| W6 | Public visitor | `GET /book-demo` (link) | footer `apps/web/src/app/page.tsx:155` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:155` |
| W7 | Public visitor | `GET /login` (link) | footer `apps/web/src/app/page.tsx:156` | none | n/a | none | KEEP | `apps/web/src/app/page.tsx:156` |
| W8 | Public visitor | `GET /login` (link) | demo page `apps/web/src/app/book-demo/page.tsx:31` | none | n/a | none | KEEP | `apps/web/src/app/book-demo/page.tsx:31` |
| W9 | Public visitor | `GET /login` (link) | demo page footer `apps/web/src/app/book-demo/page.tsx:64` | none | n/a | none | KEEP | `apps/web/src/app/book-demo/page.tsx:64` |
| W10 | Anonymous | `POST /book-demo/submit` (same-origin relay) | `apps/web/src/app/book-demo/book-demo-form.tsx` → `submitDemoRequest` → `POST /demo-requests` | none — deliberately anonymous; relay secret server-side | `withAnonymousWrite` (`apps/api/src/database/database.service.ts:116-124`); RLS `demo_requests_public_insert` (`supabase/migrations/20261019130000_demo_requests.sql:106-113`) | One pending application row. **No** Auth user, org or membership | KEEP | `apps/web/src/app/book-demo/submit/route.ts:40`; `CONTEXT.md:42-44` |
| W11 | Anonymous | `GET /signup` (link "Create account") | `crossNavigation("login")` → `apps/web/src/app/login/page.tsx:35` | none | n/a | **Creates a Supabase Auth account** (creation **A**) | REPLACE | `apps/web/src/lib/ui/auth.ts:149`; `apps/web/src/lib/ui/auth.test.mjs:143` |
| W12 | Anonymous | `GET /invite` (link) | `crossNavigation("login")` → `apps/web/src/app/login/page.tsx:35` | none | n/a | none | KEEP | `apps/web/src/lib/ui/auth.ts:150` |
| W13 | Anonymous | `GET /login` (link) | `crossNavigation("signup")` → `apps/web/src/app/signup/page.tsx:38` | none | n/a | none | KEEP | `apps/web/src/lib/ui/auth.ts:156` |
| W14 | Anonymous | `GET /book-demo` (link) | `crossNavigation("signup")` → `apps/web/src/app/signup/page.tsx:38` | none | n/a | none | KEEP | `apps/web/src/lib/ui/auth.ts:157` |
| W15 | Unauthenticated invitee | `GET /signup` (link "Create account") | `inviteViewFor({state:"sign-in-required"})` → `apps/web/src/app/invite/invite-receiver.tsx:113` | none | n/a | Would create an Auth account (creation **A**) | **OPEN** | `apps/web/src/lib/ui/invite.ts:142`; `apps/web/src/lib/ui/invite.test.mjs:74` |
| W16 | Signed-in, no staff membership | `GET /invite` (link) | `noAccessState()` → `apps/web/src/app/no-access/page.tsx:43` | none | n/a | none | KEEP | `apps/web/src/lib/ui/staff-shell.ts:233` |
| W17 | Anonymous | `GET /signup` (direct URL) | `getRequestAuth()` → `<SignupForm authenticated>` → `submitSignup` | server: verified session only; client: **provider** `signUp` | provider call with publishable key | **Creates a Supabase Auth account for any email** | **RETIRE** (gated) | `apps/web/src/app/signup/page.tsx:27`; `apps/web/src/app/signup/page.tsx:34`; `apps/web/src/app/signup/signup-form.tsx:64-72` |
| W18 | Anonymous / signed-in | `GET /login` | `LoginForm` → `supabase.auth.signInWithPassword` | Supabase Auth; proxy moves a signed-in visitor to `/start` (`apps/web/src/lib/auth/proxy-routing.ts:77-79`) | n/a | Establishes a session | KEEP | `apps/web/src/app/login/page.tsx:22`; `apps/web/src/app/login/login-form.tsx:82-85` |
| W19 | Unauthenticated invitee | `GET /invite` + `#token=…` | `InviteReceiver` → `captureInvitationFromLocation` → `POST /invite/resolve` | none at the page; the API decides | browser-only; token never reaches a server request line | Persists the pending token in `localStorage` | **OPEN** | `apps/web/src/app/invite/page.tsx:23`; `apps/web/src/lib/invitations/fragment.ts:2-7` |
| W20 | Browser (same origin) | `POST /invite/resolve` | `apps/web/src/lib/invitations/client-bridge.ts:70-80` → `POST /v1/staff-invitations/resolve` | server transport adds the verified bearer + Vercel bypass | API: `withIdentity` read-only; RLS `invitation_recipient_select` | none (read) | KEEP | `apps/web/src/app/invite/resolve/route.ts:22`; `apps/web/src/lib/invitations/contract.ts:14` |
| W21 | Browser (same origin) | `POST /invite/accept` | `apps/web/src/lib/invitations/client-bridge.ts:82-92` → `POST /v1/staff-invitations/accept` | server transport bearer; the API decides confirmed-account / email / role | API: one `withIdentityWrite` tx; RLS `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`) | **Grants the Owner membership** (creation **C**) | KEEP | `apps/web/src/app/invite/accept/route.ts:22`; `apps/web/src/lib/invitations/contract.ts:15` |
| W22 | Auth provider redirect | `GET /auth/callback?code=…` | `decideCallbackOutcome` → `exchangeCodeForSession` | PKCE code exchange; **only** `code` is read | n/a | Establishes session + writes Supabase cookies | KEEP | `apps/web/src/app/auth/callback/route.ts:54`; `apps/web/src/app/auth/callback/route.ts:74` |
| W23 | Signed-in | `GET /logout`, `POST /logout` | POST form in `apps/web/src/components/actions.tsx` | none (terminates session) | n/a | Clears session cookies | KEEP | `apps/web/src/app/logout/route.ts:53`; `apps/web/src/app/logout/route.ts:45` |
| W24 | Signed-in | `GET /start` | `toStartRoutingContext(getMeContext())` → `StartRouter` | verified session + API context | n/a (decision only) | none | KEEP | `apps/web/src/app/start/page.tsx:21`; `apps/web/src/lib/auth/start-routing.ts:68-86` |
| W25 | Signed-in, no staff membership | `GET /no-access` | `/start` decision, proxy redirect | verified session + API context | n/a | none | KEEP | `apps/web/src/app/no-access/page.tsx:24`; `apps/web/src/app/no-access/page.tsx:19-20` |
| W26 | Signed-in Manager without site scope | `GET /no-sites` | dashboard | verified session + API context | n/a | none | KEEP | `apps/web/src/app/no-sites/page.tsx:28`; `apps/web/src/app/no-sites/page.tsx:15-19` |
| W27 | Signed-in, multi-org | `GET /select-organization` | dashboard | verified session + API context | n/a | none | KEEP | `apps/web/src/app/select-organization/page.tsx:26` |
| W28 | Platform Admin | `GET /admin/**` | admin nav | `decideAdminAccess(getMeContext())` — the **only** Platform Admin web boundary | n/a | none | KEEP | `apps/web/src/app/admin/layout.tsx:57`; `apps/web/src/app/admin/layout.tsx:11-13` |
| W29 | Platform Admin | `GET /admin/applications` | Admin nav → `GET /admin/applications` (unversioned) | Admin layout | API: `withIdentity`; RLS `demo_requests_platform_admin_select` | none | KEEP | `apps/web/src/app/admin/applications/page.tsx:27`; `apps/web/src/lib/api/admin.ts:816-826` |
| W30 | Platform Admin | `GET /admin/applications/[applicationId]` | queue row → `GET /admin/applications/[id]` | Admin layout | as above | none | KEEP | `apps/web/src/app/admin/applications/[applicationId]/page.tsx:18`; `apps/web/src/lib/api/admin.ts:828-838` |
| W31 | Platform Admin | `GET /admin/organizations/new` | directory "New" → `POST /v1/admin/organizations` | Admin layout | API: `withIdentityWrite`; RLS `admin_organizations_insert` (requires `status='provisioning'`) | **Creates an organization** (creation **B**) | KEEP | `apps/web/src/app/admin/organizations/new/page.tsx:28`; `apps/web/src/lib/api/admin.ts:645-656` |
| W32 | Platform Admin | `GET /admin/organizations/[organizationId]` (invitation UI `:287-347`) | issue/list/revoke → `/v1/admin/organizations/[id]/owner-invitations`, `/v1/admin/owner-invitations/[id]/revoke` | Admin layout | API: `withIdentityWrite`; org mutex; RLS `admin_staff_invitations_insert` / `_update` | **Issues/revokes an Owner invitation and shows the raw one-time link** | **OPEN** | `apps/web/src/app/admin/organizations/[organizationId]/page.tsx:287`; `apps/web/src/lib/api/admin.ts:760-771`; `apps/web/src/lib/api/admin.ts:773-781` |
| W33 | Platform Admin | disabled button "Approve (unavailable)" | n/a — `disabled` attribute only, no handler | n/a | n/a | none | **OPEN** | `apps/web/src/app/admin/applications/[applicationId]/page.tsx:102-109` |
| W34 | Signed-in staff | `GET /dashboard` | `/start` decision | verified session + API context | n/a | none | KEEP | `apps/web/src/app/dashboard/page.tsx` |

**Web tally: 34 paths — KEEP 28 · REPLACE 1 (W11) · RETIRE 1 (W17) · OPEN 4
(W15, W19, W32, W33).**

> **Inventory note.** `grep -rn "/signup" apps/web/src` returns **no** literal
> `href="/signup"` in any `.tsx` file. Both public links to `/signup` are
> produced by the shared `linkAction(...)` helper —
> `apps/web/src/lib/ui/auth.ts:149` and `apps/web/src/lib/ui/invite.ts:142` —
> and are asserted as such by `apps/web/src/lib/ui/auth.test.mjs:143` and
> `apps/web/src/lib/ui/invite.test.mjs:74`. A cutover that greps only for
> `href="/signup"` misses both. The landing page has **no** signup link at
> all, and that is pinned by `apps/web/src/lib/gym-76-architecture.test.mjs:44-49`.

### 2.2 API routes (28 paths)

| # | Actor | Route / method | Caller | Guard | Service | Transaction / RLS / grant | Side effect | Disposition | Source |
|---|---|---|---|---|---|---|---|---|---|
| A1 | Platform Admin | `GET /v1/admin/organizations/:organizationId/owner-invitations` | Admin UI | `SupabaseJwtGuard` + `PlatformAdminGuard` | `listPending` (`apps/api/src/owner-invitations/owner-invitations.service.ts:80-111`) | `withIdentity`; RLS `admin_staff_invitations_select` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:6-12`) | none (read) | KEEP | `apps/api/src/owner-invitations/owner-invitations.controller.ts:21` |
| A2 | Platform Admin | `POST /v1/admin/organizations/:organizationId/owner-invitations` | Admin UI | same | `issueOrReplace` (`apps/api/src/owner-invitations/owner-invitations.service.ts:113-208`) | `withIdentityWrite`; org mutex; RLS `admin_staff_invitations_insert` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`) | INSERT invitation; revoke prior owner invitations; INSERT audit | **OPEN** | `apps/api/src/owner-invitations/owner-invitations.controller.ts:30` |
| A3 | Platform Admin | `POST /v1/admin/owner-invitations/:invitationId/revoke` | Admin UI | same | `revoke` (`apps/api/src/owner-invitations/owner-invitations.service.ts:210-248`) | `withIdentityWrite`; org mutex; `SELECT … FOR UPDATE`; RLS `admin_staff_invitations_update` | UPDATE `revoked_at`; INSERT audit | KEEP | `apps/api/src/owner-invitations/owner-invitations.controller.ts:40` |
| A4 | Any confirmed Auth account | `POST /v1/staff-invitations/resolve` | Browser (invitee) | `SupabaseJwtGuard` **only** | `resolve` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:92-130`) | `withIdentity`; GUCs `gymtrack.auth_email` + `gymtrack.invitation_token_hash` | none (read) | **REPLACE** | `apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts:38` |
| A5 | Any confirmed Auth account | `POST /v1/staff-invitations/accept` | Browser (invitee) | `SupabaseJwtGuard` **only** | `accept` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:132-233`) | **one** `withIdentityWrite` tx; org mutex; `SELECT … FOR UPDATE`; RLS `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`); trigger `require_provisioning_owner_organization` (`:103-131`) | INSERT `app.staff_memberships` (`role='owner'`); UPDATE invitation `consumed_at`; INSERT audit | **REPLACE** | `apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts:52` |
| A6 | Platform Admin | `GET /v1/admin/organizations` | Admin UI | JWT + PlatformAdmin | `listOrganizations` | `withIdentity` | none | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:22` |
| A7 | Platform Admin | `POST /v1/admin/organizations` | Admin UI | same | `createOrganization` | `withIdentityWrite`; RLS `admin_organizations_insert` | INSERT org (`provisioning`); audit | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:28` |
| A8 | Platform Admin | `GET /v1/admin/organizations/:organizationId` | Admin UI | same | `getOrganization` | `withIdentity` | none | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:34` |
| A9 | Platform Admin | `PATCH /v1/admin/organizations/:organizationId` | Admin UI | same | `updateOrganization` | `withIdentityWrite`; advisory mutex + `FOR UPDATE` | UPDATE org (name/phone/email/currency/timezone only); audit | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:43` |
| A10 | Platform Admin | `GET /v1/admin/organizations/:organizationId/sites` | Admin UI | same | `listSites` | `withIdentity` | none | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:53` |
| A11 | Platform Admin | `POST /v1/admin/organizations/:organizationId/sites` | Admin UI | same | `createSite` | `withIdentityWrite`; org mutex; RLS `admin_sites_insert` — **no organization-status condition** | INSERT `app.sites`; audit | **OPEN** | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:62`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238` |
| A12 | Platform Admin | `GET /v1/admin/organizations/:organizationId/sites/:siteId` | Admin UI | same | `getSite` | `withIdentity` | none | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:72` |
| A13 | Platform Admin | `PATCH /v1/admin/organizations/:organizationId/sites/:siteId` | Admin UI | same | `updateSite` | `withIdentityWrite`; org mutex | UPDATE site; audit | KEEP | `apps/api/src/admin-provisioning/admin-provisioning.controller.ts:82` |
| A14 | Platform Admin | `GET /v1/admin/organizations/:organizationId/readiness` | Admin UI | JWT + PlatformAdmin | `getReadiness` | `withIdentity`; GUC `gymtrack.admin_readiness_organization_id`; RLS `admin_active_owner_readiness_select` | none | KEEP | `apps/api/src/admin-lifecycle/admin-lifecycle.controller.ts:13` |
| A15 | Platform Admin | `POST /v1/admin/organizations/:organizationId/activate` | Admin UI | same | `activate` | `withIdentityWrite`; org mutex; conditional UPDATE; `GRANT UPDATE (status)` | UPDATE `status='active'`; audit | KEEP (**activation actor OPEN**, GYM-72 D2) | `apps/api/src/admin-lifecycle/admin-lifecycle.controller.ts:22`; `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-77` |
| A16 | Platform Admin | `POST /v1/admin/organizations/:organizationId/suspend` | Admin UI | same | `suspend` | `withIdentityWrite`; org mutex; conditional UPDATE | UPDATE `status='suspended'`; audit | KEEP | `apps/api/src/admin-lifecycle/admin-lifecycle.controller.ts:31`; `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:102-103` |
| A17 | Platform Admin | `GET /admin/applications` (unversioned) | Admin UI | JWT + PlatformAdmin | `list` | `withIdentity`; live `isEligible` re-check inside the tx | none | KEEP | `apps/api/src/admin-applications/admin-applications.controller.ts:36`; `apps/api/src/admin-applications/admin-applications.controller.ts:40` |
| A18 | Platform Admin | `GET /admin/applications/:id` | Admin UI | same | `get` | as above | none | KEEP | `apps/api/src/admin-applications/admin-applications.controller.ts:50` |
| A19 | Platform Admin | `POST /admin/applications/:id/reject` | Admin UI | same | `reject` | `withIdentityWrite`; conditional UPDATE `status='pending' AND decision_version = expected`; 409 on stale | UPDATE application; audit | KEEP | `apps/api/src/admin-applications/admin-applications.controller.ts:55`; `apps/api/src/admin-applications/admin-applications.service.ts:165-193` |
| A20 | — | **No approve / provisioning route exists** | — | — | — | — | — | **OPEN** (GYM-78) | verified absent in `apps/api/src`; `docs/architecture/sprint2-organization-onboarding-lifecycle.md:130` |
| A21 | Any Auth account | `GET /v1/me/context` | Browser | `SupabaseJwtGuard` | `getContext` | `withIdentity`; live membership JOIN; RLS `context_memberships_select` | none | KEEP (**shape OPEN** — GYM-73 D11) | `apps/api/src/me/me.controller.ts:28`; `apps/api/src/me/me.service.ts:37-117` |
| A22 | **Anonymous** | `POST /demo-requests` | Public browser | **none** | `submit` | `withAnonymousWrite`; RLS `demo_requests_public_insert`; column-scoped INSERT | INSERT pending request only | KEEP | `apps/api/src/demo-requests/demo-requests.controller.ts:45` |
| A23 | Owner of the org | `GET /staff` | Browser | `SupabaseJwtGuard` | `StaffReadService.list` | `withCustomerRead`; RLS `owner_staff_directory_select` | none | KEEP | `apps/api/src/staff/staff.controller.ts:35` |
| A24 | Owner of the org | `GET /staff/:staffMembershipId` | Browser | same | `StaffReadService.get` | same | none | KEEP | `apps/api/src/staff/staff.controller.ts:45` |
| A25 | Owner of the org | `POST /staff/:staffMembershipId/deactivate` | Browser | same | `StaffWriteService.deactivate` | `withCustomerWrite` + org mutex; RLS `owner_staff_deactivate_update` restricted to `role='manager'` | UPDATE `revoked_at` | KEEP | `apps/api/src/staff/staff.controller.ts:56`; `supabase/migrations/20261018085222_owner_staff_deactivation.sql:45-58` |
| A26 | Anyone | `GET /` | — | none | `AppService` | none | none | KEEP | `apps/api/src/app.controller.ts:9` |
| A27 | Anyone | `GET /health` | — | none | — | none | none | KEEP | `apps/api/src/app.controller.ts:14` |
| A28 | Anyone | `GET /health/database` | — | none | `DatabaseService.checkReadiness` | reads `pg_roles`/`pg_class` | none | KEEP | `apps/api/src/app.controller.ts:19`; `apps/api/src/database/database.service.ts:126-160` |

**API tally: 28 routes — KEEP 22 (A15 carries an OPEN activation-actor
decision) · REPLACE 2 (A4, A5) · RETIRE 0 · OPEN 4 (A2, A11, A15, A20).**

> **No API route is reachable by an unauthenticated caller except A22
> (`POST /demo-requests`), A26, A27 and A28.** Every invitation, provisioning,
> lifecycle and application route is behind `SupabaseJwtGuard`; the Admin ones
> additionally behind `PlatformAdminGuard`, which re-checks live
> `private.platform_admins` membership per request
> (`apps/api/src/platform-admin/platform-admin.guard.ts:21-39`).

### 2.3 Database seams

| Construct | File / line | What it does today | Cutover relevance |
|---|---|---|---|
| `gymtrack.auth_user_id` (and `auth_email`, `invitation_token_hash`, `invitation_organization_id`, `admin_readiness_organization_id`, `staff_admin_organization_id`) | set by `apps/api/src/database/database.service.ts:85-87` and `:101-103` | The identity assertion every policy trusts | A holder of the runtime DB credential can assert any identity. The DB cannot verify a Supabase JWT (`docs/agents/database-security.md:3`) |
| `invitation_recipient_owner_insert` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61` | **The only** policy that allows an Owner INSERT; matches GUCs only, with **no** `auth.users` reference | Must be replaced or revoked in the *same* forward migration that closes the legacy path, or a direct-SQL Owner mint stays open |
| `invitation_recipient_consume_update` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:65-89` | Consume only the presented invitation, only after the caller's own Owner row exists | Revoke together with the accept path |
| `require_provisioning_owner_organization()` trigger | `supabase/migrations/20261002182000_accept_owner_invitation.sql:103-131` | `BEFORE INSERT` only; refuses an Owner unless the org is `provisioning` | A GYM-78-approved org *is* `provisioning` at Owner-creation time, so this trigger already admits it — keep as is |
| `staff_memberships_single_active_owner_uidx` | `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`; Drizzle `apps/api/src/database/schema/staff-memberships.schema.ts:77-79` | **At most** one active Owner per org (partial on `revoked_at IS NULL`) | The real "one Owner" guard; "exactly one" is application-level only |
| `staff_memberships_active_member_uidx` | `supabase/migrations/20260930120000_auth_access_foundation.sql:96-97` | One active membership per (org, user) | Does **not** prevent the same person being Owner in two orgs (GYM-73 D7) |
| `staff_invitations_one_unconsumed_owner_per_org_uidx` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60` | One unconsumed/unrevoked owner invitation per org — **expiry is not in the predicate** | An expired-but-unrevoked legacy invitation still blocks new first-Owner issuance for that org |
| `admin_staff_invitations_insert` / `_update` / `_select` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:6-12`, `:15-37`, `:40-54` | Platform-Admin issuance / revoke / list | The source of Owner-capable tokens; narrowing it is additive forward SQL |
| `GRANT SELECT, INSERT ON private.staff_invitations` (table level) | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63` | The runtime role reads **every** column, including `token_hash` | The cheapest direct reduction of the DB bypass surface (§5) |
| `GRANT INSERT (organization_id, auth_user_id, role) ON app.staff_memberships` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:93` | The only Owner-INSERT privilege | Must be revoked or re-scoped in the same migration that closes the legacy path |
| `GRANT UPDATE (revoked_at)` + `owner_staff_deactivate_update` | `supabase/migrations/20261018085222_owner_staff_deactivation.sql:45-58`, `:62` | One-way deactivation of **Managers only** | This is what currently prevents the runtime from revoking an Owner — the only thing holding the "at most one Owner" invariant closed against a mutation |
| `admin_sites_insert` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238` | **No** organization-status or provenance condition | The "new-flow Admin site bypass" the design record requires to be denied (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:358`) |
| `FORCE ROW LEVEL SECURITY` on every business/private table | `supabase/migrations/20261001100914_database_security_foundation.sql:38-45`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:174-179`; `supabase/migrations/20261019130000_demo_requests.sql:98-101` | Row-level enforcement for a non-owner, non-BYPASSRLS role | Keep. No `GRANT … TO anon \| authenticated \| service_role` exists anywhere in `supabase/migrations/` |
| `private.demo_requests` | `supabase/migrations/20261019130000_demo_requests.sql:19-73` | The application record a GYM-78 approval would link to | It has **no** `organization_id`; the linkage does not exist yet |
| `private.staff_invitations` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:111-125` | The invitation record | It has **no** application/request linkage column |
| `private.audit_events` + `audit_events_insert` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:127-136`, `:192-195` | Records `owner_invitation.*`, `organization.*`, `site.*`, `demo_request.rejected` | Add new event types only; the actor is a GUC, so audit is evidence of *the API's* behavior, not an independent record |

---

## 3. Disposition summary

| Class | Count | Paths |
|---|---|---|
| **KEEP** | 50 | 28 web (W1–W10, W12–W14, W16, W18, W20–W31, W34) + 22 API (A1, A3, A6–A10, A12–A21, A23–A28) |
| **REPLACE** | 3 | W11 (`/login` → "Create account" link), A4 (`POST /v1/staff-invitations/resolve`), A5 (`POST /v1/staff-invitations/accept`) |
| **RETIRE** | 1 | W17 (`GET /signup` route and form) |
| **OPEN** | 8 | W15, W19, W32, W33 · A2, A11, A15, A20 |

### 3.1 The three classes this cutover must keep apart

- **Public Auth signup** (W11, W17): account creation only, no tenant. Target
  disposition is REPLACE/RETIRE of the *app's* offer. It cannot be withdrawn
  from the provider by app code.
- **Guarded Admin provisioning** (W31, A7, A11, A2): a Platform Admin creates a
  `provisioning` organization and issues an Owner invitation. Currently
  reachable **without** an approved application — this is the unapproved
  acquisition the design record requires GYM-87 to prevent
  (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:291`).
  Disposition is OPEN pending D9.
- **Verified recipient Owner acceptance** (W20, W21, A4, A5): the only path
  that confers the entitlement. It is server-enforced, transactional and
  RLS-gated. It is the thing a cutover must narrow **server-side**.

### 3.2 Why every RETIRE is gated

| Retired path | Gate | Why it cannot be retired first |
|---|---|---|
| W17 `GET /signup` | GYM-78/79/80 delivered **and** the replacement account journey exists (GYM-73 D5/D6/D13 decided) | GYM-78/79/80 are not delivered. Removing the only account-creation path today would strand a real invitee who has a link but no account, while the Admin Approve button is still disabled (`apps/web/src/app/admin/applications/[applicationId]/page.tsx:102-109`) — the acquisition funnel would end in a queue with no command |
| A4/A5 `POST /v1/staff-invitations/{resolve,accept}` | A GYM-78 approved-request Owner-INSERT path exists **and** the `invitation_recipient_owner_insert` policy is replaced or revoked in the same forward migration | A5 is the only API path that can create an Owner (§4.2). Closing the route while the policy stays leaves a direct-SQL Owner mint open; closing the policy first would strand outstanding legacy invitees |

---

## 4. Exact file and change map (proposed — **not applied**)

Nothing in this section is done. It is the concrete edit list a later
implementation worker would execute, per disposition class.

### 4.1 Later change list by disposition

| Disposition | Proposed file change | Nature |
|---|---|---|
| RETIRE W17 | Delete `apps/web/src/app/signup/page.tsx`, `apps/web/src/app/signup/signup-form.tsx`; delete `apps/web/src/lib/auth/signup-submit.ts`; remove `SIGNUP_PATH` from `apps/web/src/lib/auth/auth-flow.ts:25`; remove `"/signup"` from `PUBLIC_AUTH_ROUTES` (`apps/web/src/lib/auth/proxy-routing.ts:39`) **and** from `PROXY_MATCHER` (`apps/web/src/lib/auth/proxy-routing.ts:52`) **and** from the literal copy in `apps/web/src/proxy.ts:84` | Application code; no SQL; no provider call |
| REPLACE W11 | Repoint the login cross-navigation action in `apps/web/src/lib/ui/auth.ts:149` to the decided replacement journey | Application code + copy decision |
| REPLACE A4/A5 | Narrow `OwnerInvitationAcceptanceService.accept` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:132-233`) with a server-side provenance precondition, **and** in the same forward migration replace or revoke `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`), `invitation_recipient_consume_update` (`:65-89`), the invitation read policies (`:5-11`, `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:17-24`, `:29-38`) and `GRANT INSERT (organization_id, auth_user_id, role)` (`:93`) | Application + **additive forward SQL only** |
| OPEN A2 | Narrow `admin_staff_invitations_insert` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`) to require a linked, approved application, and/or narrow `OwnerInvitationsService.issueOrReplace` (`apps/api/src/owner-invitations/owner-invitations.service.ts:113-208`) | Application + additive forward SQL; **decision D9 first** |
| OPEN A11 | Add an organization-status/provenance condition to `admin_sites_insert` (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238`) and/or to `createSite` (`apps/api/src/admin-provisioning/admin-provisioning.service.ts:248-273`) | Additive forward SQL; **decision D9/D2 first** |
| — (hardening, optional) | Narrow `GRANT SELECT ON private.staff_invitations` to columns that exclude `token_hash` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63`); add an invoker trigger binding `auth_user_id` to the invitation email via `auth.users` | Additive/narrowing forward SQL; security-reviewer decision (§5) |

### 4.2 Why the legacy acceptance path cannot simply be "hidden"

`POST /v1/staff-invitations/accept` is the **only** API path that can create
an Owner:

- `GRANT INSERT (organization_id, auth_user_id, role)` is the only
  Owner-INSERT privilege
  (`supabase/migrations/20261002182000_accept_owner_invitation.sql:93`);
- `invitation_recipient_owner_insert` is the **only** INSERT policy on
  `app.staff_memberships` (verified across `supabase/migrations/*.sql`);
- there is **no** Admin INSERT policy on `app.staff_memberships` — an Admin can
  create an *invitation* (`admin_staff_invitations_insert`) but not a
  membership.

Therefore, retiring the web button or the `/invite` page changes nothing
about the entitlement surface. Server enforcement must precede reliance on UI
retirement, and the DB policy must move in the same forward migration.

---

## 5. Database bypass resistance

### 5.1 The trust root

Every business-table policy authorizes on transaction-local GUCs that the
**API** sets. PostgreSQL does not verify a Supabase JWT, and the runtime
login is not privileged, so the DB cannot distinguish "the API set this" from
"any holder of the runtime credential set this"
(`docs/agents/database-security.md:3`;
`docs/architecture/sprint2-organization-onboarding-lifecycle.md:108-110`).

**What the database genuinely guarantees:** (a) at most one active Owner per
organization; (b) an Owner row can only be inserted by the runtime role with
column privileges limited to `(organization_id, auth_user_id, role)`; (c) that
insert must be accompanied by a pending invitation row and a `provisioning`
organization; (d) no browser-facing role can touch any of it.

**What the database does not guarantee:** that the Owner is the invited
person; that the account is confirmed; that the invitation came through an
approved application; or that the actor is who the audit row says.

### 5.2 Concrete mechanisms (all require the runtime DB credential — none is
publicly reachable)

| # | Mechanism | Evidence | Blast radius |
|---|---|---|---|
| **M1** | Platform-Admin impersonation through `gymtrack.auth_user_id`: every Admin policy tests `EXISTS (… FROM private.platform_admins pa WHERE pa.auth_user_id = current_setting('gymtrack.auth_user_id', true)::uuid …)` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:10`, `:24`, `:44`, `:51`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:206`; `supabase/migrations/20261019140000_admin_application_review.sql:26` | The whole Admin surface. Not a public bypass — it requires the runtime credential |
| **M2** | The Owner-INSERT policy does not bind the Auth account to the invitation: it matches `auth_user_id`, invitation email, token digest and organization **from GUCs only**, with no `auth.users` reference | `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61` | One Owner per provisioning organization, attributed to the wrong person. The API closes this (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:159-164`); the DB does not |
| **M3** | No confirmation or email binding in SQL: the only confirmation evidence is the API's provider round-trip | `apps/api/src/owner-invitations/current-auth-account.service.ts:69-70`; `supabase/migrations/20261002182000_accept_owner_invitation.sql:103-124` | An Owner for an unconfirmed account, at the DB layer only |
| **M4** | Token secrecy is a server-side convention: the runtime role has **table-level** `SELECT` on `private.staff_invitations`, including `token_hash` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63` | A compromised runtime credential can read every pending digest. The digest is not usable against the API (the API needs the preimage) |
| **M5** | Legacy issuance is a privileged acquisition path with no application linkage — there is no linkage column or table to check | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:111-125`; `supabase/migrations/20261019130000_demo_requests.sql:19-73` | An Admin can create a first Owner for an org that never passed a dashboard decision |
| **M6** | `staff_invitations_one_unconsumed_owner_per_org_uidx` ignores expiry | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`; consequence at `apps/api/src/owner-invitations/owner-invitations.service.ts:157-168` | An expired-but-unrevoked legacy invitation blocks new first-Owner issuance for that organization |
| **M7** | `require_provisioning_owner_organization()` is `BEFORE INSERT` only; there is no equivalent guard on `UPDATE` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:129-131` | Closed in practice by privilege — the only `UPDATE` grant on `app.staff_memberships` is `GRANT UPDATE (revoked_at)` restricted to `role='manager'` (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:45-58`, `:62`) |
| **M8** | The audit actor is self-asserted: `audit_events_insert` requires `actor_auth_user_id = current_setting('gymtrack.auth_user_id')::uuid` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:192-195` | A direct runtime client can attribute a change to any uuid, or write no audit at all |

**Closed today, and worth keeping closed:** `gymtrack_runtime` is
`NOLOGIN NOSUPERUSER NOBYPASSRLS` (`supabase/migrations/20261001100914_database_security_foundation.sql:5-6`);
`ENABLE` + `FORCE ROW LEVEL SECURITY` is on every business/private table; and
no `GRANT … TO anon | authenticated | service_role` exists anywhere in
`supabase/migrations/*.sql`. The browser Data API is therefore **not** an
Owner-minting bypass.

### 5.3 Smallest later forward correction

All three options are **additive or narrowing forward SQL**. None requires a
destructive migration, a table drop or an Auth-table operation.

| Option | Change | Effect |
|---|---|---|
| **(i)** | Narrow the runtime grant so `token_hash` is not readable at table level (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63`) | Cheapest direct reduction of M2/M4. No data loss |
| **(ii)** | Add an invoker trigger on `app.staff_memberships` (alongside `require_provisioning_owner_organization`, `:103-131`) that verifies the GUC email against `auth.users.email` for the `auth_user_id` being inserted | Closes M2/M3 at the DB layer; requires a new forward grant on `auth.users` |
| **(iii)** | Replace `invitation_recipient_owner_insert` (`:43-61`) with an approved-request Owner-INSERT policy when the legacy path is closed | Required by §4.2 whichever D9 option is chosen; also the seam that makes the provenance rule real |

### 5.4 Explicitly forbidden

No destructive migration, no `DROP TABLE`/`DROP COLUMN`/`TRUNCATE`, no rewrite
of applied SQL (`supabase/migrations/README.md:7`); no deletion of
`private.staff_invitations` rows (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-337`);
no global Auth deletion (`:285`); no fake invitation GUCs, broad staff grants
or an Auth admin key used as business authorization (`:317-321`); no weakening
of tests, grants, policies or validation; no dashboard SQL; no hosted apply
or configuration write in this ticket; no provider call.

---

## 6. Outstanding-invitation decision packet (GYM-72 **D9** — OPEN)

> **D9 is OPEN** in the repository's own register:
> "Inventory; choose approved grandfathering/reissue/revoke; prevent new
> acquisition bypass; no data deletion — Product owner plus
> security/environment reviewers; GYM-87/88"
> (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:416`).
> **No option is chosen here.** Each is a proposal with its seams, its risk to
> existing Owners and Managers, and its safety preconditions.

### 6.1 The four token states are distinguishable today

| State | Definition | Today |
|---|---|---|
| **pending** | `consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()` | `apps/api/src/owner-invitations/owner-invitations.service.ts:57-63`; `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:235-245` |
| **expired** | `expires_at <= now()`, still unconsumed and unrevoked | 72 h TTL from issue (`apps/api/src/owner-invitations/owner-invitations.service.ts:16`, `:127`) |
| **revoked** | `revoked_at` set | `apps/api/src/owner-invitations/owner-invitations.service.ts:157-168` or `:235-238` |
| **consumed** | `consumed_at` set by the acceptance UPDATE | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:198-210` |

A revoked or consumed token is inert: both the API check and the DB consume
policy refuse it (`supabase/migrations/20261002182000_accept_owner_invitation.sql:71-73`,
`:79-81`).

### 6.2 The decision matrix

| Option | Mechanism | Seams touched | Risk to existing Owners/Managers | What must be true to be safe |
|---|---|---|---|---|
| **A. Grandfather** | Outstanding pending invitations stay valid and may still be accepted after the cutover | None in the API; DB unchanged | **High** — a legacy invitation still creates an Owner for an organization with **no approved application** (the unapproved acquisition of `docs/architecture/sprint2-organization-onboarding-lifecycle.md:291`). Existing Owners/Managers are unaffected; the same email could become Owner in two orgs (GYM-73 D7) | The product accepts that legacy invitees can still become Owners without a dashboard approval; GYM-73 D7 is resolved; the 72 h TTL bounds exposure; a grandfathered tenant still cannot be activated without a site (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-75`) |
| **B. Reissue through the approval flow** | The invitee is re-provisioned by GYM-78 (Auth + Owner + credential) instead of consuming the legacy token; the legacy token is revoked | The GYM-78 provisioning path; the **existing** revoke route (`apps/api/src/owner-invitations/owner-invitations.controller.ts:40`); an additive application↔organization↔invitation linkage | **Medium** — the invitee must be reconciled by email against an existing Auth account (GYM-73 D6, fail-closed hold); a mid-onboarding Owner/Manager could be stranded if re-issue fails | GYM-73 D6/D7 approved; the GYM-78 orchestrator and the credential gate exist; the re-issue is idempotent and never creates a second Owner; a durable attempt/reconciliation record exists |
| **C. Revoke with notice** | All outstanding legacy invitations are revoked, with a communication to the invitee | The existing per-invitation revoke route + audit (`apps/api/src/owner-invitations/owner-invitations.service.ts:235-245`); a **bulk** path is needed (Admin actor + one audit event, or a migration-owned UPDATE — a hosted write, **not** authorized here) | **Medium-high** — an invitee who already created their Auth account loses the only path to an Owner and becomes a "confirmed email, no tenant" identity (§7.1) and a later D6 collision risk | The invitee can be re-onboarded through option B or a self-serve re-request; the notice channel exists; revocation is **not** deletion (row and audit remain); the bulk operation is attributable to a named actor and audited |
| **D. Let expire** | Do nothing; the 72 h TTL closes the window | None | **Low** operationally, but the window stays open for up to 72 h after the cutover, and expired-but-unrevoked rows keep occupying `staff_invitations_one_unconsumed_owner_per_org_uidx` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`), blocking a new first-Owner issuance for that org | The cutover can tolerate a ≤72 h window in which an unapproved Owner can be created; the expired-row/slot interaction is handled; the activation gate keeps such tenants non-operational |

### 6.3 The other three dimensions the packet must cover

| Dimension | State today | What must be decided |
|---|---|---|
| **Approved / unapproved / legacy provisioning org** | `app.organizations.status` is `provisioning`/`active`/`suspended` (`apps/api/src/database/schema/organizations.schema.ts:15-18`); **nothing in the schema can express "this org came from an approved application"** — `private.staff_invitations` has no application column and `private.demo_requests` has no organization column | Whether a provisioning org without an approved-application linkage may still accept a legacy Owner (this is the whole of A vs. B/C) |
| **Existing active Owner** | `issueOrReplace` refuses when an active Owner exists (`apps/api/src/owner-invitations/owner-invitations.service.ts:144-155`); `accept` re-checks (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:177-188`); the DB index is the backstop (`:227-232`) | Whether a pending invitation for an org that already has an Owner is revoked as hygiene, or simply left to expire (harmless — acceptance is refused) |
| **Confirmed / unconfirmed / shared Auth identity** | Confirmation is enforced by the API's provider round-trip (`apps/api/src/owner-invitations/current-auth-account.service.ts:69-70`; `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:30-36`). The same email may be Owner in two organizations, because `staff_memberships_active_member_uidx` is scoped to `(organization_id, auth_user_id)` (`supabase/migrations/20260930120000_auth_access_foundation.sql:96-97`) | GYM-73 **D6** (existing-email collision, fail-closed hold) and **D7** (shared identity across organizations) — both OPEN (`docs/security/gym-73-temporary-password-onboarding.md:371-372`) |

> **D-number collision warning.** GYM-72's D9 (outstanding invitations) and
> GYM-73's D9 (change execution path) are **different decisions with the
> same number**. GYM-73's register states that every row is OPEN
> (`docs/security/gym-73-temporary-password-onboarding.md:362`).

---

## 7. Cutover failure analysis

### 7.1 A public signup creates an Auth account but no tenant

`supabase.auth.signUp` creates a provider account and nothing else
(`apps/web/src/lib/auth/signup-submit.ts:63-67`). On first login the account
holds a valid JWT but no membership row, so every business query returns
nothing. `GET /v1/me/context` answers `200` with
`{ organizations: [], platformAdmin: false }` — asserted at
`apps/api/test/database-security.integration.test.ts:899-900` and stated in
the controller comment (`apps/api/src/me/me.controller.ts:16-18`).

**Blast radius: no tenant access is conferred.** The risk is *identity
litter*: a growing set of provider accounts with no tenant, which later
collide with GYM-73 D6 and with the GYM-78 approved-request Owner INSERT.
**Smallest forward correction: none is required for safety** — the DB/RLS
surface already denies everything. Stopping *new* identities is a
**provider-side signup setting** decision (§9), not an application change.

### 7.2 Outstanding legacy tokens across a cutover

Covered by the decision packet (§6). Two concrete traps:

1. An **expired but unrevoked** legacy invitation still occupies
   `staff_invitations_one_unconsumed_owner_per_org_uidx`
   (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`),
   and therefore **blocks any new first-Owner issuance** for that organization
   until it is explicitly revoked
   (`apps/api/src/owner-invitations/owner-invitations.service.ts:157-168`).
   This is the most easily missed cutover consequence.
2. A **pending** token for an email that GYM-78 later provisions produces two
   Owner memberships for one email across two organizations (§7.9).

### 7.3 A provisioning org with an invitation but no approved application

Mechanism: `status='provisioning'` is the default and any provisioning org
may carry a first-Owner invitation
(`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:27-30`);
acceptance checks only `status='provisioning'` plus "no active Owner"
(`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:168-175`,
`:177-188`). There is no linkage column or table. Such an org cannot be
activated (zero sites → `apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-75`),
so it is not operational — but a legacy Owner can still be minted in it.
**Smallest forward correction: additive** — a nullable linkage written by the
GYM-78 path and read by the acceptance path (never browser-supplied).

### 7.4 An existing active Owner holding a legacy pending invitation

`issueOrReplace` refuses to issue when an active Owner exists
(`apps/api/src/owner-invitations/owner-invitations.service.ts:144-155`), but
the row can still exist (issued first, Owner created by another route later).
**Blast radius: none at acceptance time** — `accept` re-checks "no active
Owner" (`:177-188`), the DB index is the backstop, and the provisioning
trigger refuses a non-provisioning org
(`supabase/migrations/20261002182000_accept_owner_invitation.sql:111-120`).
Asserted at `apps/api/test/database-security.integration.test.ts:659-677`. The
row simply lingers as a stale pending token until it expires.

### 7.5 Cross-organization, cross-email and forged-token attempts

| Attack | Defence | Evidence |
|---|---|---|
| Wrong email | The **live provider** email is compared to `invitation.targetEmail` | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:159-164`; `apps/api/test/database-security.integration.test.ts:615-618` |
| Unconfirmed account | `403 ACCOUNT_UNCONFIRMED` | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:30-36`; `apps/api/test/database-security.integration.test.ts:621-622` |
| Forged / malformed token | 43 base64url chars, then a `sha256` digest lookup | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:46-51`, `:139-147`; `apps/api/test/database-security.integration.test.ts:619-620` |
| Cross-organization token confusion | The organization is derived from the invitation row, never from the caller; the DB binds `organization_id` to the GUC the API sets **from that row** | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:139-147`, `:166`; `apps/api/test/database-security.integration.test.ts:603-613` |
| Cross-tenant read before acceptance | The invitee sees no org/site/membership rows | `apps/api/test/database-security.integration.test.ts:589-594` |
| Token leakage in responses | The acceptance and Admin list responses carry no token or digest | `apps/api/test/owner-invitation-acceptance.e2e-spec.ts:83-85`; `apps/api/test/owner-invitations.e2e-spec.ts:119-127` |

**Residual risk: the DB layer (M2/M3).** A direct runtime client bypasses the
cross-email and confirmation checks entirely, because the policies read GUCs.

### 7.6 Exactly-one-Owner under concurrency

| Scenario | Outcome | Evidence |
|---|---|---|
| Two simultaneous `accept` calls, same invitation | The org mutex serializes them; one fulfils, one is rejected; one Owner row, `consumed: true`, one audit row | `apps/api/test/database-security.integration.test.ts:629-657` |
| Two simultaneous `accept` calls, different invitations, same org | The second finds an active Owner and fails; the index is the backstop | `apps/api/test/database-security.integration.test.ts:659-677` |
| `accept` concurrent with `issueOrReplace` | Both take the same advisory mutex (`apps/api/src/admin-provisioning/organization-write-lock.ts:7-14`); the index protects the replace-then-insert sequence | `apps/api/test/database-security.integration.test.ts:510-516` |
| `accept` concurrent with `activate` | `activate` requires ≥1 site and exactly one active Owner (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-77`); a zero-site org cannot be activated, so the racing activation fails | as above |
| `accept` concurrent with a direct runtime insert (M2) | The partial unique index is the last line; one transaction gets `23505` | `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100` |

**Residual gap:** the invariant is **"at most one"**, not "exactly one" — the
index is partial on `revoked_at IS NULL`, so revoking the last Owner opens the
slot. The runtime role cannot revoke an Owner today
(`supabase/migrations/20261018085222_owner_staff_deactivation.sql:45-58`), so
this is closed by privilege, not by constraint. GYM-75/85 own that review.

### 7.7 Direct access to a retired legacy route ("hiding the button" failure)

Hiding the web link does not remove the API route. `POST
/v1/staff-invitations/accept` is reachable by any confirmed Auth account
holding a valid token (`apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts:33`),
and `POST /v1/admin/organizations/:organizationId/owner-invitations` is
reachable by any live Platform Admin. The design record is explicit
(`docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-337`).
**Smallest forward correction:** the API route must be *closed*, not hidden —
a server-side provenance precondition, plus the DB policy replacement in the
same forward migration (§4.2).

### 7.8 Old browser tabs, cached JS and mixed revisions

| Case | Behaviour today | Evidence |
|---|---|---|
| Old web bundle → new API (route removed) | NestJS answers `404`; the relay maps unknown statuses to `502` and the strict parsers return `null`, so the UI shows a transport failure, never a false success | `apps/web/src/lib/invitations/contract.ts:178-199`; `apps/web/src/lib/invitations/contract.ts:149-176` |
| New web bundle → old API | Same `404` path; if the response contract changes, the strict parsers reject it | as above |
| Old tab with a still-valid session | The API is stateless per request; the JWT stays valid until it expires, and a still-mounted retired route keeps working for that tab | `apps/api/src/auth/supabase-jwt.guard.ts:29-49` |
| Stale pending token in `localStorage` | The record lives at most **one hour** (`apps/web/src/lib/invitations/pending-invitation-store.ts:41`) against a 72 h invitation lifetime (`apps/web/src/lib/invitations/contract.ts:31`); a revoked token resolves to `invalid` and the token is cleared | `apps/web/src/lib/invitations/outcome.ts:33-35`; `apps/web/src/lib/invitations/pending-invitation-store.test.mjs:85-93` |

**Smallest forward correction:** return a **deliberate, documented** terminal
status for the retired operation rather than an ambiguous `404`, and keep the
terminal-vs-transport vocabulary explicit. This is an application-level change
only; the web parsers already tolerate a terminal `400`
(`apps/web/src/lib/invitations/contract.ts:58-79`).

**Highest-probability silent web regression:** editing the proxy matcher for
the signup removal and accidentally dropping `"/invite/:path*"`, which is the
entry that refreshes the Supabase session for the invite page and its POST
relays (`apps/web/src/lib/auth/proxy-routing.ts:54-56`). The drift guard
(`apps/web/src/lib/auth/proxy-routing.test.mjs:57-68`) catches a mismatch
between the two matcher copies but **not** a consistent-but-wrong list.

### 7.9 An approved application provisions an Owner while a legacy invitation
for the same email is still pending

The GYM-78 flow will create an Auth account and an Owner membership from an
approved application; the legacy flow independently creates an Owner from a
token. **Neither path currently knows about the other.**

| Conflict | Outcome |
|---|---|
| Same organization | The second Owner is refused by the index and by the API's "no active Owner" check. **Safe** |
| Different organizations, same email | **Two Owner memberships for one email.** `staff_memberships_active_member_uidx` is scoped to `(organization_id, auth_user_id)`, so it does not prevent this. GYM-73 D7 is OPEN |
| Same organization, invitation still pending after the GYM-78 Owner | The invitation stays pending and unconsumed, and keeps occupying the index slot (irrelevant for a provisioned org, but it shows the index is not expiry-aware) |

**Smallest forward correction:** (i) revoke the legacy invitation for the
provisioned organization (the existing mechanism, §6); (ii) if the same email
should not be an Owner elsewhere, that is the D7 shared-identity decision, not
a technical default; (iii) server-side, make acceptance refuse when the
target email already holds an active Owner membership in **any** organization.

### 7.10 Service outage and access decisions

The web already separates outage from denial and keeps them separate in the
`/start` router (`apps/web/src/lib/auth/start-routing.ts:19-24`), in the
context mapping (`apps/web/src/lib/api/me-context.ts:26-37`), in the
invitation contract (`apps/web/src/lib/invitations/contract.ts:64-67`) and in
the Admin access decision (`apps/web/src/lib/api/admin-access.ts:30-39`).
The residual risk during a cutover is **messaging drift** in the copy rewrite.

---

## 8. GYM-78 / GYM-79 / GYM-80 contract gaps

None of the three is delivered. Their absence is what gates every RETIRE.

| Ticket | What it must deliver | What exists today | The gap GYM-87 must not paper over |
|---|---|---|---|
| **GYM-78** | Approval provisions exactly one gym and a protected Owner, bound to the submitted applicant email, with **no** site | `/admin/applications` list/detail/reject only; **no** approve route (A20); the Approve button is a literal `disabled` element (`apps/web/src/app/admin/applications/[applicationId]/page.tsx:102-109`) | There is no **application → operation → organization → Auth principal** linkage, no durable request→organization record, and no approved-request Owner-INSERT policy. `private.demo_requests` has no `organization_id`; `private.staff_invitations` has no application id |
| **GYM-79** | The approved Owner receives an emailed initial credential and must change it before normal operations | No credential issuance, no password-change state, no gate. `StartDestination` has no such member (`apps/web/src/lib/auth/start-routing.ts:35-47`); grep finds no password route/mutation anywhere in `apps/web` | The **trusted Auth-administration boundary does not exist**: the repo has **no** Auth admin credential (`apps/api/.env.example:1-11` lists no secret key), and `CurrentAuthAccountService` is read-only against `/auth/v1/user` (`apps/api/src/owner-invitations/current-auth-account.service.ts:30-36`) — it is **not** a user-creation adapter |
| **GYM-80** | The Owner creates the first site after the first login | `AdminLifecycleService.activate` refuses `siteCount < 1` (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-75`); `createSite` is Platform-Admin-only (`apps/api/src/admin-provisioning/admin-provisioning.controller.ts:17-19`); `MeService` returns no operational site choices for a provisioning Owner (`apps/api/src/me/me.service.ts:124-130`) | **A zero-site approved org cannot be activated by any actor.** The onboarding design requires the first site to be Owner-created, and the Admin path must be denied for new-flow provenance (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:313-315`, `:358`) |
| **GYM-77** (delivered) | Platform Admin reviews and rejects gym applications | `/admin/applications` list/detail/reject with a `decisionVersion` conditional and a PII-safe projection | Unchanged and preserved. Approve stays disabled |

**What GYM-87 must not do:** implement mocked product success, add dangling
links, add placeholder APIs, or guess their final response/state contracts.

---

## 9. Provider-owned settings (separate from app-owned behavior)

> **No provider was contacted and no provider state is asserted here.** The
> current hosted Auth configuration is **not established by source**. Each row
> records the **owner** of the setting, the repo evidence, and the evidence
> that would be needed.

| Setting | Owner | Repo evidence | Evidence still required |
|---|---|---|---|
| Whether **account signup** is enabled in the Auth project | **Provider** (Supabase project configuration) | The app never configures it; the browser calls `supabase.auth.signUp` directly with no application switch (`apps/web/src/lib/auth/signup-submit.ts:63-67`). `docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-336` | A dated read of the provider's Auth signup setting **per target** (DEV and PROD) by the environment owner, plus the config-repo/hosted activation receipt. **NOT VERIFIED** |
| Whether **email confirmation** is required | **Provider** | The app only *handles* both outcomes (`apps/web/src/lib/auth/signup-submit.ts:76-79`); acceptance enforces confirmation server-side (`apps/api/src/owner-invitations/current-auth-account.service.ts:69-70`) | A provider-side read per target. **NOT VERIFIED** |
| **Redirect / Site URL allow-list** | **Provider** (Auth URL configuration) | `docs/database-migrations.md:12`; `docs/environments.md:9` | A dated provider read per target; the environment owner confirms. **NOT VERIFIED** |
| **Redirect URI used by the app** | **App** | `signupEmailRedirectTo(origin)` → `<origin>/auth/callback` (`apps/web/src/lib/auth/auth-flow.ts:46-50`) | — |
| **JWT issuer / audience / JWKS** | **App** (derived from `SUPABASE_URL`) | `apps/api/src/auth/supabase-jwt.service.ts:7-9` | — |
| **Auth admin / secret key** (needed by GYM-78/79) | **App** (new server-only variable) + **config repository** for delivery | Does not exist yet: no secret key in `apps/api/.env.example:1-11`; specified by `docs/security/gym-73-temporary-password-onboarding.md:76-97` | The GYM-73 implementation plus the config-repo delivery of the secret. **NOT VERIFIED** |
| **Mail provider / SMTP / sender / templates** | **Provider** + environment owner (GYM-73 **D5**, OPEN) | No mail integration exists in `apps/`; `docs/security/gym-73-temporary-password-onboarding.md:47` | The D5 decision plus a provider configuration read. **NOT VERIFIED** |
| **Runtime DB credential** | **Config repository** (`trackgym101/-gymsas-config`, target `main`) | `apps/api/.env.example:1-3`; `docs/environments.md:3` | A dated config-repo read for the target. **NOT VERIFIED** |
| **Data API exposed schemas** (hosted) | **Provider** (hosted project setting) | `supabase/config.toml:5-8` — local only, and it says hosted configuration "must be independently checked during coordinated activation" | A dated hosted read. **NOT VERIFIED** |
| **Migrations / grants / RLS** | **App repo** (versioned SQL) | `supabase/migrations/manifest.json:2-20`; `docs/database-migrations.md:1-3` | A hosted apply receipt for the target — **not performed** |

**The load-bearing consequence.** An app-side `/signup` redirect **cannot**
prove that direct Supabase Auth signup is disabled. If the policy requires
disabling provider signup, that is an **environment-owner action** with its
own authorization and its own evidence, tracked separately from the app
change. See `docs/architecture/sprint2-organization-onboarding-lifecycle.md:337-338`
— "Auth setting changes require environment-owner review".

---

## 10. Cutover ordering

Server enforcement precedes UI retirement; the replacement approval,
credential and first-site flow works before the only valid path is retired.

| Phase | Action | Gate to enter | Owner |
|---|---|---|---|
| **0** | Land this plan; obtain D9, D6/D7 and the D2/D11 decisions | This document reviewed and the decisions recorded | Product owner + security reviewer |
| **1** | Deliver GYM-78 (approval → one org + one protected Owner, zero sites) and GYM-79 (emailed credential + forced change) and GYM-80 (Owner first site) | Phase 0 decisions; GYM-73 trusted boundary | GYM-78/79/80 owners |
| **2** | Add the application↔organization↔invitation linkage and the approved-request Owner-INSERT policy (**additive forward SQL**), and replace `invitation_recipient_owner_insert` in the *same* migration | Phase 1 complete; migration ownership claimed; isolated PostgreSQL acceptance | API + SQL owner |
| **3** | Add the **server-side provenance precondition** to the acceptance path, so an unlinked legacy invitation is refused **even while the route is still mounted** | Phase 2 applied and verified | API owner |
| **4** | Retire the web `/signup` route and its two links; make the copy truthful; rewrite the E2E canary `tests/e2e/book-demo.spec.ts:369-378` and the unit canaries `apps/web/src/lib/ui/auth.test.mjs:143`, `apps/web/src/lib/ui/invite.test.mjs:74` | Phase 3 in place — a direct `POST /v1/staff-invitations/accept` on an unlinked org must already fail | Web owner |
| **5** | Retire or constrain the legacy issuance route (A2) and the Admin site-creation bypass (A11) under the chosen D9 option | Phase 2 linkage live; D9 decided | API + SQL owner |
| **6** | Apply the **provider-side** signup setting, if the policy requires it, through the environment owner | Explicit environment-owner authorization and a dated read | Environment owner |
| **7** | Retire the legacy acceptance route (A4/A5) and the web `/invite` receiver, if the chosen D9 option permits | Phases 3 and 5 verified | API + web owner |
| **8** | Cleanup: remove the dead signup code, the unused `SIGNUP_PATH` constant and the retired copy | Phase 4 complete and stable | Web owner |

**Mixed-revision safety during phases 3–7.** The API is deployed independently
of the web. A refusal must be a **deliberate terminal status**, never an
ambiguous `404` and never a partial write (§7.8). The acceptance writes all
sit in one transaction
(`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:137`),
so a refusal cannot half-apply.

---

## 11. Fallback, forward-fix and ownership checklist

### 11.1 Fallback and forward-fix rules

- **App rollback does not undo SQL or token invalidation.** Never deploy an
  old API that ignores credential gates for newly created principals
  (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:339-342`).
- **Rollback is a forward fix, not a revert.** The available forward fixes are
  additive: re-point a destination, re-open a route, re-grant a narrowed
  column privilege, or re-link an application. None of them is a down-migration.
- **Making a hosted alias current does not retire the old writers.** The
  legacy acceptance path must be closed by its own guard, not by the fact
  that traffic now points elsewhere.
- **Revocation is not deletion.** The existing revoke route
  (`apps/api/src/owner-invitations/owner-invitations.controller.ts:40`) keeps
  the row, its digest and its audit trail. A bulk revocation needs a named
  actor and one audit event.
- **No blanket revocation and no blanket grandfathering** is assumed anywhere
  in this plan; both remain D9 choices (§6.2).

### 11.2 Ownership checklist

| # | Item | Owner | Authorization needed | Evidence required |
|---|---|---|---|---|
| 1 | D9 outstanding-invitation policy | Product owner + security/environment reviewers | Product/security signoff | A recorded decision, linked from the issue and the register |
| 2 | GYM-73 D6/D7 (email collision, shared identity) | Product owner + security | Product/security signoff | Same |
| 3 | GYM-72 D2 (activation actor), D11 (route prefixes) | Product owner / architecture reviewer | Product/architecture signoff | Same |
| 4 | GYM-78 approval + provisioning | GYM-78 owner | Ticket scope | The GYM-78 acceptance evidence |
| 5 | GYM-79 credential + gate | GYM-79 owner | Ticket scope | The GYM-79 acceptance evidence |
| 6 | GYM-80 first site | GYM-80 owner | Ticket scope | The GYM-80 acceptance evidence |
| 7 | Forward SQL (linkage, policy replacement, grant narrowing) | SQL owner | Migration ownership claim per `docs/database-migrations.md` | Isolated PostgreSQL acceptance + apply receipt |
| 8 | Auth-admin credential + mail provider | Environment owner + config repo (`-gymsas-config`, `main`) | Config delivery | A dated config-repo read; **not** a source change |
| 9 | Provider Auth signup setting (if required) | Environment owner | Explicit environment-owner authorization | A dated provider read per target |
| 10 | Web retirement + copy rewrite | Web owner | Ticket scope | The rewritten canaries and a browser journey |
| 11 | QA / hosted acceptance | QA | Deferred to a later authorized phase | Browser + real Auth + real PG evidence |

---

## 12. Regression matrix

### 12.1 Existing tests to reuse (no new framework, no broad cleanup)

| Test file | What it asserts today | What it would detect | Runnable in the preparation phase? |
|---|---|---|---|
| `apps/web/src/lib/auth/signup-submit.test.mjs` | The exact `signUp` call and `emailRedirectTo`; no token/return target; the three result kinds; provider errors collapse to the generic error; a null session is not success | Deleting the module fails the import — a loud, immediate signal | Source-read only (not executed) |
| `apps/web/src/lib/auth/auth-flow.test.mjs` | `AUTH_ENTRY_PATH`, `CALLBACK_PATH`; `emailRedirectTo` normalization; no token/`?`/`#`; neutral messaging; `postAuthDestination(true) === "/invite"` | Any accidental return target or token in a redirect URL | Source-read only |
| `apps/web/src/lib/auth/callback-flow.test.mjs` | Exactly one parameter `code`; blank code is missing; success → `/start` with cookie writes forwarded; a failed exchange still forwards cleared cookies; `next`/`returnTo`/`redirect`/`continue`/`state` cannot steer the destination; provider noise never reflected | A regression in the **shared** callback during a signup retirement | Source-read only |
| `apps/web/src/lib/auth/proxy-routing.test.mjs` | The exact `PROTECTED_PREFIXES` and `PUBLIC_AUTH_ROUTES` lists; the matcher entries; the `apps/web/src/proxy.ts` drift guard; cookie-preserving redirects; query/hash dropped; session headers carried | Removing `/signup` from only one of the two matcher copies | Source-read only |
| `apps/web/src/lib/auth/start-routing.test.mjs` | The full input→destination matrix; the invitation outranks every context; unavailable ≠ forbidden ≠ no-access; the minimal client projection | A new password-change / first-site / provenance-hold branch that is not added here. **GYM-73 T5 states this file must be extended** (`docs/security/gym-73-temporary-password-onboarding.md:346`) | Source-read only |
| `apps/web/src/lib/invitations/bridge.test.mjs` | Resolve/accept post exactly `{token}` with the bearer and `cache: "no-store"`; the token never appears in the URL; the Vercel bypass stays server-side; the failure vocabulary; network failure and missing config → `unavailable`, never `invalid` | A change in how the legacy relay talks to the API — the exact surface D9 cuts over | Source-read only |
| `apps/web/src/lib/invitations/pending-invitation-store.test.mjs` | Lexical shape; versioned namespaced key; the TTL; expired record removal; invalid tokens never written; storage failures degrade; the store never leaves a token in another key | The one-hour TTL vs. the 72 h invitation lifetime | Source-read only |
| `apps/web/src/lib/invitations/fragment.test.mjs` | Parse, capture, and the **read → strip → persist** order; the fragment is gone before anything can be sent | The fragment carrier if `/invite` is touched | Source-read only |
| `apps/web/src/lib/invitations/outcome.test.mjs` | Only acceptance or terminal `INVITATION_INVALID` clears the token; `ACCOUNT_UNCONFIRMED` preserves it; unavailable/5xx is never presented as invalid | The token-lifetime rules a D9 policy interacts with | Source-read only |
| `apps/web/src/lib/ui/auth.test.mjs` | The two screens' fields and labels; **login's cross-navigation must include `/signup` and `/invite`** (`:143`) | The signup-link replacement | Source-read only |
| `apps/web/src/lib/ui/invite.test.mjs` | All eight `/invite` states; the unauthenticated state offers `/signup` "Create account" (`:74`); invalid mentions expired/replaced/revoked/used; unavailable is retryable; no state carries a token | The invite-side signup link | Source-read only |
| `apps/web/src/lib/gym-31-architecture.test.mjs` | The structural invariants: no client sees the bypass secret, no client reaches Nest directly, no invitation token can be placed in a URL query string, the callback reads only `code`, `/invite` stays public and capture precedes resolve, login converges on `/start`, signup uses the publishable client only | The structural rules a cutover must not break. `:96` requires `apps/web/src/app/signup/page.tsx` to exist — deleting it fails this file until the list is updated | Source-read only |
| `apps/web/src/lib/gym-76-architecture.test.mjs` | The homepage points at `/book-demo` and contains **no** `href="/signup"` | That the marketing surface is already off signup | Source-read only |
| `apps/web/src/lib/ui/staff-surfaces.test.mjs` | Client vs server component ownership; sign-out stays a POST form; the signup form uses `createBrowserSupabaseClient` + `submitSignup` (`:250-256`) | A signup change made without updating the guard | Source-read only |
| `apps/web/src/lib/ui/staff-shell.test.mjs` | `/no-access` is a neutral access fact, never an outage; the recovery action hrefs are restricted to a whitelist that includes `/signup` (`:176`) | The whitelist must be updated when `/signup` is retired | Source-read only |
| `apps/web/src/lib/api/admin.test.mjs` | The Admin transport; issuing an invitation posts exactly `{email}`; a pending listing carries no token field; a rejection always sends the decision version; the application projection excludes receipt fields | Any change to the Admin invitation transport (a D9 outcome) | Source-read only |
| `apps/api/test/owner-invitations.e2e-spec.ts` | 401 without a token and 403 for owner/manager/ordinary/revoked-admin on all three Admin invitation routes; `Cache-Control: private, no-store`; the pending list carries no token | That the Admin invitation routes still require live Platform Admin eligibility | In-process HTTP with stubbed adapters — **no DB, no network** |
| `apps/api/test/owner-invitation-acceptance.e2e-spec.ts` | 401 without a token; 400 for a missing body token, a **query-string** token, or an extra `email` key; the service receives only `(bearerToken, verifiedId, bodyToken)`; `201`; no token in the response | That the acceptance routes still require a verified JWT and a body token, and never echo a token | In-process HTTP with stubbed adapters — **no DB, no network** |
| `apps/api/test/admin-provisioning.e2e-spec.ts` | 401 unauthenticated and 403 for owner/manager/user/revoked-admin across all 8 provisioning routes **and** the 3 lifecycle routes | That Admin provisioning and lifecycle stay Admin-only. The route list is explicit, so a *new* route is not auto-covered | In-process HTTP — **no DB** |
| `apps/api/test/admin-applications.e2e-spec.ts` | 401/403 and "service not called"; the projection excludes `idempotency`/`fingerprint`; 400 for a malformed `decisionVersion`; 404 for a missing application; 409 for a stale decision | The Admin application contract and its PII projection | In-process HTTP — **no DB** |
| `apps/api/src/owner-invitations/owner-invitations.service.spec.ts` | `normalizeInvitationEmail`; `isPendingInvitation` = unconsumed **and** unrevoked **and** unexpired | The unit-level definition of "pending" that the D9 policy references | Pure functions — **no DB** |
| `apps/api/src/owner-invitations/current-auth-account.service.spec.ts` | The exact provider endpoint, headers and the `apikey` + caller-JWT pairing; unconfirmed → `confirmed: false`; 503 for missing config, network failure, non-2xx, invalid JSON and a **different** Auth identity | The live identity check that a cutover must preserve | `fetch` stubbed — **no network** |
| `apps/api/test/database-security.integration.test.ts` | The real RLS/constraint proof: the restricted role is not superuser/BYPASSRLS/owner; invitation issue/replace/list/revoke with the no-active-Owner guard, the 72 h TTL, the sha256 digest, the "raw token never stored" proof, concurrent issue → one pending, audit-failure rollback; acceptance only for the confirmed invited account (wrong email, bad token, unconfirmed 403, existing Owner, revoked, expired, active/suspended orgs); the `42501` trigger error proven by a **direct runtime INSERT**; rollback on membership/consume/audit failure; the cross-organization RLS boundary; a pre-acceptance invitee sees no rows; `me.getContext` for provisioning/suspended owners and managers | **The file that would detect a cutover regression at the DB layer.** A change to the acceptance SQL must be reflected here | **PLANNED ONLY** — refuses to start unless `GYMTRACK_TEST_DATABASE_SOCKET` begins with `/tmp/gymtrack-rls.` (`apps/api/test/database-security.integration.test.ts:18-23`); needs a disposable PostgreSQL 17 |
| `apps/api/test/admin-applications.integration.test.ts` | Real-PostgreSQL review behavior against `private.demo_requests` | Partially — the review half, not the provisioning half | **PLANNED ONLY** |
| `apps/api/test/qa72-lifecycle.integration.test.ts` | Real-PostgreSQL provisioning + lifecycle readiness/activation semantics | The activation-gate regression if readiness changes | **PLANNED ONLY** |
| `tests/e2e/book-demo.spec.ts:369-378` | Navigates to `/signup` and asserts the copy "public gym signup is closed" plus the `/book-demo` link | **The loudest canary for a signup retirement.** It will fail on retirement until rewritten | **PLANNED ONLY** — browser |
| `tests/e2e/legacy-regression.spec.ts` | `/invite` without a token shows the honest recovery state; `/login` accessibility; an anonymous `/no-sites` lands on `/login` without a redirect loop | The public invitation receiver's honest-recovery state, which a cut-over invitee will see | **PLANNED ONLY** — browser |
| `tests/e2e/authentication.spec.ts` | `/dashboard?next=…` never redirects off-site; the fixed sign-in error copy; `/auth/callback?next=…&error_description=…` → 400 with no provider detail | The shared callback's open-redirect and error-vocabulary guards at browser level — **must not be touched by a signup retirement** | **PLANNED ONLY** — browser |
| `tests/e2e/admin-applications.spec.ts` | The "Approve (unavailable)" button exists and is disabled; a non-Admin is redirected to `/no-access`; an API failure renders unavailable, never a denial | The disabled-Approve state GYM-87 must not change | **PLANNED ONLY** — browser |

### 12.2 Required regression scenarios (future cases, to be authored with the
implementation — **not written or executed here**)

| # | Scenario | Layer | Existing anchor |
|---|---|---|---|
| R1 | Direct `GET /signup` after retirement — the route is gone or returns a deliberate redirect, and no account can be created from the app | Web | `tests/e2e/book-demo.spec.ts:369-378` (rewrite) |
| R2 | Direct `POST /v1/staff-invitations/accept` with a valid outstanding legacy token on an **unlinked** org — refused | API + DB | `apps/api/test/database-security.integration.test.ts:679-697` |
| R3 | Direct `POST /v1/staff-invitations/accept` with a valid token on a **linked and approved** org — accepted, one Owner | API + DB | `apps/api/test/owner-invitation-acceptance.e2e-spec.ts` |
| R4 | Two concurrent acceptances for the same org — exactly one Owner, no duplicate audit | API + DB | `apps/api/test/database-security.integration.test.ts:629-657` |
| R5 | Accept concurrent with the GYM-78 approval provisioning — no second Owner, no duplicate org | API + DB | `apps/api/test/database-security.integration.test.ts:510-516` |
| R6 | Expired / revoked / consumed legacy token — refused, and the invitation is not silently deleted | API + DB | `apps/api/test/database-security.integration.test.ts:649-650`, `:679-697` |
| R7 | An expired-but-unrevoked invitation no longer blocks new first-Owner issuance (the index-predicate correction) | DB | `apps/api/src/owner-invitations/owner-invitations.service.ts:157-168` |
| R8 | Cross-org / cross-email / forged token — refused with no partial write | API + DB | `apps/api/test/database-security.integration.test.ts:603-613`, `:615-622` |
| R9 | A direct-SQL runtime client that sets the GUCs — the new policy/trigger refuses it | DB | `apps/api/test/database-security.integration.test.ts:699-744` |
| R10 | Old web bundle → new API and new web bundle → old API — a deliberate terminal status, never a false success | Web + API | `apps/web/src/lib/invitations/contract.ts:178-199` |
| R11 | A stale `localStorage` pending token after a D9 revocation — the terminal "no longer valid" state, token cleared, no invitation loop | Web | `apps/web/src/lib/invitations/outcome.test.mjs:41-46` |
| R12 | `/start` with a pending invitation **and** an active credential gate — the gate wins; the invitation does not loop | Web | `apps/web/src/lib/auth/start-routing.test.mjs:12-29` (extend) |
| R13 | Existing Owner, Manager, custom-role staff, Platform Admin, dual-access and no-access actors all keep their destinations | Web | `apps/web/src/lib/auth/start-routing.test.mjs:31-123` |
| R14 | Login, logout, callback, cookie refresh and the proxy redirect for every actor class | Web + browser | `apps/web/src/lib/auth/callback-flow.test.mjs`; `apps/web/src/lib/auth/logout-flow.test.mjs`; `tests/e2e/existing-accounts.spec.ts` |
| R15 | A service outage during the cutover — unavailable, never "no access" and never "invalid invitation" | Web | `apps/web/src/lib/auth/start-routing.test.mjs:56-69` |
| R16 | The Admin site-creation path is denied for a new-flow (provenance) organization | API + DB | `apps/api/test/admin-provisioning.e2e-spec.ts:68-100` |
| R17 | A provider-level `signUp` from a non-app client — the identity exists but confers no tenant; `/v1/me/context` returns an empty organization list | API | `apps/api/test/database-security.integration.test.ts:899-900` |

### 12.3 Evidence labelling

| Label | Meaning | In this phase |
|---|---|---|
| **Source-only proof** | Read from the source at `5904c7c`; no execution | Every claim in §2–§9 |
| **Runnable without a DB or network** | Unit / in-process HTTP with stubbed adapters | `apps/api/test/*.e2e-spec.ts`, `apps/api/src/**/*.spec.ts` — **not executed in this phase** |
| **Planned: real PostgreSQL** | Needs a disposable PostgreSQL 17 (`/tmp/gymtrack-rls.` socket) | `apps/api/test/*.integration.test.ts` — **not executed** |
| **Planned: browser** | Needs Playwright and a running app | `tests/e2e/*` — **not executed** |
| **Planned: real Auth / hosted DEV** | Needs a real provider, a real mailbox, a deployed revision | GYM-78/79/80 acceptance, provider settings — **not executed** |

---

## 13. Prerequisites and gates before implementation

| # | Prerequisite | Blocks | Status |
|---|---|---|---|
| P1 | D9 recorded (grandfather / reissue / revoke-with-notice / let-expire) | A2, A4, A5, A11, W15, W19, W32 | **OPEN** — product owner + security/environment reviewers |
| P2 | GYM-73 D6 (email collision) and D7 (shared identity) decided | W15, W11, §7.9 | **OPEN** — product owner + security |
| P3 | GYM-72 D2 (activation actor) and D11 (route prefix convention) decided | A11, A15, §8 | **OPEN** — product owner / architecture reviewer |
| P4 | GYM-78 delivered (approval → one org + one protected Owner, zero sites) | The whole cutover | **Not delivered** |
| P5 | GYM-79 delivered (emailed initial credential + forced change + server gate) | W11, W15, W17, `/start` ordering | **Not delivered** |
| P6 | GYM-80 delivered (Owner first site) | The zero-site → active transition | **Not delivered** |
| P7 | The application↔organization↔invitation linkage designed and its forward migration claimed | A2, A4, A5, A11 | **Not started** — additive forward SQL only |
| P8 | The environment owner's decision on the provider Auth signup setting | The claim "public signup is closed" | **OPEN** — environment owner, separate authorization and evidence |
| P9 | An isolated-PostgreSQL acceptance environment available for the RLS changes | P7 | **Not available in this phase** |
| P10 | The D9 revocation/notice channel (if option C) and a named attributable actor | A2/A3 bulk operation | **OPEN** — product owner + security |

---

## 14. Exact decisions required before implementation

These are the decisions this plan cannot make on the product's behalf. Each
names the question, the owner, and what it unblocks.

1. **D9 — outstanding legacy invitations.** Which of A (grandfather), B
   (reissue through approval), C (revoke with notice) or D (let expire)?
   *Owner:* product owner + security/environment reviewers
   (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:416`).
   *Unblocks:* A2, A4, A5, A11, W15, W19, W32, and the §7.2 expiry-index trap.
2. **The application-linkage policy.** L1 (link forward only), L2 (link
   optional) or L3 (an acceptance path that requires an *approved* linkage)?
   *Owner:* product owner + security, jointly with D9. *Unblocks:* the
   provenance precondition in §10 phase 3 and the policy replacement in §4.1.
3. **GYM-73 D6 — an existing Auth account matching an approved application's
   email.** Fail-closed hold, verified claim, or auto-link? *Owner:* product
   owner + security (`docs/security/gym-73-temporary-password-onboarding.md:371`).
   *Unblocks:* W15, W11, and the §7.1 identity-litter risk.
4. **GYM-73 D7 — the same email as Owner in two organizations.** Allowed, or
   refused at acceptance? *Owner:* product owner + security (`:372`).
   *Unblocks:* §7.9.
5. **GYM-72 D2 — the activation actor and trigger for a zero-site
   organization.** *Owner:* product owner (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:409`).
   *Unblocks:* A11, A15, and GYM-80's transition.
6. **GYM-72 D11 — the route-prefix convention for any new command.**
   *Owner:* architecture reviewer (`:418`). *Unblocks:* the GYM-78 route shape
   that GYM-87's provenance check must reference.
7. **The provider signup setting.** Does the policy require disabling
   provider-side account signup, and who executes it? *Owner:* environment
   owner. *Unblocks:* the claim that public signup is closed.
8. **The replacement account journey for an invitee with no account.** Does
   one exist after GYM-79, or is `/signup` simply retired with a truthful
   message? *Owner:* product owner. *Unblocks:* W11, W15, W17 and the copy
   rewrite in §4.1.
9. **The bulk-revocation actor and audit shape**, if D9 option C is chosen.
   *Owner:* product owner + security. *Unblocks:* the operational execution of
   option C.
10. **Whether the DB should bind the accepted `auth_user_id` to the
    invitation's email** (§5.3 options (i)–(iii)). *Owner:* security
    reviewer. *Unblocks:* the M2/M3 hardening.

---

## 15. Evidence limits of this document

- **No application, migration, provider, database or deployment change was
  made.** The worktree contains exactly one new documentation file.
- **No test was executed.** Every "asserts" statement is read from test
  source. No PASS/FAIL is claimed anywhere in this document.
- **No database was contacted.** Every SQL statement is read from the
  migration files at `5904c7c` and was not executed.
- **No provider was contacted.** The hosted Auth configuration — including
  whether account signup is enabled, whether email confirmation is required,
  and the redirect allow-list — is **not established by source**. See §9.
- **The hosted exposed-schema configuration is not established by source**;
  only the local `supabase/config.toml:5-8` is visible.
- **Whether the `gymtrack_runtime` credential is obtainable outside the API
  process is not established by source.** The DB bypass mechanisms in §5.2 are
  stated as *credential-holder* mechanisms and are not claimed to be
  publicly reachable.
- **This is not proof of SQL safety and not proof of delivery.** It is a
  plan at a stated SHA.

---

## 16. Related documents

- [Root engineering guidance](../../AGENTS.md) — boundaries, branch conventions, commands
- [Product and domain context](../../CONTEXT.md) — "Supabase Auth user", "Organization", "Member", "Staff membership"; the `/signup` and Book a Demo scope
- [Sprint 2 organization onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) — the D1–D11 decision register and the transition model GYM-87 implements
- [GYM-73 temporary-password onboarding contract](../security/gym-73-temporary-password-onboarding.md) — the D1–D14 decision register and the trusted Auth boundary
- [Database and authorization boundary](../agents/database-security.md) — the GUC trust root
- [SQL migration workflow](../database-migrations.md) — forward-only migrations, ownership, apply receipts
- [Demo requests](../demo-requests.md) — the anonymous acquisition path

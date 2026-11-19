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
| Baseline reviewed | `develop` @ `e5489f9094ee2ec31407489c7e10398db97ea1ef` (after GYM-77/90/91, then GYM-92, GYM-82, GYM-93 and the GYM-78 preparation document merged). The preparation revision was written at `5904c7cb198754cda93fd2efbc9ef7f4a217e524`; §17 records the refresh |
| Branch | `docs/87-signup_invitation_cutover_plan` |
| Worktree | `/home/ubuntu/gymsas-gym87` (created from freshly fetched `origin/develop`) |
| Scoped commit | The documentation commits on `docs/87-signup_invitation_cutover_plan` — one file, `docs/implementation/gym-87-signup_invitation_cutover_plan.md`, revised in successive independent-review rounds. The reviewed SHAs are `a86aa5d` (round 1) and `55eec60` (round 2); **the exact final SHA and the commit count are recorded in the handoff**, not here, because naming them in the file they are in would make them stale |
| Phase | Source inventory, cutover design, decision packets, regression planning. **No application or migration changes.** |
| Companion records | [Sprint 2 onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) (D1–D11), [GYM-73 temporary-password contract](../security/gym-73-temporary-password-onboarding.md) (D1–D14) |

**What this document is.** A complete acquisition/access map at the reviewed
SHA; a per-path disposition matrix; the exact file/change map for the later
implementation; the outstanding-invitation decision packet; the database
bypass-resistance analysis; a cutover ordering; the provider-owned settings
inventory; the fallback/ownership checklist; and the regression matrix.

**What this document is not.** It does not disable `/signup` or any
invitation, change app behavior, invalidate tokens, author a migration, or
decide a product or security policy. GYM-72 **D9 is decided (owner,
2026-10-22): option A, grandfather**; this document records that choice and
does not reopen it. Other missing decisions are recorded as **OPEN** with
their owner, not guessed.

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
(`docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-337`).
Creation **C** is the only thing that confers a tenant, and its server-side
enforcement is what a cutover must change — not the button that starts it.

---

## 2. Acquisition and access map

Dispositions in this section are **proposals for the coordinator**, not
decisions. GYM-72 D9 (grandfather) and D11 (route convention) are now recorded,
and the GYM-73/GYM-78 decisions are in their registers. `OPEN` here therefore
means the **cutover work is not implemented**, not that the decision is
missing. Every `RETIRE` is **gated** — see §4.2.

**What "complete" means here, and what it does not.** This section maps
**every path that participates in acquisition, identity, invitation,
provisioning, lifecycle and access decisions** — the surface GYM-87 can
change. The app has **38 web routes** (33 pages + 5 route handlers) and
**48 API route handlers**; §2.1 maps 18 web routes, 15 acquisition *links*
and 1 disabled control (W33), and §2.2 maps 27 API routes. The remaining
**20 web routes** and **21 API routes** are named and bounded in the scope
notes below, so no route is left silently unreviewed. The W-rows are
**paths**, a mix of routes, links and one control; the disposition matrix
counts paths, not routes.

### 2.1 Web entry points (34 paths)

> **Scope of this table.** The rows below cover every acquisition and access
> path in the web app: the marketing and demo links, `/signup`, `/login`,
> `/invite` and its POST relays, the auth callback, logout, `/start` and the
> workspace decisions, and the Admin review, organization and invitation
> surfaces. The **20 web routes not listed here** fall into three groups with
> **different** trust boundaries, which must not be conflated:
>
> - **2 public marketing routes** — the home page
>   (`apps/web/src/app/page.tsx`, whose links are W1–W9) and the public
>   acquisition page (`apps/web/src/app/book-demo/page.tsx`, whose submission
>   relay **W10** *is* inventoried). **Neither reads `getMeContext()`**, and
>   both are the public acquisition surface that must remain truthful after a
>   signup retirement.
> - **1 Admin route** — the organization directory
>   (`apps/web/src/app/admin/organizations/page.tsx`), whose API surface is
>   **A6** (`GET /v1/admin/organizations`), **A8** (`GET
>   /v1/admin/organizations/:organizationId`), **A10** (`GET
>   /v1/admin/organizations/:organizationId/sites`), **A14** (`GET
>   /v1/admin/organizations/:organizationId/readiness`) and **A1** (`GET
>   /v1/admin/organizations/:organizationId/owner-invitations`). The overview
>   loader calls A6, A10, A14 and A1
>   (`apps/web/src/lib/api/admin.ts:946-991`) and the workspace loader calls
>   A8, A10, A14 and A1 (`apps/web/src/lib/api/admin.ts:993-1002`).
> - **17 authenticated business routes** — the `dashboard/members` (4),
>   `dashboard/memberships` (4), `dashboard/plans` (4), `dashboard/staff`
>   (2) and `dashboard/roles` (3) screens. These are behind
>   `getMeContext()`; they confer no
>   acquisition entitlement. `dashboard/staff` is the web surface of **A25**
>   (staff deactivation), whose policy this plan re-cites in §5.2 M7 and
>   §7.6 — so that pair is covered transitively, not left unreviewed.
>
> 2 + 1 + 17 = 20 out of scope, plus the 18 mapped above = the app's 38
> web routes. The `dashboard/roles` pages are GYM-82's role administration for
> existing staff: `getMeContext()`-guarded, no acquisition entitlement.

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
| W18 | Anonymous / signed-in | `GET /login` | `LoginForm` → `supabase.auth.signInWithPassword` | Supabase Auth; proxy moves a signed-in visitor to `/start` (`apps/web/src/lib/auth/proxy-routing.ts:77-79`) | n/a | Establishes a session | KEEP | `apps/web/src/app/login/page.tsx:22`; `apps/web/src/app/login/login-form.tsx:38-41` |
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

### 2.2 API routes relevant to acquisition and access (27 routes + 1
confirmed-absent route)

> **Scope of this table.** It covers the routes that participate in
> acquisition, identity, invitation, provisioning, lifecycle and access
> decisions — the surface GYM-87 can change. The remaining **21
> customer-domain routes** (`members` ×4, `memberships` ×4,
> `membership-plans` ×4, `membership-periods` ×3, `payments` ×2,
> `staff-roles` ×4) are **out of scope**: they are read/write business operations behind an existing
> live-membership scope, they confer no acquisition entitlement, and they are
> guarded by `@CustomerDomainHttp()` → `UseGuards(SupabaseJwtGuard)`
> (`apps/api/src/customer-domain/contracts/customer-http.decorator.ts:12-18`)
> plus the `x-organization-id` tenant header. They are named here so that no
> route is left unreviewed, not because a cutover touches them. 27 mapped +
> 21 out of scope = the app's 48 route handlers. GYM-82 added the four
> `staff-roles` handlers — `GET /`, `GET /permissions`, `GET /:roleId`,
> `POST /` (`apps/api/src/staff-roles/staff-roles.controller.ts:44,58,67,78`) —
> which are `@CustomerDomainHttp()` tenant routes like the rest of this group.

| # | Actor | Route / method | Caller | Guard | Service | Transaction / RLS / grant | Side effect | Disposition | Source |
|---|---|---|---|---|---|---|---|---|---|
| A1 | Platform Admin | `GET /v1/admin/organizations/:organizationId/owner-invitations` | Admin UI | `SupabaseJwtGuard` + `PlatformAdminGuard` | `listPending` (`apps/api/src/owner-invitations/owner-invitations.service.ts:80-111`) | `withIdentity`; RLS `admin_staff_invitations_select` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:6-12`) | none (read) | KEEP | `apps/api/src/owner-invitations/owner-invitations.controller.ts:21` |
| A2 | Platform Admin | `POST /v1/admin/organizations/:organizationId/owner-invitations` | Admin UI | same | `issueOrReplace` (`apps/api/src/owner-invitations/owner-invitations.service.ts:113-208`) | `withIdentityWrite`; org mutex; RLS `admin_staff_invitations_insert` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`) | INSERT invitation; revoke prior owner invitations; INSERT audit | **OPEN** | `apps/api/src/owner-invitations/owner-invitations.controller.ts:30` |
| A3 | Platform Admin | `POST /v1/admin/owner-invitations/:invitationId/revoke` | Admin UI | same | `revoke` (`apps/api/src/owner-invitations/owner-invitations.service.ts:210-248`) | `withIdentityWrite`; org mutex; `SELECT … FOR UPDATE`; RLS `admin_staff_invitations_update` | UPDATE `revoked_at`; INSERT audit | KEEP | `apps/api/src/owner-invitations/owner-invitations.controller.ts:40` |
| A4 | Any confirmed Auth account | `POST /v1/staff-invitations/resolve` | Browser (invitee) | `SupabaseJwtGuard` **only** | `resolve` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:92-130`) | `withIdentity`; GUCs `gymtrack.auth_email` + `gymtrack.invitation_token_hash` | none (read) | **REPLACE under D9 B/C, or under D once the 72 h TTL has drained and no pending legacy row remains** (under A the route stays mounted — §10 branch table, §13 P13) | `apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts:38` |
| A5 | Any confirmed Auth account | `POST /v1/staff-invitations/accept` | Browser (invitee) | `SupabaseJwtGuard` **only** | `accept` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:132-233`) | **one** `withIdentityWrite` tx; org mutex; `SELECT … FOR UPDATE`; RLS `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`); trigger `require_provisioning_owner_organization` (`:103-131`) | INSERT `app.staff_memberships` (`role='owner'`); UPDATE invitation `consumed_at`; INSERT audit | **REPLACE under D9 B/C, or under D once the 72 h TTL has drained and no pending legacy row remains** (under A the route stays mounted — §10 branch table, §13 P13) | `apps/api/src/owner-invitations/owner-invitation-acceptance.controller.ts:52` |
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
| A25 | Owner of the org | `POST /staff/:staffMembershipId/deactivate` | Browser | same | `StaffWriteService.deactivate` | `withCustomerWrite` + org mutex; RLS `owner_staff_deactivate_update` — live predicate `role IS DISTINCT FROM 'owner'` (Managers **and** custom-role staff; the protected Owner is excluded) | UPDATE `revoked_at` | KEEP | `apps/api/src/staff/staff.controller.ts:56`; `supabase/migrations/20261019120000_rbac_foundation.sql:148-163` |
| A26 | Anyone | `GET /` | — | none | `AppService` | none | none | KEEP | `apps/api/src/app.controller.ts:9` |
| A27 | Anyone | `GET /health` | — | none | — | none | none | KEEP | `apps/api/src/app.controller.ts:14` |
| A28 | Anyone | `GET /health/database` | — | none | `DatabaseService.checkReadiness` | reads `pg_roles`/`pg_class` | none | KEEP | `apps/api/src/app.controller.ts:19`; `apps/api/src/database/database.service.ts:126-160` |

**API tally: 27 routes + 1 confirmed-absent route — KEEP 23 (A15 carries an
OPEN activation-actor decision, noted on its own row and **not** counted as
OPEN) · REPLACE 2 (A4, A5) · RETIRE 0 · OPEN 3 (A2, A11, A20).** A20 is a
route that is confirmed **absent**, not a route that is kept.

> **No API route is reachable by an unauthenticated caller except A22
> (`POST /demo-requests`), A26, A27 and A28.** Every invitation, provisioning,
> lifecycle and application route is behind `SupabaseJwtGuard`; the Admin ones
> additionally behind `PlatformAdminGuard`, which re-checks live
> `private.platform_admins` membership per request
> (`apps/api/src/platform-admin/platform-admin.guard.ts:21-39`). The
> customer-domain routes that are **out of scope** for this map (§2.2 note)
> are also guarded, by `@CustomerDomainHttp()` → `UseGuards(SupabaseJwtGuard)`
> (`apps/api/src/customer-domain/contracts/customer-http.decorator.ts:12-18`).

### 2.3 Database seams

| Construct | File / line | What it does today | Cutover relevance |
|---|---|---|---|
| `gymtrack.auth_user_id` (and `auth_email`, `invitation_token_hash`, `invitation_organization_id`, `admin_readiness_organization_id`, `staff_admin_organization_id`) | set by `apps/api/src/database/database.service.ts:85-87` and `:101-103` | The identity assertion every policy trusts | A holder of the runtime DB credential can assert any identity. The DB cannot verify a Supabase JWT (`docs/agents/database-security.md:3`) |
| `invitation_recipient_owner_insert` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61` | **The only** policy that allows an Owner INSERT; matches GUCs only, with **no** `auth.users` reference | Must be replaced or revoked in the *same* forward migration that closes the legacy path, or a direct-SQL Owner mint stays open |
| `invitation_recipient_consume_update` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:65-89` | Consume only the presented invitation, only after the caller's own Owner row exists | Revoke together with the accept path |
| `require_provisioning_owner_organization()` trigger | `supabase/migrations/20261002182000_accept_owner_invitation.sql:103-131` | `BEFORE INSERT` only; refuses an Owner unless the org is `provisioning` | A GYM-78-approved org *is* `provisioning` at Owner-creation time, so this trigger already admits it — keep as is |
| `staff_memberships_single_active_owner_uidx` | `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`; Drizzle `apps/api/src/database/schema/staff-memberships.schema.ts:77-79` | **At most** one active Owner per org (partial on `revoked_at IS NULL`) | The real "one Owner" guard; "exactly one" is application-level only |
| `staff_memberships_active_member_uidx` | `supabase/migrations/20260930120000_auth_access_foundation.sql:96-97` | One active membership per (org, user) | Does **not** prevent the same person being Owner in two orgs (GYM-73 D7) |
| `staff_invitations_one_unconsumed_owner_per_org_uidx` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60` | One unconsumed/unrevoked owner invitation per org — **expiry is not in the predicate** | The index slot is **not** blocked by an expired row through the API, because `issueOrReplace` revokes every prior unconsumed/unrevoked owner invitation (expired ones included) in the same transaction before the INSERT (`apps/api/src/owner-invitations/owner-invitations.service.ts:157-168`). The expiry-agnostic predicate still matters for a **direct runtime insert** of a second pending owner invitation |
| `admin_staff_invitations_insert` / `_update` / `_select` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:6-12`, `:15-37`, `:40-54` | Platform-Admin issuance / revoke / list | The source of Owner-capable tokens; narrowing it is additive forward SQL |
| `GRANT SELECT, INSERT ON private.staff_invitations` (table level) | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63` | The runtime role reads **every** column, including `token_hash` | The cheapest direct reduction of the DB bypass surface (§5) |
| `GRANT INSERT (organization_id, auth_user_id, role) ON app.staff_memberships` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:93` | The only Owner-INSERT privilege | Must be revoked or re-scoped in the same migration that closes the legacy path |
| `GRANT UPDATE (revoked_at)` + `owner_staff_deactivate_update` | grant: `supabase/migrations/20261018085222_owner_staff_deactivation.sql:62`; **live policy**: `supabase/migrations/20261019120000_rbac_foundation.sql:148-163` (it DROPS and recreates the earlier `:45-58` policy with `role IS DISTINCT FROM 'owner'`) | One-way deactivation of Managers **and** custom-role staff (`role IS NULL`); the protected Owner is excluded | This is what currently prevents the runtime from revoking an Owner — the only thing holding the "at most one Owner" invariant closed against a mutation |
| `admin_sites_insert` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238` | **No** organization-status or provenance condition | The "new-flow Admin site bypass" the design record requires to be denied (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:359`) |
| `FORCE ROW LEVEL SECURITY` on every business/private table | `supabase/migrations/20261001100914_database_security_foundation.sql:38-45`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:174-179`; `supabase/migrations/20261019130000_demo_requests.sql:98-101` | Row-level enforcement for a non-owner, non-BYPASSRLS role | Keep. No `GRANT … TO anon \| authenticated \| service_role` exists anywhere in `supabase/migrations/` |
| `private.demo_requests` | `supabase/migrations/20261019130000_demo_requests.sql:19-73` | The application record a GYM-78 approval would link to | It has **no** `organization_id`; the linkage does not exist yet |
| `private.staff_invitations` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:111-125` | The invitation record | It has **no** application/request linkage column |
| `private.audit_events` + `audit_events_insert` | `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:127-136`, `:192-195` | Records `owner_invitation.*`, `organization.*`, `site.*`, `demo_request.rejected` | Add new event types only; the actor is a GUC, so audit is evidence of *the API's* behavior, not an independent record |

---

## 3. Disposition summary

| Class | Count | Paths |
|---|---|---|
| **KEEP** | 51 | 28 web (W1–W10, W12–W14, W16, W18, W20–W31, W34) + 23 API (A1, A3, A6–A10, A12–A19, A21–A28) |
| **REPLACE** | 3 | W11 (`/login` → "Create account" link), A4 (`POST /v1/staff-invitations/resolve`), A5 (`POST /v1/staff-invitations/accept`) — A4/A5 are replaced **under D9 B/C, or under D once the 72 h TTL has drained and no pending legacy row remains**; under A they stay mounted (§10 branch table, §13 P13) |
| **RETIRE** | 1 | W17 (`GET /signup` route and form) |
| **OPEN** | 7 | W15, W19, W32, W33 · A2, A11, A20 |

**Counting rule.** A path is counted in exactly one class. A15 is **KEEP**
with an open decision noted on its own row (the GYM-72 D2 activation-actor
question); it is not also counted as OPEN. **A21** is **KEEP** with an open
note on its own row as well (GYM-73 D11 — whether `/v1/me/context` stays
allowlisted while a credential gate is set); it is not counted as OPEN
either. A20 is a confirmed-**absent** route and is counted only as OPEN. Web
total 28 + 1 + 1 + 4 = 34; API total 23 + 2 + 0 + 3 = 28 rows, of which 27
are routes and one (A20) is absent.

### 3.1 The three classes this cutover must keep apart

- **Public Auth signup** (W11, W17): account creation only, no tenant. Target
  disposition is REPLACE/RETIRE of the *app's* offer. It cannot be withdrawn
  from the provider by app code.
- **Guarded Admin provisioning** (W31, A7, A11, A2): a Platform Admin creates a
  `provisioning` organization and issues an Owner invitation. Currently
  reachable **without** an approved application — this is the unapproved
  acquisition the design record requires GYM-87 to prevent
  (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:291`).
  Disposition is OPEN pending the cutover; D9 selected grandfather (A).
- **Verified recipient Owner acceptance** (W20, W21, A4, A5): the only path
  that confers the entitlement. It is server-enforced, transactional and
  RLS-gated. It is the thing a cutover must narrow **server-side**.

### 3.2 Why every RETIRE is gated

| Retired path | Gate | Why it cannot be retired first |
|---|---|---|
| W17 `GET /signup` | GYM-78/79/80 delivered **and** the replacement account journey exists (GYM-73 D5b/D6/D13 decided) | GYM-78/79/80 are not delivered. Removing the only account-creation path today would strand a real invitee who has a link but no account, while the approval/provisioning journey is not deployed — the acquisition funnel would end in a queue with no command |
| W15 the invite-side "Create account" link | **D9 decided (selected option A, grandfather)** **and** the replacement account journey implemented | W15 is **OPEN**, not RETIRE. A grandfathered legacy invitee still needs to create the account that lets them accept, so the link must survive until the replacement journey replaces it. This is why the cutover splits it into its own phase (§10 Phase 4b) |
| A4/A5 `POST /v1/staff-invitations/{resolve,accept}` | **Selected D9 option A (grandfather):** the route is **not** retired while a valid legacy invitation can still be accepted. Any later closure is gated on the 72 h TTL having drained and no pending legacy row remaining, with the policy and grant moved in the same forward migration (§13 P13). The B/C/D branches below are retained only as rejected alternatives | A5 is the only API path that can create an Owner (§4.2). Under A the route stays mounted for grandfathered rows; the residual direct-SQL Owner mint is an accepted risk of A, not an open decision. |
| A2 legacy issuance / A11 Admin site creation | **D9 decided (A)** and the cutover implementation | Both are the unapproved-acquisition surface (§7.3). Under A the Admin site path is what makes a grandfathered tenant operational (§6.2 option A), so A11 must be closed as part of the cutover before A is safe. |

---

## 4. Exact file and change map (proposed — **not applied**)

Nothing in this section is done. It is the concrete edit list a later
implementation worker would execute, per disposition class.

### 4.1 Later change list by disposition

| Disposition | Proposed file change | Nature |
|---|---|---|
| RETIRE W17 | Delete `apps/web/src/app/signup/page.tsx` and `apps/web/src/app/signup/signup-form.tsx`; delete `apps/web/src/lib/auth/signup-submit.ts` and its test `apps/web/src/lib/auth/signup-submit.test.mjs`; remove `"/signup"` from `PUBLIC_AUTH_ROUTES` (`apps/web/src/lib/auth/proxy-routing.ts:39`) **and** from `PROXY_MATCHER` (`apps/web/src/lib/auth/proxy-routing.ts:52`) **and** from the literal copy in `apps/web/src/proxy.ts:84`; update the three `/signup` pins in `apps/web/src/lib/auth/proxy-routing.test.mjs:35`, `:41`, `:48`; remove the `/signup` entry from the href whitelist in `apps/web/src/lib/ui/staff-shell.test.mjs:176` | Application code; no SQL; no provider call. **Gated on §10 Phase 4c**: the route is deleted only once neither W11 nor W15 still points at it. The dead `SIGNUP_PATH` constant (`apps/web/src/lib/auth/auth-flow.ts:25`) is removed in the cleanup phase (§10 Phase 8), not here |
| REPLACE W11 | Repoint the login cross-navigation action in `apps/web/src/lib/ui/auth.ts:149` to the decided replacement journey, and update the canary that pins it (`apps/web/src/lib/ui/auth.test.mjs:143`) | Application code + copy decision |
| REPLACE A4/A5 | Narrow `OwnerInvitationAcceptanceService.accept` (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:132-233`) with a server-side provenance precondition (Phase 3, **API only**). **Under D9 B/C** the precondition refuses an unlinked legacy invitation; **under D9 A/D it must NOT refuse grandfathered or still-valid legacy rows** — it applies to the new approved-request path only (§10 branch table). **Under D9 B/C, and under D once the TTL has drained**, the *same* new forward migration **drops** the policies defined at `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61` (`invitation_recipient_owner_insert`), `:65-89` (`invitation_recipient_consume_update`), the invitation read policies at `:5-11` (`invitation_recipient_select`), `:17-24` (`invitation_recipient_organization_select`) and `:29-38` (`invitation_recipient_active_owner_select`) — all five in that one file — and `GRANT INSERT (organization_id, auth_user_id, role)` at `:93` | Application + **additive forward SQL only**. The "same forward migration" requirement is about the **SQL** (the policy drops, the `GRANT INSERT` revocation and the new approved-request policy travel together); the API narrowing is a separate, earlier step (Phase 3). Both applied migrations — `supabase/migrations/20261002182000_accept_owner_invitation.sql` (which defines the dropped policies) and `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql` — are canonical registered history and are **never** edited (`supabase/migrations/README.md:5`); the rule that applied SQL is never rewritten is `supabase/migrations/README.md:7` |
| OPEN W15 | Repoint or remove the invite-side "Create account" link in `apps/web/src/lib/ui/invite.ts:142`, and update the canary that pins it (`apps/web/src/lib/ui/invite.test.mjs:74`) | Application code + copy decision. **Gated on D9** (§10 Phase 4b) — under D9 option A the link is still the only app-mediated way for a grandfathered invitee to create the account they need in order to accept |
| OPEN A2 | Narrow `admin_staff_invitations_insert` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`) to require a linked, approved application, and/or narrow `OwnerInvitationsService.issueOrReplace` (`apps/api/src/owner-invitations/owner-invitations.service.ts:113-208`) | Application + additive forward SQL; **decision D9 first** |
| OPEN A11 | Add an organization-status/provenance condition to `admin_sites_insert` (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238`) and/or to `createSite` (`apps/api/src/admin-provisioning/admin-provisioning.service.ts:248-273`) | Additive forward SQL; **decision D9/D2 first** |
| — (hardening, optional) | Add an invoker trigger on `app.staff_memberships` binding the inserted `auth_user_id` to the invitation email via `auth.users` (see §5.3 option (ii)). **Do not** narrow `GRANT SELECT ON private.staff_invitations` to exclude `token_hash` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63`): `resolve` and `accept` filter on the digest (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:108`, `:145`) and `accept`/`revoke` do full-row selects (`:153-157`; `apps/api/src/owner-invitations/owner-invitations.service.ts:223-227`), and PostgreSQL requires `SELECT` on a referenced column — such a grant breaks the flows rather than securing them | Additive forward SQL; security-reviewer decision (§5) |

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
retirement, and — under D9 B/C, or under D once the TTL has drained — the DB
policy must move in the same forward migration (§10 branch table). Under D9
A the route is not retired and the policy stays.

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
organization; (d) the inserted `auth_user_id` must be an **existing Auth
principal**, because of the FK `staff_memberships_auth_user_id_fkey`
(`supabase/migrations/20260930120000_auth_access_foundation.sql:86-91`); (e)
no browser-facing role can touch any of it.

**What the database does not guarantee:** that the Owner is the *invited*
person — the FK proves the identity **exists**, not that it is the invitee or
that it is confirmed; that the invitation came through an approved
application; or that the actor is who the audit row says.

### 5.2 Concrete mechanisms (all require the runtime DB credential — none is
publicly reachable)

| # | Mechanism | Evidence | Blast radius |
|---|---|---|---|
| **M1** | Platform-Admin impersonation through `gymtrack.auth_user_id`: every Admin policy tests `EXISTS (… FROM private.platform_admins pa WHERE pa.auth_user_id = current_setting('gymtrack.auth_user_id', true)::uuid …)` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:10`, `:24`, `:44`, `:51`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:206`; `supabase/migrations/20261019140000_admin_application_review.sql:26` | The whole Admin surface. Not a public bypass — it requires the runtime credential |
| **M2** | The Owner-INSERT policy does not bind the Auth account to the invitation: it matches `auth_user_id`, invitation email, token digest and organization **from GUCs only**, with no `auth.users` reference | `supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61` | One Owner per provisioning organization, attributed to the **wrong existing** Auth principal — the FK `staff_memberships_auth_user_id_fkey` still requires a real `auth.users` row (`supabase/migrations/20260930120000_auth_access_foundation.sql:86-91`), so this cannot mint a non-existent identity. The API closes the email match (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:159-164`); the DB does not |
| **M3** | No confirmation or email binding in SQL: the only confirmation evidence is the API's provider round-trip | `apps/api/src/owner-invitations/current-auth-account.service.ts:69-70`; `supabase/migrations/20261002182000_accept_owner_invitation.sql:103-124` | An Owner row for an **unconfirmed** existing Auth account, at the DB layer only. The FK proves the account exists, not that it is confirmed |
| **M4** | Token secrecy is a server-side convention: the runtime role has **table-level** `SELECT` on `private.staff_invitations`, including `token_hash` | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63` | A compromised runtime credential can read every pending digest. The digest is not usable against the API (the API needs the preimage) |
| **M5** | Legacy issuance is a privileged acquisition path with no application linkage — there is no linkage column or table to check | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:15-37`; `supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:111-125`; `supabase/migrations/20261019130000_demo_requests.sql:19-73` | An Admin can create a first Owner for an org that never passed a dashboard decision |
| **M6** | `staff_invitations_one_unconsumed_owner_per_org_uidx` ignores expiry | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`; the API-side replace at `apps/api/src/owner-invitations/owner-invitations.service.ts:157-168` | Through the API, issuance is **not** blocked: `issueOrReplace` revokes every prior unconsumed/unrevoked owner invitation — expired ones included, there is no `expires_at` condition — in the same transaction before the INSERT, so the index slot is freed. The residual is that the **expiry-agnostic predicate** also governs a *direct runtime insert* of a second pending owner invitation, which the API never performs |
| **M7** | `require_provisioning_owner_organization()` is `BEFORE INSERT` only; there is no equivalent guard on `UPDATE` | `supabase/migrations/20261002182000_accept_owner_invitation.sql:129-131` | Closed in practice by privilege — the only `UPDATE` grant on `app.staff_memberships` is `GRANT UPDATE (revoked_at)` (`supabase/migrations/20261018085222_owner_staff_deactivation.sql:62`), and the live policy `owner_staff_deactivate_update` requires `role IS DISTINCT FROM 'owner'` (`supabase/migrations/20261019120000_rbac_foundation.sql:148-163`), so an Owner row cannot be revoked by the runtime |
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
| **(i)** | **Not viable as a grant narrowing.** Excluding `token_hash` from a column-scoped `GRANT SELECT` (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:63`) **breaks** the flows that need it: PostgreSQL requires `SELECT` on a column referenced in a `WHERE` clause, and `resolve`/`accept` filter on the digest (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:108`, `:145`); `accept` and `revoke` additionally do **full-row** selects (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:153-157`; `apps/api/src/owner-invitations/owner-invitations.service.ts:223-227`), which a column-scoped grant would also fail. The only workable form is to move the invitation lookups into a `SECURITY DEFINER` function owned by a role outside `gymtrack_runtime` — a larger change than a grant edit | **Net effect on M4 is small**, and the cost is a privileged function. Option (ii) is the better trade for the same goal; option (i) is recorded as *considered and set aside*, not as a cheap win |
| **(ii)** | Add an invoker trigger on `app.staff_memberships` (alongside `require_provisioning_owner_organization`, `supabase/migrations/20261002182000_accept_owner_invitation.sql:103-131`) that verifies the GUC email against `auth.users.email` for the `auth_user_id` being inserted. This **builds on** the existing FK `staff_memberships_auth_user_id_fkey` (`supabase/migrations/20260930120000_auth_access_foundation.sql:86-91`), which already proves the identity exists — the trigger binds the *email*, not only the id | Closes M2/M3 at the DB layer; requires a new forward grant on `auth.users` |
| **(iii)** | Replace `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`) with an approved-request Owner-INSERT policy — **conditional on the legacy path being closed** (§4.1, §10 **Phase 7**), and Phase 7 runs under **D9 option B/C, or under D after the 72 h TTL has drained and no pending legacy row remains** (§10 branch table, §13 P13). It does **not** run under D9 option A | Required by §4.2 under B/C, and by the deferred D closure under D (P13); also the seam that makes the provenance rule real. Must not be applied before D9 is decided and the legacy handling is live, or outstanding legacy invitees are stranded. Phase 7 drops the invitation policies and revokes the `GRANT INSERT` in the **same** migration |

### 5.4 Explicitly forbidden

No destructive migration, no `DROP TABLE`/`DROP COLUMN`/`TRUNCATE`, no rewrite
of applied SQL (`supabase/migrations/README.md:7`); no deletion of
`private.staff_invitations` rows (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:335-337`);
no global Auth deletion (`:285`); no fake invitation GUCs, broad staff grants
or an Auth admin key used as business authorization (`:317-321`); no weakening
of tests, grants, policies or validation; no dashboard SQL; no hosted apply
or configuration write in this ticket; no provider call.

---

## 6. Outstanding-invitation decision packet (GYM-72 **D9** — DECIDED 2026-10-22)

> **D9 is DECIDED** in the repository's own register:
> "Inventory; choose approved grandfathering/reissue/revoke; prevent new
> acquisition bypass; no data deletion — Product owner plus
> security/environment reviewers; GYM-87/88"
> (`docs/architecture/sprint2-organization-onboarding-lifecycle.md` §H.1).
>
> **The product owner chose option A, Grandfather, on 2026-10-22**: the
> outstanding legacy invitations keep their valid acceptance until they expire,
> and **no invitation is really revoked**. Revoke-with-notice (option C) was
> rejected. The other options stay in this packet as the rejected alternatives
> and as the analysis the choice rests on; they are not re-opened here.
>
> The consequences the option A row already states stay attached to the
> decision: the legacy acceptance path may still create an Owner for an
> organization with no approved application, and the direct-SQL Owner mint
> exposure stays open for grandfathered rows. Both are recorded risks of the
> chosen option, not open questions.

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
| **A. Grandfather — SELECTED (2026-10-22)** | Outstanding pending invitations stay valid and may still be accepted after the cutover | **Not "no change".** Phase 3 adds the provenance precondition for the **new** approved-request path only (the legacy path keeps accepting), and Phase 5 narrows A2 to linked, approved applications and closes A11 — which is **additive forward SQL** on `admin_sites_insert` (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238`). Phase 7 does **not** run, so the legacy invitation policies and `GRANT INSERT` stay (§10 branch table) | **High** — a legacy invitation still creates an Owner for an organization with **no approved application** (the unapproved acquisition of `docs/architecture/sprint2-organization-onboarding-lifecycle.md:291`). Existing Owners/Managers are unaffected; the same email could become Owner in two orgs (GYM-73 D7) | The product accepts that legacy invitees can still become Owners without a dashboard approval; GYM-73 D7 is resolved; the 72 h TTL bounds exposure. **A grandfathered tenant is only non-operational while it has zero sites** — `POST /v1/admin/organizations/:id/sites` (A11) adds a site to a `provisioning` organization with **no** provenance or status condition, and `activate` then needs only `siteCount ≥ 1` **and** `activeOwnerCount === 1` (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-77`), both of which a legacy invitation can satisfy. Under option A, **A11 must be closed first, or this risk statement must say explicitly that a grandfathered legacy tenant can reach `active`**. The residual **direct-SQL Owner mint** (§5.2 M1–M3) also remains open for grandfathered rows, because the legacy policies and `GRANT INSERT` are not revoked — that exposure is an **explicit risk acceptance of this option** and must be recorded with it |
| **B. Reissue through the approval flow — rejected** | The invitee is re-provisioned by GYM-78 (Auth + Owner + credential) instead of consuming the legacy token; the legacy token is revoked | The GYM-78 provisioning path; the **existing** revoke route (`apps/api/src/owner-invitations/owner-invitations.controller.ts:40`); an additive application↔organization↔invitation linkage | **Medium** — if the invitee already has an Auth account, the re-issue is a GYM-73 D6 collision and holds, and it cannot be resolved by matching the email: the approval records the principal it created, and an existing identity is only re-used through the D7 decision, never inferred from an email address. A mid-onboarding Owner/Manager could be stranded if re-issue fails | GYM-73 D6/D7 approved; the GYM-78 orchestrator and the credential gate exist; the re-issue is idempotent and never creates a second Owner; a durable attempt/reconciliation record exists |
| **C. Revoke with notice — rejected** | All outstanding legacy invitations are revoked, with a communication to the invitee | The existing per-invitation revoke route + audit (`apps/api/src/owner-invitations/owner-invitations.service.ts:235-245`); a **bulk** path is needed (Admin actor + one audit event, or a migration-owned UPDATE — a hosted write, **not** authorized here) | **Medium-high** — an invitee who already created their Auth account loses the only path to an Owner and becomes a "confirmed email, no tenant" identity (§7.1) and a later D6 collision risk | The invitee can be re-onboarded through option B or a self-serve re-request; the notice channel exists; revocation is **not** deletion (row and audit remain); the bulk operation is attributable to a named actor and audited |
| **D. Let expire — rejected** | Do nothing; the 72 h TTL closes the window | **Not "no change".** Phase 3 adds the provenance precondition for the **new** approved-request path only; the legacy path keeps accepting until the TTL drains. Phase 5 retires A2 and closes A11 — **additive forward SQL** on `admin_sites_insert` (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238`). Phase 7 does **not** run while a legacy row can still be accepted; it runs **after** the TTL has drained (§10 branch table) | **Low** operationally, but the window stays open for up to 72 h after the cutover, during which an outstanding legacy invitation can still be accepted and create an Owner. Expired-but-unrevoked rows do **not** block a later API issuance — `issueOrReplace` revokes them first (`apps/api/src/owner-invitations/owner-invitations.service.ts:157-168`) — but they linger as historical rows and still occupy the expiry-agnostic index predicate for a direct runtime insert (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`). The **direct-SQL Owner mint** stays open for the residual window, and a legacy tenant is only non-operational while it has **zero sites** (§7.3) | The cutover can tolerate a ≤72 h window in which an unapproved Owner can be created; the residual index interaction is understood rather than open. Option D is a **deferred** closure: Phase 7 runs only **after** the TTL has drained and no pending legacy row remains — a named owner must own that trigger (§13 P13) |

### 6.3 The other three dimensions the packet must cover

| Dimension | State today | What must be decided |
|---|---|---|
| **Approved / unapproved / legacy provisioning org** | `app.organizations.status` is `provisioning`/`active`/`suspended` (`apps/api/src/database/schema/organizations.schema.ts:15-18`); **nothing in the schema can express "this org came from an approved application"** — `private.staff_invitations` has no application column and `private.demo_requests` has no organization column | Whether a provisioning org without an approved-application linkage may still accept a legacy Owner (this is the whole of A vs. B/C) |
| **Existing active Owner** | `issueOrReplace` refuses when an active Owner exists (`apps/api/src/owner-invitations/owner-invitations.service.ts:144-155`); `accept` re-checks (`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:177-188`); the DB index is the backstop (`supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`), surfaced to the API as the `23505` mapping at `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:227-232` | Whether a pending invitation for an org that already has an Owner is revoked as hygiene, or simply left to expire (harmless — acceptance is refused) |
| **Confirmed / unconfirmed / shared Auth identity** | Confirmation is enforced by the API's provider round-trip (`apps/api/src/owner-invitations/current-auth-account.service.ts:69-70`; the check itself is `verifyConfirmedAccount` at `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:57-60`, whose `403 ACCOUNT_UNCONFIRMED` factory is at `:30-36`). The same email may be Owner in two organizations, because `staff_memberships_active_member_uidx` is scoped to `(organization_id, auth_user_id)` (`supabase/migrations/20260930120000_auth_access_foundation.sql:96-97`) | GYM-73 **D6** (existing-email collision, fail-closed) and **D7** (shared identity; verified reuse deferred) — both decided 2026-10-22 (`docs/security/gym-73-temporary-password-onboarding.md` §7.1) |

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
nothing. `GET /v1/me/context` answers `200` with a **three-key** body
`{ user: { id, email? }, organizations: [], platformAdmin: false }`
(`apps/api/src/me/me.service.ts:108-115`). The integration test asserts the
empty `organizations` list for an identity whose membership was **revoked**
and for an unknown id
(`apps/api/test/database-security.integration.test.ts:899-900`); the
`platformAdmin: false` half is stated in the controller comment
(`apps/api/src/me/me.controller.ts:16-18`).

**Blast radius: no tenant access is conferred.** The risk is *identity
litter*: a growing set of provider accounts with no tenant, which later
collide with GYM-73 D6 and with the GYM-78 approved-request Owner INSERT.
**Smallest forward correction: none is required for safety** — the DB/RLS
surface already denies everything. Stopping *new* identities is a
**provider-side signup setting** decision (§9), not an application change.

### 7.1a The shipped `/signup` copy asserts an invitation binding the code
does not implement

This is a **live** finding at the reviewed SHA, independent of the cutover.

| Where | What it asserts |
|---|---|
| `apps/web/src/lib/ui/auth.ts:100` | "Public gym signup is closed. This page only creates the account tied to your invitation; accept the invitation from the same browser." |
| `apps/web/src/lib/ui/auth.ts:94` | "Gymtrack accounts are created from an invitation, so the address you use must be one an organization invited." |
| `apps/web/src/lib/ui/auth.ts:63`, `:68` | The field is labelled "Invited email address" with the hint "Use the address your Gymtrack invitation was sent to." |
| `CONTEXT.md:44-46` | "The legacy `/signup` route remains only to create the account tied to a staff invitation; GYM-87 owns its provider/invitation cutover." |
| `tests/e2e/book-demo.spec.ts:369-378` | The E2E canary asserts the page's "public gym signup is closed" sentence and the `/book-demo` link. It does **not** assert the invitation-binding clause, and it does **not** assert that the page cannot create an account — it is a tripwire for the retirement, not a proof of the restriction |

**What the code does.** `submitSignup` passes only `email`, `password` and
`emailRedirectTo` to `supabase.auth.signUp`
(`apps/web/src/lib/auth/signup-submit.ts:63-67`). The pending invitation is
read only to choose the **post-session destination**
(`postAuthDestination(hasPendingInvitation)` → `/invite`,
`apps/web/src/lib/auth/auth-flow.ts:52-58`); it never gates creation. The
page performs no invitation check of any kind
(`apps/web/src/app/signup/page.tsx:27-34`).

**Consequence.** The account-creation restriction is **copy-only today**. The
app asserts an invitation-bound entitlement it does not enforce, and a
browser can create an account for **any** email. The E2E canary asserts the
"public gym signup is closed" sentence and the demo link — it does **not**
assert the invitation-binding clause, and it does **not** assert that the
page cannot create an account, so it is a tripwire for the retirement rather
than a proof of the restriction. Note also that the Playwright suite is not
part of `pnpm check`, and the CI job at `.circleci/config.yml:50` runs
`pnpm check` (the same job also runs the migration-history validation and,
in a separate job, the isolated-PostgreSQL suite) — `pnpm check` does not
include `test:e2e`, so the canary is not a CI gate in its own right.

**What GYM-87 can do now, without GYM-78/79/80.** Two independent
corrections, both within GYM-87's own scope:

1. **Make the copy true by removing the false claim.** The copy stops
   asserting an invitation binding the code does not apply. The *other*
   branch — keep the copy and enforce the restriction — would be an
   invitation-scoped account-creation operation, i.e. an API change, and is
   **not authorized here**; that branch is a product decision recorded in
   §14 item 12, and until it is taken the copy must not claim the
   restriction. Either way the *current* mismatch must not survive the
   preparation phase.
2. **Correct `CONTEXT.md:44-46`** or record explicitly that it continues to
   describe the intended end state rather than the current behavior — the
   domain context is the document a later reader trusts about the route's
   scope.

Neither correction disables signup or changes application behavior; both are
documentation and copy changes. The E2E canary that pins the copy
(`tests/e2e/book-demo.spec.ts:369-378`) must be rewritten **in the same
phase** as the copy change, or it will fail against the corrected text
(Phase 0b, §10). Enforcement of the restriction — i.e. an invitation-scoped
account creation — would be an API change and is **not** authorized here.

### 7.2 Outstanding legacy tokens across a cutover

Covered by the decision packet (§6). Two concrete traps:

1. An **expired but unrevoked** legacy invitation still matches the
   expiry-agnostic index predicate
   `staff_invitations_one_unconsumed_owner_per_org_uidx`
   (`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`).
   It does **not** block a later API issuance, because `issueOrReplace`
   revokes every prior unconsumed/unrevoked owner invitation — expired ones
   included, there is no `expires_at` condition — in the same transaction
   before the INSERT
   (`apps/api/src/owner-invitations/owner-invitations.service.ts:157-168`).
   The residual consequence is narrower and must not be overstated: the
   expiry-agnostic predicate also governs a **direct runtime insert** of a
   second pending owner invitation, and an expired legacy row lingers as a
   historical record that the D9 policy must account for.
2. A **pending** token for an email that GYM-78 later provisions produces two
   Owner memberships for one email across two organizations (§7.9).

### 7.3 A provisioning org with an invitation but no approved application

Mechanism: `status='provisioning'` is the default and any provisioning org
may carry a first-Owner invitation
(`supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:27-30`);
acceptance checks only `status='provisioning'` plus "no active Owner"
(`apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:168-175`,
`:177-188`). There is no linkage column or table. While it has **zero
sites** such an org cannot be activated
(`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-75`), so it is
not operational — **but that is not a durable invariant**: A11
(`POST /v1/admin/organizations/:id/sites`) adds a site to a `provisioning`
organization with **no** provenance or status condition
(`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:234-238`),
and a legacy Owner plus one site satisfies `activate`'s two preconditions
(`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-77`). A legacy
Owner can therefore be minted in it **and** the tenant can reach `active`.
**Smallest forward correction: additive** — a nullable linkage written by the
GYM-78 path and read by the acceptance path (never browser-supplied), plus the
A11 provenance condition (§4.1).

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
| Unconfirmed account | `403 ACCOUNT_UNCONFIRMED` | `apps/api/src/owner-invitations/owner-invitation-acceptance.service.ts:57-60` (the `403` factory at `:30-36`); `apps/api/test/database-security.integration.test.ts:621-622` |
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
| `accept` concurrent with `issueOrReplace` | Both take the same advisory mutex (`apps/api/src/admin-provisioning/organization-write-lock.ts:7-14`); the index protects the replace-then-insert sequence | **No existing test covers this race.** The nearest evidence is the org-mutex serialization proven at `apps/api/test/database-security.integration.test.ts:629-657` and the two-concurrent-`issueOrReplace` case at `:510-516` (which is *issue vs issue*, not accept vs issue). This is a **future case** (§12.2 R5) |
| `accept` concurrent with `activate` | `activate` requires ≥1 site and exactly one active Owner (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-77`); a zero-site org cannot be activated, so the racing activation fails | **No existing test covers this race** — the same nearest evidence as the row above; a **future case** |
| `accept` concurrent with a direct runtime insert (M2) | The partial unique index is the last line; one transaction gets `23505` | `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100` |
| The GYM-78 approval provisioning concurrent with a legacy `accept` for the same organization | Both would take the same organization mutex; the index and the API's "no active Owner" check decide | **No existing test covers this race** — a **future case** (§12.2 R5) |

**Residual gap:** the invariant is **"at most one"**, not "exactly one" — the
index is partial on `revoked_at IS NULL`, so revoking the last Owner opens the
slot. The runtime role cannot revoke an Owner today: the live policy
`owner_staff_deactivate_update` requires `role IS DISTINCT FROM 'owner'`
(`supabase/migrations/20261019120000_rbac_foundation.sql:148-163`), and the
API refuses the protected Owner
(`apps/api/test/staff-deactivation.integration.test.ts:271-273`). This is
therefore closed by privilege, not by constraint.

A second mutation path exists and is not covered by that privilege: the FK
`staff_memberships_auth_user_id_fkey` is `ON DELETE CASCADE`
(`supabase/migrations/20260930120000_auth_access_foundation.sql:86-91`), so
**deleting the Auth principal** removes the Owner membership and reopens the
index slot, leaving a `provisioning` organization with zero active Owners
(`activate` then fails on `activeOwnerCount !== 1`). This is a
provider-side operation, it is inside GYM-73 D6/D7 and GYM-75/85's scope, and
GYM-87 does not authorize any Auth deletion.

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
| Stale pending token in `localStorage` | The record lives at most **one hour** (`apps/web/src/lib/invitations/pending-invitation-store.ts:41`) against a 72 h invitation lifetime (`apps/web/src/lib/invitations/contract.ts:31`); a revoked token resolves to `invalid` and the token is cleared (`apps/web/src/lib/invitations/outcome.ts:33-35`; `apps/web/src/lib/invitations/outcome.test.mjs:41-46`), and a locally expired record is removed from storage (`apps/web/src/lib/invitations/pending-invitation-store.test.mjs:85-93`) | `apps/web/src/lib/invitations/outcome.ts:33-35`; `apps/web/src/lib/invitations/pending-invitation-store.test.mjs:85-93` |

**Smallest forward correction:** return a **deliberate, documented** terminal
status for the retired operation rather than an ambiguous `404`, and keep the
terminal-vs-transport vocabulary explicit. This is an application-level change
only; the web parsers already tolerate a terminal `400`
(`relayHttpStatusFor`, `apps/web/src/lib/invitations/contract.ts:182-197` —
`case "invalid": return 400`).

**Highest-probability silent web regression:** editing the proxy matcher for
the signup removal and accidentally dropping `"/invite/:path*"`, which is the
entry that refreshes the Supabase session for the invite page and its POST
relays (`apps/web/src/lib/auth/proxy-routing.ts:54-56`). The drift guard
(`apps/web/src/lib/auth/proxy-routing.test.mjs:57-68`) catches a mismatch
between the two matcher copies but **not** a consistent-but-wrong list — the
exact-list guard at `:35`, `:41` and `:48` is the one that pins the contents
and must be updated with the list.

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
provisioned organization (the existing mechanism, §6). (ii) If the same email
should not be an Owner elsewhere, that is the **GYM-73 D7 shared-identity
decision**, not a technical default — it is OPEN
(`docs/security/gym-73-temporary-password-onboarding.md:372`) and this plan
does not decide it. (iii) *If and only if* D7 is decided as "one Owner
identity across organizations", the acceptance precondition becomes a
cross-organization active-Owner lookup for the target email; that change is
**gated on D7** (§14 item 4) and is **not authorised by this plan**.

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
| **GYM-78** | Approval provisions exactly one gym and a protected Owner, bound to the submitted applicant email, with **no** site | `/admin/applications` list/detail/reject only; **no** approve route (A20); the Approve button is a literal `disabled` element (`apps/web/src/app/admin/applications/[applicationId]/page.tsx:102-109`) | There is no **application → operation → organization → Auth principal** linkage, no durable request→organization record, and no approved-request Owner-INSERT policy. `private.demo_requests` has no `organization_id`; `private.staff_invitations` has no application id. **The merged [GYM-78 preparation packet](gym-78-approval-provisioning-plan.md) is the upstream planning reference** for that flow: its §3 fixes the protected-Owner invariants, §4 the proposed operation/identity binding, §5 the failure and recovery matrix, §7 the Auth-adapter boundary — and its **B1–B8 are still OPEN**, so nothing there is an approved contract and none of it is implemented |
| **GYM-79** | The approved Owner receives an emailed initial credential and must change it before normal operations | No credential issuance, no password-change state, no gate. `StartDestination` has no such member (`apps/web/src/lib/auth/start-routing.ts:35-47`); grep finds no password route/mutation anywhere in `apps/web` | The **trusted Auth-administration boundary does not exist**: the repo has **no** Auth admin credential (`apps/api/.env.example:1-11` lists no secret key), and `CurrentAuthAccountService` is read-only against `/auth/v1/user` (`apps/api/src/owner-invitations/current-auth-account.service.ts:30-36`) — it is **not** a user-creation adapter |
| **GYM-80** | The Owner creates the first site after the first login | `AdminLifecycleService.activate` refuses `siteCount < 1` (`apps/api/src/admin-lifecycle/admin-lifecycle.service.ts:74-75`); `createSite` is Platform-Admin-only (`apps/api/src/admin-provisioning/admin-provisioning.controller.ts:17-19`); `MeService` returns no operational site choices for a provisioning Owner (`apps/api/src/me/me.service.ts:124-130`) | **A zero-site approved org cannot be activated by any actor.** The onboarding design requires the first site to be Owner-created, and the Admin path must be denied for new-flow provenance (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:313-315`, `:359`) |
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
| **Redirect / Site URL allow-list** | **Provider** (Auth URL configuration) | `docs/database-migrations.md:14`; `docs/environments.md:9` | A dated provider read per target; the environment owner confirms. **NOT VERIFIED** |
| **Redirect URI used by the app** | **App** | `signupEmailRedirectTo(origin)` → `<origin>/auth/callback` (`apps/web/src/lib/auth/auth-flow.ts:46-50`) | — |
| **JWT issuer / audience / JWKS** | **App** (derived from `SUPABASE_URL`) | `apps/api/src/auth/supabase-jwt.service.ts:7-9` | — |
| **Auth admin / secret key** (needed by GYM-78/79) | **App** (new server-only variable) + **config repository** for delivery | Does not exist yet: no secret key in `apps/api/.env.example:1-11`; specified by `docs/security/gym-73-temporary-password-onboarding.md:76-97` | The GYM-73 implementation plus the config-repo delivery of the secret. **NOT VERIFIED** |
| **Auth mailer** (Supabase's own messages) | **Provider** + environment owner (GYM-73 **D5a**, OPEN) | `supabase/config.toml:5-8` is the local-only surface; no project SMTP values in this repository; `docs/security/gym-73-temporary-password-onboarding.md` §1 | A D5a decision plus a provider configuration read. **NOT VERIFIED** |
| **Application sender** (the temporary-password message) | **App** (new server-only transport credential) + **config repository** (GYM-73 **D5b**, OPEN) | Does not exist: no mail transport, credential or template in `apps/`; `docs/security/gym-73-temporary-password-onboarding.md` §1.1 | A D5b decision, the credential delivery and GYM-79's implementation. **NOT VERIFIED** |
| **Runtime DB credential** | **Config repository** (`trackgym101/-gymsas-config`, target `main`) | `apps/api/.env.example:1-3`; `docs/environments.md:3` | A dated config-repo read for the target. **NOT VERIFIED** |
| **Data API exposed schemas** (hosted) | **Provider** (hosted project setting) | `supabase/config.toml:5-8` — local only, and it says hosted configuration "must be independently checked during coordinated activation" | A dated hosted read. **NOT VERIFIED** |
| **Migrations / grants / RLS** | **App repo** (versioned SQL) | `supabase/migrations/manifest.json:2-23`; `docs/database-migrations.md:5` | A hosted apply receipt for the target — **not performed** |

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
| **0b** | **Make the shipped `/signup` copy and `CONTEXT.md:44-46` truthful** (§7.1a). The copy **stops claiming** an invitation binding the code does not apply — this branch is not optional, because shipping the current copy would leave a false security claim live (the "record it as an open product decision" fallback may accompany it, but it may **not** keep the false claim). Copy and documentation only; **no** signup disable, **no** behavior change. **Rewrite the E2E canary that pins the copy** (`tests/e2e/book-demo.spec.ts:369-378`) in the same phase | Phase 0 may proceed in parallel — this does not depend on GYM-78/79/80 | Product owner (copy) + GYM-87 owner (CONTEXT.md) |
| **1** | Deliver GYM-78 (approval → one org + one protected Owner, zero sites) and GYM-79 (emailed credential + forced change) and GYM-80 (Owner first site) | Phase 0 decisions; GYM-73 trusted boundary | GYM-78/79/80 owners |
| **2a** | Add the application↔organization↔invitation linkage and the approved-request Owner-INSERT policy as **additive forward SQL only**. **No existing policy, grant or route is changed in this phase** — the legacy acceptance path keeps working exactly as it does today | Phase 1 complete; migration ownership claimed; isolated PostgreSQL acceptance | API + SQL owner |
| **3** | Add the **server-side provenance precondition** to the acceptance path — **conditional on the D9 option** (see the branch table below). Under D9 **B/C** an unlinked legacy invitation is refused **even while the route is still mounted**; under D9 **A/D** the legacy acceptance path is left working exactly as it is today and the precondition applies only to the new approved-request path | Phase 2a applied and verified; **D9 decided** | API owner |
| **4** | Repoint the **login-side** "Create account" link (W11) to the decided journey. The `/signup` **route is not deleted in this phase** while the invite-side link (W15) still points at it — deleting it would leave W15 dangling, and a dangling link to a removed route is forbidden (§8). Update the unit canary `apps/web/src/lib/ui/auth.test.mjs:143` | Phase 3 in place — under D9 **B/C**, a direct `POST /v1/staff-invitations/accept` on an unlinked org must already fail; **and** the decided replacement account journey exists | Web owner |
| **4b** | Repoint or remove the **invite-side** "Create account" link (W15). It is **not** removed before D9 — under D9 option A it is still the only app-mediated way for a grandfathered invitee to create the account they need in order to accept. Update the unit canary `apps/web/src/lib/ui/invite.test.mjs:74` | **D9 decided**; the chosen option's account journey identified (GYM-79 credential or an invitation-scoped creation flow); GYM-73 D6 decided | Web owner, with the product owner |
| **4c** | **Now** delete the `/signup` route and form (`apps/web/src/app/signup/page.tsx`, `apps/web/src/app/signup/signup-form.tsx`), the client module `apps/web/src/lib/auth/signup-submit.ts` **and its test** `apps/web/src/lib/auth/signup-submit.test.mjs` (the test imports the module, so it must go with it); remove `"/signup"` from `PUBLIC_AUTH_ROUTES` (`apps/web/src/lib/auth/proxy-routing.ts:39`), from `PROXY_MATCHER` (`:52`) and from the literal copy in `apps/web/src/proxy.ts:84`; update the three `/signup` pins in `apps/web/src/lib/auth/proxy-routing.test.mjs:35`, `:41`, `:48` and the href whitelist in `apps/web/src/lib/ui/staff-shell.test.mjs:176`; rewrite the E2E canary `tests/e2e/book-demo.spec.ts:369-378` | **No remaining link points at `/signup`** — W11 (Phase 4) and W15 (Phase 4b) are both repointed. The route is never deleted while a live link targets it | Web owner |
| **5** | Retire or constrain the legacy issuance route (A2) and the Admin site-creation bypass (A11) under the chosen D9 option | Phase 2a linkage live; D9 decided | API + SQL owner |
| **6** | Apply the **provider-side** signup setting, if the policy requires it, through the environment owner | Explicit environment-owner authorization and a dated read | Environment owner |
| **7** | **Close the legacy acceptance path in the database, not only in the API — under D9 option B/C, or under D once the TTL has drained** (see the branch table below). In **one** new forward migration: drop `invitation_recipient_owner_insert` (`supabase/migrations/20261002182000_accept_owner_invitation.sql:43-61`), `invitation_recipient_consume_update` (`:65-89`) and the three invitation read policies (`:5-11`, `:17-24`, `:29-38` of the same file), and revoke `GRANT INSERT (organization_id, auth_user_id, role)` on `app.staff_memberships` (`:93`); add the approved-request Owner-INSERT policy in the same migration. **Then** retire the routes A4/A5 and the web `/invite` receiver. **Under D9 option A this phase does not run** — the legacy policies stay and the routes stay mounted | Phases 3 and 5 verified; **D9 decided** and the chosen legacy handling live; migration ownership claimed; isolated PostgreSQL acceptance. Under D the additional condition is: the TTL has drained and no pending legacy row remains | API + SQL owner |
| **8** | Cleanup: remove the unused `SIGNUP_PATH` constant (`apps/web/src/lib/auth/auth-flow.ts:25`) and any remaining retired copy | Phase 4c complete and stable | Web owner |

**The D9 branch — Phase 3, Phase 5 and Phase 7 are conditional on the chosen
option.** The phase table is not one script; three of its phases behave
The table is retained as the analysis of the **rejected** alternatives. The
selected option is **A, Grandfather (2026-10-22)**, so only its column applies;
a worker must not apply a B/C/D variant. The residual exposure under A is
recorded as an accepted risk, not an open decision.

| D9 option | Phase 3 — provenance precondition | Phase 5 — A2 issuance / A11 site bypass | Phase 7 — database closure | A4/A5 routes | Residual |
|---|---|---|---|---|---|
| **A. Grandfather — SELECTED** | The legacy acceptance path keeps working; the precondition applies only to the new approved-request path | A2 is narrowed to linked, approved applications; **A11 must be closed** — a grandfathered tenant can otherwise reach `active` (§6.2 option A) | **Does not run.** The legacy policies and `GRANT INSERT` stay | **Stay mounted** for grandfathered rows | The direct-SQL Owner mint (§5.2 M1–M3) remains open for grandfathered rows. That is an **explicit risk acceptance** of option A and must be recorded with it (§6.2) |
| **B. Reissue through approval — rejected** | An unlinked legacy invitation is refused, even while the route is mounted | A2 is retired; A11 is closed for provenance | **Runs** — one forward migration drops the policies, revokes the `GRANT INSERT` and adds the approved-request policy | Retired in Phase 7 | None from the legacy path |
| **C. Revoke with notice — rejected** | As B — an unlinked legacy invitation is refused | As B | **Runs**, as B | Retired in Phase 7 | None from the legacy path |
| **D. Let expire — rejected** | The legacy acceptance path keeps working until the 72 h TTL drains; the precondition applies only to the new approved-request path | A2 is retired; A11 is closed for provenance | **Does not run** while any legacy row can still be accepted; it runs **after** the TTL has drained and no pending legacy row remains | Stay mounted until the TTL drains | The direct-SQL mint remains open for the residual window. Option D is a **deferred** closure, not a permanent one |

**Two orderings that must not be broken.**

- **Phase 2a and Phase 7 are not the same phase, and Phase 7 carries the
  database closure.** The Owner-INSERT policy replacement (§5.3 option (iii),
  §4.1) belongs to **Phase 7**, because it is the step that removes the legacy
  acceptance path. Applying it earlier would strand every outstanding legacy
  invitation before D9 is decided, without notice and without a reissue.
  **When Phase 7 runs, it must do the whole closure**: drop the invitation
  policies and revoke the `GRANT INSERT` in the same forward migration that
  adds the approved-request policy — otherwise closing the route while the
  policy stays leaves the direct-SQL Owner mint live (§4.2). **When it runs
  is a D9 decision, not a fixed step**: under B/C it runs as part of the
  cutover; under D it runs once the TTL has drained and no pending legacy
  row remains; under A it does **not** run, and the residual direct-SQL
  exposure is an explicit risk acceptance of that option (§6.2 option A,
  §10 branch table).
- **Phase 4, 4b and 4c are one sequence, and no link may dangle.** The
  `/signup` **route** is deleted only in **Phase 4c**, and only once neither
  W11 (Phase 4) nor W15 (Phase 4b) still points at it. A link to a removed
  route is a dangling link, which §8 forbids. The invite-side link is **not
  removed** before D9 — under D9 option A it is still the only app-mediated
  way for a grandfathered invitee to create the account they need in order to
  accept.

**Two cutover inputs that need their own row.**

| Input | Required behavior | Where it is handled |
|---|---|---|
| **A retained old link re-opened after retirement** — an invitee re-opens `/invite#token=…` after the receiver or the acceptance route is retired | The link must produce the deliberate terminal verdict of §7.8, never a false success and never a silent loop; the fragment must still be stripped before any request | §7.8; **§12.2 R18** (its own regression row) |
| **A retry after a refusal** — the invitee retries acceptance after the API refused it (e.g. the account was not yet confirmed — a **non-terminal** refusal) | The token is preserved for a non-terminal outcome and cleared only for a terminal one (`apps/web/src/lib/invitations/outcome.ts:28-47`); a retry must never re-enter an invitation loop | §7.8; §12.2 R11 |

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
- **Account recovery is not delivered by this cutover and must not be
  implied.** There is **no** password-reset or recovery route in
  `apps/web/src/app` at the reviewed SHA — the route directories are `admin`,
  `auth`, `book-demo`, `dashboard`, `invite`, `login`, `logout`, `no-access`,
  `no-sites`, `select-organization`, `signup`, `start`. The `password`
  references in the web app are
  the two credential fields
  (`apps/web/src/lib/ui/auth.ts:49-54`, the `autoComplete` union at `:28-29`,
  the signup field at `:72-81`), the shared field component's type union
  (`apps/web/src/components/text-field.tsx:20`), the two form payloads and
  the `signInWithPassword` call
  (`apps/web/src/app/login/login-form.tsx:38-40`;
  `apps/web/src/app/signup/signup-form.tsx:45`, `:66`;
  `apps/web/src/lib/auth/signup-submit.ts:26`, `:45`, `:54`, `:65`), three
  copy strings
  (`apps/web/src/lib/ui/auth.ts:93`, `:116`;
  `apps/web/src/app/admin/admin-forms.tsx:606`), one module comment about
  password managers (`apps/web/src/lib/ui/auth.ts:8`) and one unrelated
  URL-parse guard on a credential-bearing origin
  (`apps/web/src/lib/api/admin-invitation-link.ts:74`). The invite screen
  says so itself: "No resend endpoint exists, so the honest actions are:
  re-check once the visitor says they have confirmed, or go sign in"
  (`apps/web/src/lib/ui/invite.ts:159-160`). "Preserving login" therefore
  does **not** mean "delivering recovery" — GYM-73 D3 (resend/reissue) and D4
  (lost-password recovery before the first change) own it. A user who
  created an account and then lost the credential has **no** inventoried
  path, and the forward-fix list above does not cover it. The honest-copy
  answer for that state is part of decision item 11 (§14).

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
| 7b | Account recovery (GYM-73 D3/D4) for a user who holds no usable credential | Product owner + security | Product/security signoff | The GYM-73 recovery decision and its evidence |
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
| `apps/web/src/lib/auth/proxy-routing.test.mjs` | The exact `PROTECTED_PREFIXES` and `PUBLIC_AUTH_ROUTES` lists; the matcher entries; the `apps/web/src/proxy.ts` drift guard; cookie-preserving redirects; query/hash dropped; session headers carried | Two distinct things: (a) **one-sided matcher drift** between `apps/web/src/lib/auth/proxy-routing.ts` and `apps/web/src/proxy.ts` (`:57-68`); (b) **the exact list contents** — `/signup` is pinned at `:35` (`isProtectedPath("/signup") === false`), `:41` (the `PUBLIC_AUTH_ROUTES` deep-equality) and `:48` (`PROXY_MATCHER.includes("/signup")`), so removing `/signup` from **both** matcher copies still fails this file until those three pins are updated | Source-read only |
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
| `apps/api/test/staff-deactivation.integration.test.ts` | The API **refuses** to deactivate the protected Owner (`:271-273`) and deactivates a Manager (`:230`) | A change to the deactivation policy or grant during the cutover silently opening Owner revocation — the invariant §7.6 relies on | **PLANNED ONLY** — real PostgreSQL |
| `apps/api/test/staff-deactivation-upgrade.integration.test.ts` | Applies `supabase/migrations/20261018085222_owner_staff_deactivation.sql` to an existing database | A forward migration that changes the deactivation grant or policy must not break the upgrade path | **PLANNED ONLY** — real PostgreSQL |
| `apps/api/test/rbac-canary.integration.test.ts` | The canonical action binding applies to Owner, Manager and **custom** alike (`:343`); a custom-role context is surfaced additively without pretending to be manager (`:399`) | The **custom-role staff** actor class in R13 — the web routing projection (`{status, platformAdmin, organizationCount}`) cannot distinguish roles, so custom-role coverage lives here | **PLANNED ONLY** — real PostgreSQL with an activated rollout |
| `apps/api/src/me/me.service.spec.ts` | The context projection: live membership resolution, the fail-closed role handling, the provisioning-Owner zero-site representation | The `/v1/me/context` shape that A21 depends on, including the `user` key | Source-read only |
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
| R2 | Direct `POST /v1/staff-invitations/accept` with a valid outstanding legacy token on an **unlinked** org — refused | API + DB | **No existing anchor** — the closest cases are the revoked/expired refusals at `apps/api/test/database-security.integration.test.ts:679-697`, which do not test an *unlinked* organization. **Future case** |
| R3 | Direct `POST /v1/staff-invitations/accept` with a valid token on a **linked and approved** org — accepted, one Owner | API + DB | `apps/api/test/owner-invitation-acceptance.e2e-spec.ts` (transport contract only; the provenance half is new) |
| R4 | Two concurrent acceptances for the same org — exactly one Owner, no duplicate audit | API + DB | `apps/api/test/database-security.integration.test.ts:629-657` |
| R5 | Accept concurrent with the GYM-78 approval provisioning, and accept concurrent with `issueOrReplace` — no second Owner, no duplicate org | API + DB | **No existing anchor** — `:510-516` is *issue vs issue*, not accept vs issue. The nearest real evidence is the org-mutex serialization at `apps/api/test/database-security.integration.test.ts:629-657` and the index backstop at `supabase/migrations/20260930120000_auth_access_foundation.sql:99-100`. **Future case** |
| R6 | Expired / revoked / consumed legacy token — refused, and the invitation is not silently deleted | API + DB | `apps/api/test/database-security.integration.test.ts:649-650`, `:679-697` |
| R7 | A direct runtime INSERT of a second pending owner invitation is rejected by `staff_invitations_one_unconsumed_owner_per_org_uidx` **even when the existing row is expired** (the index predicate is expiry-agnostic) — and, through the API, an expired legacy row does not block issuance because `issueOrReplace` revokes it first | DB | `supabase/migrations/20261002181000_owner_invitation_runtime_access.sql:58-60`; `apps/api/src/owner-invitations/owner-invitations.service.ts:157-168` |
| R8 | Cross-org / cross-email / forged token — refused with no partial write | API + DB | `apps/api/test/database-security.integration.test.ts:603-613`, `:615-622` |
| R9 | A direct-SQL runtime client that sets the GUCs — the **provisioning-organization trigger** refuses the Owner INSERT (this proves the trigger, not the policy) | DB | `apps/api/test/database-security.integration.test.ts:699-744` |
| R10 | Old web bundle → new API and new web bundle → old API — a deliberate terminal status, never a false success | Web + API | `apps/web/src/lib/invitations/contract.ts:178-199` |
| R11 | A stale `localStorage` pending token after a D9 revocation — the terminal "no longer valid" state, token cleared, no invitation loop. **A retry after a non-terminal refusal (e.g. not yet confirmed) preserves the token and must not re-enter the loop** | Web | `apps/web/src/lib/invitations/outcome.test.mjs:41-46`; `apps/web/src/lib/invitations/outcome.ts:28-47` |
| R12 | `/start` with a pending invitation **and** an active credential gate — the gate wins; the invitation does not loop | Web | `apps/web/src/lib/auth/start-routing.test.mjs:12-29` (extend) |
| R13a | Existing Owner, Manager, Platform Admin, dual-access and no-access actors keep their destinations | Web | `apps/web/src/lib/auth/start-routing.test.mjs:31-123` |
| R13b | **Custom-role staff** keeps its context and its access during the cutover — the web routing projection (`{status, platformAdmin, organizationCount}`, `apps/web/src/lib/auth/start-routing.ts:29-33`) **cannot** distinguish roles, so this is anchored on the API side | API + DB | `apps/api/test/rbac-canary.integration.test.ts:343`, `:399`; `apps/api/src/me/me.service.spec.ts` |
| R14 | Login, logout, callback, cookie refresh and the proxy redirect for every actor class | Web + browser | `apps/web/src/lib/auth/callback-flow.test.mjs`; `apps/web/src/lib/auth/logout-flow.test.mjs`; `tests/e2e/existing-accounts.spec.ts` |
| R15 | A service outage during the cutover — unavailable, never "no access" and never "invalid invitation" | Web | `apps/web/src/lib/auth/start-routing.test.mjs:56-69` |
| R16 | The Admin site-creation path is **denied for a new-flow (provenance) organization** | API + DB | **No existing anchor for the provenance half** — `apps/api/test/admin-provisioning.e2e-spec.ts:68-100` proves only that the route is Platform-Admin-only (401/403), not that a provenance organization is refused. **Future case** |
| R17 | A provider-level `signUp` from a non-app client — the identity exists but confers no tenant; `/v1/me/context` returns an empty `organizations` list | API | `apps/api/test/database-security.integration.test.ts:899-900` (asserts the empty list for a **revoked** membership and for an unknown id; the `platformAdmin: false` half is the controller comment, `apps/api/src/me/me.controller.ts:16-18`) |
| R18 | A **retained old link** — an invitee re-opens `/invite#token=…` after the receiver or the acceptance route is retired — gets the deliberate terminal verdict, not a false success and not an invitation loop, and the fragment is still stripped before any request | Web + API | `apps/web/src/lib/invitations/fragment.test.mjs:105-122`; `apps/web/src/lib/invitations/outcome.test.mjs:41-46`; `apps/web/src/lib/invitations/contract.ts:182-197` |

### 12.3 Evidence labelling

| Label | Meaning | In this phase |
|---|---|---|
| **Source-only proof** | Read from the source at `e5489f9`; no execution | Every claim in §2–§9 |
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
| P11 | GYM-73 D3 (resend/reissue) and D4 (lost-password recovery before the first change) decided, plus the honest copy for a user with no usable credential | §7.1a, §11.1, Phase 4/4b, W11, W15 | **OPEN** — product owner + security. No recovery route exists in the app today (§11.1) |
| P12 | The shipped `/signup` copy (`apps/web/src/lib/ui/auth.ts:100`) and `CONTEXT.md:44-46` reconciled with the code | Phase 0b, Phase 4/4c | **OPEN** — product owner (copy) + GYM-87 owner (CONTEXT.md) |
| P13 | **Only under the rejected option D** would a named owner need to own a deferred database closure — Phase 7 runs only after the 72 h TTL has drained and no pending legacy row remains, and the direct-SQL Owner mint stays open until then (§6.2 option D, §10 branch table) | Phase 7 under D9 D; the residual-mint exposure window | **OPEN** — product owner + security must name the owner of the trigger and the monitoring that detects the drain |

---

## 14. Exact decisions required before implementation

These are the decisions this plan cannot make on the product's behalf. Each
names the question, the owner, and what it unblocks.

1. **D9 — outstanding legacy invitations.** Which of A (grandfather), B
   (reissue through approval), C (revoke with notice) or D (let expire)?
   *Owner:* product owner + security/environment reviewers
   (`docs/architecture/sprint2-organization-onboarding-lifecycle.md:416`).
   *Unblocks:* A2, A4, A5, A11, W15, W19, W32, and the §7.2 expiry-index trap.
   **If option D is chosen**, the decision must also **name the owner of the
   deferred database closure** and the monitoring that detects the 72 h TTL
   drain (§13 P13) — without it, option D's "deferred, not permanent" premise
   (§6.2 option D) silently becomes a permanent open mint.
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
9. **The bulk-revocation actor and audit shape** — only relevant to the rejected option C; not part of the selected cutover.
   *Owner:* product owner + security. *Unblocks:* the operational execution of
   option C.
10. **Whether the DB should bind the accepted `auth_user_id` to the
    invitation's email** (§5.3 options (i)–(iii)). *Owner:* security
    reviewer. *Unblocks:* the M2/M3 hardening. Note that the *identity
    existence* binding already exists (the FK
    `staff_memberships_auth_user_id_fkey`); the open question is the
    *email* binding and whether a column-scoped `SELECT` is safe at all
    given the digest lookup.
11. **Account recovery for a user who holds no usable credential** — after a
    signup retirement, an invitee who created an account and then lost the
    credential has **no** inventoried path: there is no password-reset or
    recovery route in `apps/web/src/app` at this SHA (§11.1). Is the answer a
    provider-native reset, a GYM-73 D4 reissue, or an honest "ask an
    administrator" message? *Owner:* product owner + security; depends on
    GYM-73 D3/D4. *Unblocks:* the honest copy for that state, and the
    recovery path the cutover must not break.
12. **Which copy is true** — the shipped `/signup` copy and `CONTEXT.md:44-46`
    assert an invitation-bound account creation the code does not enforce
    (§7.1a). Does the copy stop claiming it, or does an invitation-scoped
    account-creation operation get built (an API change, out of scope for
    GYM-87's preparation)? *Owner:* product owner (copy) + GYM-87 owner
    (CONTEXT.md). *Unblocks:* Phase 0b and Phase 4c.

---

## 15. Evidence limits of this document

- **No application, migration, provider, database or deployment change was
  made.** The branch adds and edits exactly one file,
  `docs/implementation/gym-87-signup_invitation_cutover_plan.md`.
- **No test was executed.** Every "asserts" statement is read from test
  source. No PASS/FAIL is claimed anywhere in this document.
- **No database was contacted.** Every SQL statement is read from the
  migration files at `e5489f9` and was not executed.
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
- **Two independent reviews were run against the first committed SHA**
  (`a86aa5dccfe6989086c90861d4d4ded2b4a0269e`): one on security/bypass
  analysis, legacy compatibility and cutover ordering, one on source
  accuracy, acceptance-criteria/DoD coverage and regression-plan quality.
  Both returned "approved with required fixes". The material corrections
  folded in from that round were: the expired-invitation "blocks issuance"
  claim (false at the cited source), the live deactivation policy (the cited
  one had been `DROP`ped), the Owner-INSERT policy file reference in §4.1,
  the A20/A15 disposition double-count, the Phase 2a / Phase 4 ordering
  gates, the "a grandfathered tenant cannot be activated" invariant, the
  `/v1/me/context` body shape, the `auth.users` FK that M2/M3 must
  acknowledge, the column-grant constraint on option (i), the scope of the
  route map, and the account-recovery gap.
- **Both reviewers then re-reviewed the amended plan and found further
  defects.** The second round's corrections, all in this revision: the
  database closure was not actually scheduled in any phase (Phase 7 now
  names the policy drops and the `GRANT INSERT` revocation explicitly),
  Phase 4 deleted `/signup` while the invite-side link still pointed at it
  (the route deletion is now Phase 4c, after both links are repointed), §5.3
  option (i)'s "safe form" still did not work (it is now recorded as
  considered and set aside), the web side of the route map had no scope
  note, the out-of-scope route counts were wrong, the §7.1a copy finding
  pointed at the wrong decision item, the "green in CI" claim was not true
  of the Playwright suite, and the "only password references" claim was
  incomplete.
- **A third round found the remaining prose defects**, also corrected here:
  the §2.1 scope note described the public marketing pages as authenticated
  business surfaces (they do not read `getMeContext()` — they are the
  public acquisition surface), the link/control counts in §2 were off by
  one, the dashboard breakdown summed to the wrong total, the E2E canary
  was said to pin the invitation-binding clause when it pins only the
  "public gym signup is closed" sentence, the `password` enumeration still
  missed `apps/web/src/components/text-field.tsx:20`, and §4.1 did not name
  the two copy canaries.
- **A fourth round found the phase table did not honour the D9 branch** —
  Phases 3, 5 and 7 behaved as if only D9 B/C were possible — plus the
  remaining minor defects. All are corrected here: §10 now carries an
  explicit branch table for options A/B/C/D, §3.2 and §6.2 state the same
  branch and the residual direct-SQL exposure that option A leaves open,
  Phase 4c names the deleted module's own test, and the remaining citation
  and wording corrections were made.
- **A fifth and a sixth round found the branch was stated inconsistently
  between sections** — §3.2 and §5.3 said the closure runs "only under B/C"
  while §10, §4.2, §6.2 and P13 admitted the deferred D run, and §6.2 still
  described options A and D as costing no API and no SQL. All are corrected
  here: the closure is stated as running under B/C **or** under D once the
  TTL has drained and never under A, in every section that mentions it; and
  each option now states its actual seams, so the product owner is told what
  it costs.
- **What the reviews do not establish.** A review is a read of the source by
  another agent; it is **not** proof that the plan is correct, not proof of
  SQL safety, and not evidence of delivery. The reviewer verdict and the
  exact final SHA are recorded in the handoff, not here.

---

## 16. Related documents

- [Root engineering guidance](../../AGENTS.md) — boundaries, branch conventions, commands
- [Product and domain context](../../CONTEXT.md) — "Supabase Auth user", "Organization", "Member", "Staff membership"; the Book a Demo scope (`CONTEXT.md:42-44`) and the legacy `/signup` scope statement (`CONTEXT.md:44-46`) that §7.1a finds unfaithful to the code
- [Sprint 2 organization onboarding lifecycle](../architecture/sprint2-organization-onboarding-lifecycle.md) — the D1–D11 decision register and the transition model GYM-87 implements
- [GYM-73 temporary-password onboarding contract](../security/gym-73-temporary-password-onboarding.md) — the D1–D14 decision register (with the mail decision split into D5a/D5b) and the trusted Auth boundary
- [Database and authorization boundary](../agents/database-security.md) — the GUC trust root
- [SQL migration workflow](../database-migrations.md) — forward-only migrations, ownership, apply receipts
- [GYM-78 approval provisioning decision packet](gym-78-approval-provisioning-plan.md) — the merged upstream planning reference for the approval → exactly-one-organization/protected-Owner flow that replaces `/signup` as the acquisition path. Its B1–B8 decisions are **OPEN**; it is a plan, not an approved contract
- [Demo requests](../demo-requests.md) — the anonymous acquisition path

---

## 17. Refresh record (2026-10-21)

The preparation revision was written against `5904c7cb198754cda93fd2efbc9ef7f4a217e524`. Since
then GYM-92 (membership permissions), GYM-82 (staff role management), GYM-93 (financial
permissions) and the GYM-78 preparation document merged, so the inventory and the counts
were re-verified against `e5489f9094ee2ec31407489c7e10398db97ea1ef` and corrected where
the app changed. **No disposition changed and no decision was taken.**

### 17.1 What moved, and what was corrected

| Round-6 statement | At the refreshed baseline | Correction in this revision |
|---|---|---|
| "The app has **35 web routes** (30 pages + 5 route handlers)" | **38 routes (33 pages + 5 handlers)**. GYM-82 added `dashboard/roles/page.tsx`, `dashboard/roles/new/page.tsx`, `dashboard/roles/[roleId]/page.tsx`. Recount: `git ls-tree -r --name-only HEAD -- apps/web/src/app \| grep -E '(page\.tsx\|route\.ts)$'` | §2 preamble, §2.1 scope note |
| "the **17 web routes** not listed … 2 + 1 + 14 = 17" | **20 not listed** — 2 marketing + 1 Admin directory + 17 business (`members` 4, `memberships` 4, `plans` 4, `staff` 2, `roles` 3) | §2.1 scope note; the three new pages are named as GYM-82 role administration, `getMeContext()`-guarded, no acquisition entitlement |
| "**44 API route handlers** … 27 mapped + 17 out of scope" | **48 handlers; 27 mapped + 1 confirmed-absent + 21 out of scope**. GYM-82 added `GET /staff-roles`, `GET /staff-roles/permissions`, `GET /staff-roles/:roleId`, `POST /staff-roles` (`apps/api/src/staff-roles/staff-roles.controller.ts:44,58,67,78`). Recount: decorator grep over `apps/api/src/**/*.controller.ts` | §2 preamble, §2.2 scope note |
| "`members` ×4, `memberships` ×4, `membership-plans` ×4, `membership-periods` ×3, `payments` ×2" exhausts the customer-domain routes | plus **`staff-roles` ×4**, `@CustomerDomainHttp()` tenant routes like the rest, so they inherit the same live-membership scope and confer no acquisition entitlement | §2.2 scope note |
| `supabase/migrations/manifest.json:2-20`; `docs/database-migrations.md:1-3` | the manifest now has three further entries (through `20261019220000` on line 23), so the range is `:2-23`; the schema-history statement moved to `docs/database-migrations.md:5` | §9 provider/settings table |
| `docs/database-migrations.md:12` (redirect allow-list step) | moved to `:14` (the runbook gained an introduction) | §9 |
| "SQL read from the migration files at `5904c7c`", "read from the source at `5904c7c`" | read at `e5489f9` | §12.3, §15 |

Citations in web/Admin, invitation, Auth and recovery sources were **not** touched by
those merges, so their `path:line` references resolve exactly as written; the changed-file
set was bounded first with `git diff --name-only 5904c7c..e5489f9` and only intersections
were re-read.

### 17.2 What was re-verified after GYM-93, and what did not change

GYM-93 restates five financial policies and one settlement INSERT policy on
`app.membership_periods`, `app.payments`, `app.period_settlements` and
`app.payment_reversals`. This document's claims about those tables are inventory rows
(`membership-periods` ×3 and `payments` ×2 handlers, unchanged) and the bypass analysis in
§5.2:

- **`invitation_recipient_owner_insert` is still the only INSERT policy on
  `app.staff_memberships`** (re-checked across `supabase/migrations/*.sql`), and
  `GRANT INSERT (organization_id, auth_user_id, role)`
  (`20261002182000_accept_owner_invitation.sql:93`) is still the only such grant. GYM-82
  and GYM-93 add nothing to that table.
- **M7** (`require_provisioning_owner_organization()` is `BEFORE INSERT` only) still holds;
  `owner_staff_deactivate_update` is still the only UPDATE path and GYM-85's NULL-safe
  predicate left the protected-Owner guard intact.
- The legacy acceptance path, the `/invite` fragment handling, the callback and the
  `/start` routing are untouched by those merges.

### 17.3 Checks performed on the refreshed revision

| Check | Method | Result |
|---|---|---|
| Counts | the `ls-tree`/decorator recount above, run at the refreshed baseline | 38 web routes (33 + 5), 48 API handlers, 27 mapped + 21 out of scope |
| Citation re-verification | bounded with `git diff --name-only 5904c7c..e5489f9`, then re-read at `e5489f9` | corrections listed in §17.1; no cited *content* claim in the inventory, the disposition matrix, the failure analysis or the regression matrix was falsified |
| Keep-apart invariants | re-read the three creation paths (§1) and the D9 packet (§6) at the refreshed baseline | unchanged |
| Relative links | local resolver over markdown links, excluding inline code | 8 relative links, all resolve |
| **Not run, by design** | `pnpm install`, any build, lint or test, `pnpm test:database`, any database, provider or hosted call | documentation-only change; `docs/agents/task-workflow.md:38` applies. **No test, build, database, provider or deployment result is claimed** |

### 17.4 What the refresh deliberately did not do

- **D9 (legacy outstanding-invitation policy) remains OPEN**, as do the upstream
  identity/credential choices in GYM-73 and the coordination rows in GYM-72. No deferred
  closure gained an owner here.
- **The application linkage, the email-collision/shared-identity question, the replacement
  invitee account journey, the provider signup decision and the GYM-78/79/80 delivery
  dependencies all remain unresolved.** They are prerequisites, not omissions of this
  refresh.
- `/signup` was **not** disabled, no provider setting was changed, no invitation was
  revoked or invalidated, no replacement onboarding was implemented, and no SQL or
  migration was authored.
- A merged plan does not mean the cutover shipped. GYM-87 stays open.

### 17.5 Repair record (2026-10-22)

The provider-settings inventory was repaired against `develop` `ce02a0f`, following the
GYM-73 register's split of the mail decision:

- The single "mail provider / SMTP / sender / templates" row became two rows: the **Auth
  mailer** (GYM-73 **D5a**, the project's SMTP for Supabase Auth's own messages, never able
  to carry a password) and the **application sender** (GYM-73 **D5b**, the only channel that
  can deliver a temporary password, and the one that needs its own server-only credential).
- The `/signup` retirement gate now names **D5b**, because the replacement account journey
  depends on the credential message, not on the Auth mailer.

Neither row became verified, no provider was contacted, no setting changed, and D5a/D5b
remain OPEN.

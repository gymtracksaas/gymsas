# Gymtrack product and domain context

Gymtrack helps Moroccan gym operators manage organizations, sites and gym members. Membership calendar periods, captured agreement terms and financial read APIs are implemented. Owners can record full cash payments and reasoned corrections with a personal cash code, and renew from the deadlines list. See [payment-period scope](docs/api-notes.md) for the implemented slice and remaining decisions; source implementation is not hosted acceptance. The [root engineering guidance](AGENTS.md) covers how to build; this file owns business vocabulary and access intent. Setup belongs in [README](README.md), defect review in [REVIEW](REVIEW.md), and delivery coordination in the [agent delivery runbook](docs/delivery.md).

## People and scopes

- **Supabase Auth user:** an authenticated identity, not automatically a customer or staff member.
- **Platform administrator:** separate platform capability for narrowly defined provisioning and audit operations; no implicit customer-business access.
- **Organization:** tenant boundary; a site belongs to exactly one organization.
- **Site:** an Owner can consult and edit sites in their own organization and create sites until the organization has two, including the first site added during onboarding. A Platform Admin can add more through the provisioning workspace. See [Owner site management](docs/api-notes.md#owner-site-management).
- **Demo request:** a public, unauthenticated application for review submitted through "Demander une démo". It is a private pending record, not an Auth user, organization, staff membership, role grant or scheduled appointment. A Platform Admin reviews, rejects or approves it; approval leads to provisioning.
- **Owner / manager:** organization staff roles conveyed by a live staff membership. A manager's site assignments can be revoked. Revoked staff have no business access.
- **Custom staff role:** an organization-defined role that stores explicit catalogue permission keys. Exactly one role governs a staff membership and site assignments stay separate; `owner` and `platform_admin` are not selectable roles and staff/role administration is never grantable. An Owner can create, list and inspect role definitions, and preview/confirm edits to an assigned role and reassign staff: these are implemented operations that change stored definitions and memberships only. Enforcement is deny-by-default and **disabled until an environment explicitly activates the exact actions through `RBAC_CUSTOM_ROLE_ACTIONS`**, so custom staff have no business access in a deployment that has not done so. Once any action is activated, every active custom role also reads the announcements for the whole team, its assigned sites, that role or the person without a stored grant; publishing, withdrawing and announcement history stay Owner-only. A stored grant, a role assignment or a route binding in `apps/api/src/authorization/implemented-actions.ts` never activates rollout; that file lists the actions implemented routes bind today (Member, Membership, Plan-read and financial bindings).
- **Member:** product term for a gym customer; current SQL names the record `app.customers`. A customer need not have a Supabase Auth identity.
- **Staff membership:** access relationship between an Auth user and an organization. **Customer membership:** commercial relationship between a customer and a plan. These are different concepts.
- **Profile photo:** A private image for a customer or an Auth account. Customer photos belong to an organization and follow Member read/update site permissions. An Auth account owns its photo across organizations; an Owner can view it from that account's staff membership, but cannot edit it there.
- **Membership plan:** organization-scoped offer. Customers and customer memberships have site scope; a customer membership references a customer at that site and a plan in the same organization.
- **Membership deadlines:** the Owner can review and export agreements ending today or over the next seven days and overdue payment periods (and authorized staff can read deadlines/renewals). Both use the site date. See [membership deadlines and renewal](docs/api-notes.md#membership-deadlines-and-renewal).

The current customer, plan and membership constraints and policies are in [versioned SQL](supabase/migrations/). Do not copy schema details here as a parallel source of truth.

For local development, web and API use shared Supabase DEV Auth/database; PostgreSQL/Docker are optional for disposable automated acceptance only. See [local setup and migration workflow](docs/database-migrations.md#local-application-development).

Three verification surfaces stay distinct. Disposable automated acceptance uses isolated PostgreSQL and the bounded browser journey without hosted data. Shared DEV is the local web/API with restricted `gymtrack_runtime` and owned synthetic fixtures. Owner-hosted verification covers provider deployment identity, environment values and hosted smoke. Local or CI results establish none of the hosted claims. The canonical merge gate is [Git/CI shipping](docs/ci-cd.md) with independent exact-SHA review under [REVIEW](REVIEW.md); nothing here authorizes a merge or release.

## French words on gym screens

The Owner approved the first nine words on 2026-12-24 (#647). The others are already used on the French screens or follow from them. Use one word for one thing in the menu, titles, buttons and messages, and address the reader with "vous".

| Term in code and API | Word on the screen |
|---|---|
| Dashboard | Tableau de bord |
| Member | Membre |
| Customer membership | Abonnement |
| Plan | Formule |
| Staff | Équipe; one person is "une personne de l’équipe" |
| Role | Rôle |
| Owner | Propriétaire |
| Set my cash code | Mon code de caisse |
| Register and collect | Nouveau membre et encaissement |
| Gym, organization | Salle; Organisation only for the setting or the choice between several |
| Site, Manager | Site, Manager |
| Deadlines, cash ledger, announcements | Échéances, Caisse, Annonces |
| Collection, receipt, collector | Encaissement, Reçu, Encaisseur |
| Active, inactive, suspended | Actif, Inactif, Suspendu (agree with the noun) |
| Overdue, due, expired | En retard, À payer, Expiré |
| Clear filters | Réinitialiser |
| Permission | Autorisation |
| Billing period | Période de règlement |
| Sign in, log out | Se connecter, Se déconnecter |
| Temporary password | Mot de passe temporaire |
| Save, cancel, close, retry | Enregistrer, Annuler, Fermer, Réessayer |

Never translate what a gym typed, such as a role, plan or site name. Addresses, API fields, error codes and stored values stay in English.

## Initial customer-business access contract

| Actor or state | Customers and customer memberships | Plans |
|---|---|---|
| Active owner | Read/create/update in own organization | Read/create/update in own organization |
| Active manager | Read/create/update at unrevoked assigned sites | Read in own organization; no writes |
| Custom-role staff | Denied unless the action is activated through `RBAC_CUSTOM_ROLE_ACTIONS`; then the role's granted catalogue keys apply at assigned sites | Read only when `plans.read` is granted and activated; plan writes stay Owner-only and are never grantable |
| Revoked staff or missing identity | No business access | No business access |
| Unrelated tenant | No business access | No business access |
| Platform admin without staff membership | No implicit customer-business access | No implicit customer-business access |
| Suspended organization | Reads under applicable staff/site rules; writes denied | Reads retained; writes denied |

No physical deletion grant is implied. This table describes customer-business policies; it does not grant platform provisioning, invitation acceptance or context site enumeration. API operations must resolve live relationships, and RLS/constraints defend row access and integrity. A client selection is a requested target, never evidence of entitlement.

`GET /v1/me/context` is the current API route. An authenticated person without staff access can receive an empty organization list; missing/invalid identity gets `401`. An organization whose membership is governed by a custom role is reported additively as `role: "custom"` with a `customRole` block (id, name, granted keys) — never coerced to `manager` — and is only surfaced while custom-role enforcement is activated. An active Manager without assigned operational sites can still enter the
organization workspace; site-scoped features show a genuine no-site state.
`/no-sites` is an optional validated recovery journey, not a whole-workspace
access denial. Suspended Managers can receive an empty operational site list
while still being eligible for historical reads determined by customer APIs.
Context results are rendering hints and must be refreshed as access changes; they are not reusable authorization tokens. The Member and Membership list pages reconcile the empty site list with permitted historical reads by suppressing the site filter when the context exposes no site choices; the domain APIs still determine which records are readable and still deny writes and out-of-scope sites. Hiding a filter never widens authorization. The intended convention for **new application** API routes is unversioned; migration of existing `/v1` consumers needs coordinated code and tests. Supabase `/auth/v1` is a provider path and remains separate.

The dashboard fetches the **Dashboard Overview** for the selected organization.
Its deadline and cash sections use their existing live permissions. The context
and overview each check the live credential gate and run their allowed reads
in one read-only identity transaction. A **login entry** overview has no
selection: the API opens the only ordinary workspace or answers with an
allowlisted route (start, admin, chooser or no access) and no widget work.
An **access check** (`GET /access-check`) returns the selected organization's
access fingerprint, a continuity hint for a kept view; it never authorizes an
operation.

Public gym acquisition is the Book a Demo request flow (`POST /demo-requests`,
unversioned and anonymous): it stores one pending request and creates no Auth
user, organization or staff membership. A Platform Admin can provision the
first Owner by approving a demo request or from the workspace of an existing
organization in setup with no active Owner. Both paths use temporary credential
delivery, mandatory password change and Owner first-site setup. See
[first Owner provisioning](docs/api-notes.md#first-owner-provisioning).
`/signup` redirects to `/invite/account`, which requires a pending legacy token
and server verification of that token with the submitted recipient email before
calling publishable-key Auth signup. This creates identity only; confirmed-account
invitation acceptance separately grants Owner access. New legacy invitation
issuance is retired in the API and runtime database. Existing invitations retain
their existing expiry, acceptance, replay protection and Admin revocation.
Provider signup settings remain an environment-owner action; direct provider
identity creation does not grant organization entitlement.
Owners, staff and Platform Admins with an active account can reset a forgotten
password by email. Recovery never replaces a pending or expired temporary
password and never restores revoked access. See
[password recovery](docs/api-notes.md#password-recovery-by-email).

## Product choices requiring decisions

Keep exact decimal values for plan prices and integer minor-unit agreement/period amounts; do not convert bigint amounts through JavaScript Number. Follow each API contract's serialization. Agreements capture their price, interval, rule and currency; period generation must not read mutable current plan terms. See [payment periods](docs/api-notes.md). Membership validity uses the current site timezone and inclusive start/end dates: recorded active memberships are upcoming before their start and expired after their end. Manual expired, suspended and cancelled states take precedence. Reads calculate validity without changing the recorded status; payment state is separate. See [membership validity](docs/api-notes.md#membership-validity). Calendar calculations and agreement snapshots already have implemented rules; do not redesign them from an old issue or generic billing example. Renewal workflows, cash recording/reversal gaps, refunds, deletion/retention and customer identity links need their own reviewed scope and remaining product decisions. Do not silently decide them in engineering guidance.

Use synthetic cross-tenant fixtures, including two organizations, owners, assigned/unassigned managers, revoked staff and suspension. Shared DEV is one environment: coordinate fixture changes and destructive acceptance checks. See [security](docs/agents/architecture.md#database-and-authorization-boundary) and [testing](docs/agents/testing.md).

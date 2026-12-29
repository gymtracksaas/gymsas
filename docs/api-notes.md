# Domain API notes

Server rules that an OpenAPI file cannot express, one page per domain. The YAML files
own request and response shapes.

| Domain | Notes | Contract |
| --- | --- | --- |
| Tokens, sessions, first password, recovery | [authentication](api/authentication.md) | [password-recovery-api.yaml](password-recovery-api.yaml) |
| Workspace, Dashboard, sites, Platform Admin | [organizations](api/organizations.md) | [admin-organizations-api.yaml](admin-organizations-api.yaml), [demo-requests-api.yaml](demo-requests-api.yaml) |
| Members, search, registration | [members](api/members.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml) |
| Plans, validity, deadlines, renewal | [memberships](api/memberships.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml), [payment-periods-api.yaml](payment-periods-api.yaml) |
| Site closures and extensions | [closures](api/closures.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml) |
| Periods, cash, receipts, Caisse | [payments](api/payments.md) | [payment-periods-api.yaml](payment-periods-api.yaml) |
| Staff, custom roles | [staff](api/staff.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml) (creation only) |
| Announcements | [announcements](api/announcements.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml) |
| Notification items | [notifications](api/notifications.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml), [admin-organizations-api.yaml](admin-organizations-api.yaml) |
| Historique | [history](api/history.md) | [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml) |
| Photos | [profile photos](api/profile-photos.md) | [profile-photos-api.yaml](profile-photos-api.yaml) |
| Member import drafts | [member imports](api/member-imports.md) | [member-imports-api.yaml](member-imports-api.yaml) |

`pnpm check:contract` validates all seven YAML files. It does not prove that the code
matches them.

## Shared rules

- Customer-domain routes require a verified Supabase bearer token and
  `X-Organization-Id`, return static error payloads and set
  `Cache-Control: private, no-store`. Exceptions are documented with their route.
- Organization selection narrows the request. Live staff scope, site assignments,
  organization status and PostgreSQL RLS establish access. Suspended organizations keep
  permitted reads; writes require an active organization.
- Token, session and gate errors are in
  [authentication](api/authentication.md#tokens-and-gate-errors).
- RLS policy shape, and the decision to keep permissive policies separate, are in the
  [database performance rule](agents/architecture.md#design-principles-yagni-kiss-dry).
- Public free trial intake and invitation account eligibility use one database slot per API
  instance, wait at most one second for it and queue at most eight callers.
- Members have a short `memberCode` per organization beside the old `GT-` `memberNumber`.
  Responses send both ([rules](api/members.md#member-code-and-member-number)).
- Member search finds a full name in both orders and usual spelling variants, exact
  matches first ([rules](api/members.md#names)).
- `GET /members?include=search` serves the header search: why each member matched, with payment
  and dates for a role that may read them ([rules](api/members.md#search-panel)).
- Both registrations can warn about possible duplicates before they create a member
  ([rules](api/members.md#possible-duplicates)).
- A member can move to another site of the gym. Received cash stays at the old site
  ([rules](api/members.md#move-to-another-site)).
- Staff can record that they sent a WhatsApp reminder. Colleagues see it for 24 hours before
  they send another ([rules](api/memberships.md#confirmed-reminders)).
- Staff can prepare several reminders one after another. Each member is read again by
  membership before the message ([rules](api/memberships.md#several-reminders)).
- Site closures give back the days members actually lose, safely repeated and undoable
  ([rules](api/closures.md)).
- The Owner can write the gym's own WhatsApp texts. Staff read them to prepare a message
  ([rules](api/memberships.md#whatsapp-message-texts)).

## Bounded reads

These reads use `boundedRead` in `apps/api/src/database/read-budget.ts`:

- `/payments`, `/payments/{id}`, `/payments/summary`, `/payments/ledger-stream` and the
  `/membership-periods` routes
- `/members`, `/members/{id}`, `/members/{id}/last-reminder`,
  `/members/register-and-collect/receipt`, `/memberships`,
  `/memberships/{id}`, `/membership-plans`, `/membership-plans/{id}`
- `/membership-deadlines`, its `/export`, `/reminder-queue`, `/{id}/reminder-state`,
  `/{id}/renewal` and `/{id}/message-check`
- `/history`, `/message-texts`, `/closures`, `/closures/preview`, `/closures/{id}`
- `/announcements/history`, `/announcements/recipients`, `/announcements/{id}/readers`
- `/sites`, `/staff`, `/staff/{id}`, the `/staff-roles` routes, `/access-check`,
  `/v1/me/context`

| Limit | Value |
| --- | --- |
| Whole request | 8 seconds, with a 1-second cleanup reserve |
| Acquire a connection | 2 seconds |
| Each statement / lock | 5 / 2 seconds, never past the reserve and never 0 |
| Deadlines export | 60 seconds for the request, 30 per statement |
| Writes | 10 seconds per statement, 3 per lock |
| Admission per API instance | Four reads, at most two of them heavy; 32 more can wait |

- The heavy lane holds the Dashboard overview, the Owner ledger, the gym history, the cash
  summary and the deadlines export. Other identity reads wait at most 5 seconds to acquire.
- The remaining time is recomputed before the business query. `SET LOCAL
  statement_timeout` is sent only when it is lower than the value in force, so a healthy
  request adds no statement. No business SQL starts once the budget is gone or the client
  has disconnected.
- SQL in flight settles before its connection is reused. An expired waiter never starts
  identity binding or application work. Read transactions disable PostgreSQL JIT.
- A failure before the gate decision stays `503 CREDENTIAL_STATUS_UNAVAILABLE`. Later
  statement, lock and connect timeouts and an exhausted budget are
  `503 SERVICE_UNAVAILABLE`, never 500.
- Web callers use a 10-second timeout, so the API budget ends first. The export download
  allows 120 seconds.

## Deprecated Admin organization list

`GET /v1/admin/organizations` is deprecated as of 2026-12-05. Its successful
response includes a `Deprecation` date and a `Link` to this migration guide.
Existing callers still receive the full organization array ordered by name.
The [legacy OpenAPI contract](admin-organizations-api.yaml) lists the fields
and access requirements.

Migrate directory reads to `GET /v1/admin/organizations/summary?page=1`.
Use each item's `organization` and request the next page while `hasMore`
is true. Summary pages hold up to 20 items, sorted by name and then ID.
Use `GET /v1/admin/organizations/{organizationId}` for a single organization.

The Web directory already uses the summary route. The legacy Web helper
is referenced only by tests, and API and browser E2E references cover route
authorization. The repository audit covers checked-in consumers. External
client usage remains unverified. Before scheduling removal, check supported
integration owners and route-level usage for remaining callers.

## Moved sections

These headings keep older links working. Add new notes to the domain page.

### Private profile photos

Moved to [profile photos](api/profile-photos.md).

### Internal announcements

Moved to [announcements](api/announcements.md).

### Administrator organization and site writes

Moved to [organizations](api/organizations.md#administrator-organization-and-site-writes).

### First Owner provisioning

Moved to [organizations](api/organizations.md#first-owner-provisioning).

### Staff creation

Moved to [staff](api/staff.md#staff-creation).

### Member search

Moved to [members](api/members.md#member-search).

### Admin application review queue

Moved to [organizations](api/organizations.md#admin-application-review-queue).

### Payment periods and cash operations

Moved to [payments](api/payments.md).

### Financial authorization and custom roles

Moved to [payments](api/payments.md#financial-authorization-and-custom-roles).

### Membership deadlines and renewal

Moved to [memberships](api/memberships.md#deadlines-list).

### `GET /membership-deadlines`

Moved to [memberships](api/memberships.md#deadlines-list).

### `GET /membership-deadlines/export`

Moved to [memberships](api/memberships.md#deadlines-export).

### `GET` and `POST /membership-deadlines/{membershipId}/renewal`

Moved to [memberships](api/memberships.md#renewal).

### Membership validity

Moved to [memberships](api/memberships.md#membership-validity).

### Owner site management

Moved to [organizations](api/organizations.md#owner-site-management).

### Sign-in emails

Moved to [authentication](api/authentication.md#sign-in-emails).

### Password recovery by email

Moved to [authentication](api/authentication.md#password-recovery-by-email).

### Staff workspace context and credential recovery

Split by topic: [workspace context](api/organizations.md#workspace-context),
[access check](api/organizations.md#access-check),
[Dashboard overview](api/organizations.md#dashboard-overview),
[cash summary](api/payments.md#cash-summary),
[receipts](api/payments.md#receipts),
[first password change](api/authentication.md#onboarding-and-first-password-change) and
[bounded reads](#bounded-reads).

### Automatic owner trials (#807)

Only a new application approval prepares a trial. Completing its owner gate starts 14 local calendar days with 300 places. The existing owner subscription read supplies usage and countdown independently of paid reminders. Expiry leaves access open. A valid payment switches the same period to paid. The admin directory adds nullable `convertedOn` from the earliest uncancelled payment.

The #804 worker calls `private.deliver_trial_alerts()` in its existing apply statement. A full batch of 100 requests another pass within the worker budget. Delivery requires the enabled, scheduled archive worker. No separate schedule is installed. A deadline change replaces pending work. Recipient keys include the deadline and milestone. Check concurrent completion, rollback, missed runs, conversion and last-payment cancellation before rollout.

### Trial extensions and review of applications (#808)

Platform admins PATCH a started trial with integer days (1–30), a reason and the displayed expectedEndsAt. A stale deadline returns 409. The new deadline counts local days from the later of now and expiry. The extension history stores both instants and the actor. Payment replay skips these entries because the base already includes them.

Only admin application detail adds similar entries (id, kind, field, label). Each source returns at most three earlier records per field. Email ignores case, phone uses the canonical number and Moroccan local equivalent, and gym names ignore punctuation, spacing and case. Matches never change approval.

### Imported coverage (#813, draft)

A date requires exactly one active plan in the organization, matched by trimmed,
case-insensitive name. PLAN_REQUIRED blocks selection until the owner supplies
that plan or removes the date. A plan alone is ignored. Confirmation checks the
match again. Past dates are accepted. The private source preserves the inclusive
last covered day after draft cleanup. It creates no payment, settlement, receipt,
collector or debt. Renewal uses the membership end date. The effective start is the earlier of the local import day and that end date.
The historical start is unknown. Do not derive it from the plan duration.

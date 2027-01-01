# Organization, site and workspace API notes

Workspace discovery and the Dashboard, sites, and Platform Admin provisioning.
Shapes: [customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml) for
`/dashboard-overview`, [admin-organizations-api.yaml](../admin-organizations-api.yaml)
and [demo-requests-api.yaml](../demo-requests-api.yaml).

## Workspace context

`GET /v1/me/context` lists the caller's organizations. It separates workspace
membership, operational sites (`{ id, name, timezone }`) and business authorization.
The credential decision and the projection share one read-only identity transaction.

- A person without staff access can receive an empty organization list. A missing or
  invalid identity gets `401`.
- It recognizes Owners, Managers and custom roles. A custom role is reported as
  `role: "custom"` with a `customRole` block (id, name, granted keys), never as
  `manager`, and only while custom-role enforcement is activated.
- Empty site lists are valid. An active Manager without a site can enter the
  workspace, and `/no-sites` is an optional recovery page. A suspended Manager can
  have an empty list and still read permitted history, so the web then hides the
  site filter. Hiding a filter never widens access.
- Malformed context renders `unavailable`.
- The result is a rendering hint, never an authorization token. This route stays the
  source for discovery, missing or ambiguous selection, switching and login fallback.

New application routes have no version prefix. Moving an existing `/v1` route needs
coordinated code and tests.

## Selected-workspace projection

A customer `GET` may send `X-Gymtrack-Workspace: selected`. The API then reads the
scope and the workspace in one `customer_workspace` statement, in the same
transaction, so no extra workspace statement runs.

- The 200 body becomes `{ data, workspace }`, with response headers
  `X-Gymtrack-Workspace: selected` and `Vary: X-Gymtrack-Workspace`.
- `workspace` holds `user`, `organization`, `organizationCount`, `platformAdmin`,
  `accessFingerprint` and `announcementSummary`, which includes the unread number of
  [notification items](notifications.md). `organization` matches the
  `/v1/me/context` entry, including the required cash flags.
- It is returned only when the whole read succeeds. A later permission, site or
  co-grant refusal keeps its plain error.
- Routes that resolve no scope, or two organizations, return the plain body without
  the header. Callers then use `/v1/me/context`.
- A failed projected read never falls back to a second context request: a
  cancellation stays a cancellation, a 4xx keeps its refusal, and a timeout, network
  failure, 5xx or unreadable body returns its mapped unavailable result.
- Writes, exports, the NDJSON overview and errors are never wrapped. Nothing is cached
  across requests.
- The projection rereads membership after the business read. Earlier authorization
  data cannot replace that fresh snapshot, and the live `visibleMembershipCount`
  check stays. Keep the current SQL until the exact query under runtime policies
  shows a net gain.

## Access check

`GET /access-check` with `X-Organization-Id` and no query revalidates a workspace that
is already on screen. After the gate it runs one `access_check` statement and returns
`{ organizationId, accessFingerprint }` with `private, no-store`. It runs no context,
scope, widget or financial SQL. A revoked or invisible membership is `403`, credential
denials keep their gate status and timeouts are `503`.

- `accessFingerprint` is a SHA-256 digest of an access model version, the actor, the
  activated custom-role actions, platform eligibility, the visible membership count,
  the organization ID, role, lifecycle, custom role ID and effective grants, visible
  site IDs, and the cash PIN policy and enrollment. Names and timezones are excluded.
- The API never accepts a fingerprint as input. An unchanged value only means display
  continuity: every operation still authorizes live. A changed value means the page
  must load a fresh authorized workspace.
- The dashboard shell checks when a tab hidden for at least 60 seconds returns with an
  unchanged session and a registered fingerprint. It masks protected content and keeps
  one check in flight.
- It restores the view without a reload or a widget, context or cash read only when the
  organization and fingerprint match under the same session revision.
- A changed or missing fingerprint, a denial, a reauthentication or a session change
  reloads the route. An outage or offline return stays masked with a retry. Repeated
  `online` events become one check, and a retry pressed during a check starts another
  only if that check fails.

## Dashboard overview

`GET /dashboard-overview` streams newline-delimited JSON: the `{ workspace }` line, then
`{ setupChecklist }` for an active Owner whose checklist is visible, then up to six
upcoming, six expired and six overdue deadlines, then the cash summary.

- It requires `X-Organization-Id`, unless the only query parameter is `entry=login`,
  which must be sent without the header. Any other query, a repeated or unknown entry
  value, or both together is `400`.
- The live credential gate runs before scope, in the same read-only transaction. Gate
  denials keep their 401 or 403 code; a gate lookup failure is
  `503 CREDENTIAL_STATUS_UNAVAILABLE`. A scope without a workspace is refused with 403
  before headers.
- Each section requires the permissions of its standalone route. An unauthorized
  section is omitted, and a failed one is `null` if the stream can continue. A role
  without effective `periods.read` receives no `overdue` line.
- The final write runs after the transaction releases its connection.

### Budget and order

- One 8-second deadline starts at controller entry and covers admission, acquisition,
  identity, gate, scope, sections, streaming and commit. Acquisition takes at most 2
  seconds, statements 5 and locks 2. Deadline lists and the setup checklist are capped
  at 2 seconds and the cash summary at 5, never past the 1-second cleanup reserve and
  never 0.
- A section without remaining budget is `null` and opens no savepoint. At expiry or
  disconnect the API stops scheduling, lets SQL in flight settle, then releases the
  connection. If headers were already sent, it terminates the stream.
- At most four sections are queued in order, and the transaction never waits on socket
  backpressure. The deadline also bounds drain waits.
- `SET LOCAL statement_timeout` is sent only when the effective value is unknown or must
  change. A healthy Owner dashboard runs six statements, and a direct login adds
  `dashboard_entry`. When the setup checklist is visible, it adds the Owner
  staff scope binding and one `EXISTS` read (eight statements); when it is hidden,
  absent for the role or the gym has no list, the count stays six.
- The upcoming list streams as soon as it is read. Expired and overdue then share one
  statement (`readLatePreviewPages`). If it fails, each is read again in its own
  savepoint. Keep `membership_periods` where it is: moving it behind the page limit
  gave no consistent gain.
- Cash comes from the [cash projection](payments.md#cash-summary).
- The 2026-12-29 source review reconfirmed the six-statement healthy Owner path
  and the heavy-lane cap of two concurrent dashboards. No further low-risk
  statement merge was identified; use hosted panels `7` and `34` with the
  section counters before changing a timeout or transaction boundary.

### Setup checklist

The owner-only checklist is derived from saved data instead of stored progress: gym
details (logo and phone or address), first plan, first member or import, staff/roles and
first payment, plus a first [offer](offers.md). Staff, offers and [insurance](#insurance-settings) are optional and can be skipped: without an offer or
insurance, nothing changes at the desk. State is per organization.

- New gyms start visible with zero completed steps. Existing gyms are backfilled with
  `hidden = true` by migration `20261229050000`, so they never see the list
  automatically. The Owner can reopen it with `PATCH /setup-checklist` `{ "action":
  "reopen" }` from "Configuration de la salle" on the gym details page.
- Only an active Owner receives `setupChecklist`; Managers, custom roles and suspended
  organizations receive no line and no checklist query. A failed checklist read streams
  `{ "setupChecklist": null }`. An older web ignores the extra line, and the current web
  treats a missing line as no checklist, so deploy the API before the web.
- Hiding the list persists per organization and stays hidden after sign-in until the
  Owner reopens it. Repeated hide/reopen or skip/unskip calls are idempotent.
- `PATCH /setup-checklist` accepts only `hide` and `reopen` without `step`, or `skip`
  and `unskip` with `step: "staff"`, `step: "offers"` or `step: "insurance"`. It runs one short identity-bound transaction,
  returns `{ visible, skippedSteps }` directly (never wrapped in a workspace envelope),
  denies Managers, custom roles and foreign Owners with 403, and refuses suspended
  organizations with 409. Unknown fields and steps are `400`.

### Login entry

With `entry=login`, one `dashboard_entry` statement after the gate decides:

| Account | Answer |
| --- | --- |
| Exactly one membership, not an Owner's provisioning organization | Same stream as if its ID had been sent |
| Platform Admin with gyms, or a provisioning Owner | `{ route: "start" }` |
| Platform Admin without gyms | `{ route: "admin" }` |
| Several memberships | `{ route: "choose" }` |
| No membership | `{ route: "no-access" }` |

A route line runs no scope, workspace or section query. Pending invitations exist only
in the browser, so the web keeps its invitation gate before it shows protected data.

The web opens this mode for `/dashboard?entry=login` and for a bare `/dashboard`:

- It accepts a workspace line only for the signed-in user with exactly one organization
  and no platform-administrator role, and maps a route line through a fixed allowlist.
- After the invitation gate, it replaces the login entry address with
  `/dashboard?organization=<verified id>`.
- A refusal or an unusable frame falls back to the context bootstrap, which keeps the
  same redirects. For a bare `/dashboard`, so does a route line.
- An outage never retries through context. The login entry reads credential onboarding
  once and shows the unavailable state only when onboarding was verified.

A scoped `/dashboard?organization=<uuid>` renders from the stream alone, without
`GET /v1/me/context` or an initial announcement count. An outage renders the unavailable
screen directly. Any other result, such as provisioning or a 401 or 403, falls back to
the context bootstrap after the first frame and reuses the open stream when identity and
organization match.

## Owner site management

Owner-only routes (`Cache-Control: private, no-store`):

| Method | Path | Success |
| --- | --- | --- |
| GET | `/sites` | `200 { items, siteLimit: 2 }` ordered by name then ID (no query params) |
| POST | `/sites` | `201` created site |
| PATCH | `/sites/{siteId}` | `200` updated site |

- Both writes require a trimmed nonblank `name` (at most 150 characters, no NUL) and an
  optional named IANA `timezone` (at most 50 characters; defaults to the organization
  timezone on create and the current site timezone on edit).
- An edit ID outside the selected organization is `404`. Inactive writes are
  `409 ORGANIZATION_NOT_ACTIVE`. A create at quota is `409 SITE_LIMIT_REACHED`; edits
  stay allowed.
- `owner_save_site` serializes quota checks with the shared organization write lock and
  audits in the same transaction. The line is visible in
  [Historique](history.md); an edit that changes nothing writes none.

## Suspension and reactivation

A Platform Admin suspends an active gym only with a private reason and reactivates
it with an optional private note. Both commands lock the organization, compare the
current status and append one audit event. The reason is never returned by customer
routes, `/me/context`, history or the gym export. The admin workspace response carries
`suspension: { reason, suspendedAt, suspendedBy } | null` from the latest
`organization.suspended` event; old suspensions have `reason: null`. The admin read
adds no statement because the private lookup joins the existing readiness statement.

`POST /v1/admin/organizations/{id}/suspend` accepts only `{ reason }`, trimmed to 1 to
500 characters, after platform-admin eligibility and before the lock. The old web
release sends no reason and receives `400` with a clear English message until it is
released with the reason field. `POST /v1/admin/organizations/{id}/activate` accepts
no body, `{}`, a blank `{ note }`, or a trimmed note of at most 500 characters. The
success status and organization response shape stay the same.

### What still works during a suspension

| Action | During a suspension |
| --- | --- |
| Owner reads members, memberships, payments, history, subscription and export | Works with the same access rules as an active gym |
| Owner downloads the gym export | Works with the complete data, including announcements |
| Owner and staff list, count and mark notifications as read | Works; the bell is available |
| Staff reads permitted business data | Works with the same read access as an active gym |
| Registration, collect, renewal, payment corrections | Refused with `409 ORGANIZATION_NOT_ACTIVE` |
| Edits to members, memberships, plans, staff, roles, sites, closures, messages, gym details, setup checklist and organization photos | Refused with `409 ORGANIZATION_NOT_ACTIVE` or role denial |
| Member import, draft edits, continue and import | Refused; an import already running stops before the next group |
| Import undo | Stops between groups and keeps the remaining rows |
| Announcements | Closed: publishing, withdrawing, marking read and listing announcement items are refused or hidden; notification items stay available |
| Automatic archive | Parks the suspended gym; it processes other gyms and asks for a new notice after reactivation |
| Owner reactivation through the API or runtime SQL | Refused |

Every customer write goes through the same `assertActiveOrganization(scope)` check.
The table below is the result for each role in a suspended gym:

| Role | Reads | Writes |
| --- | --- | --- |
| Owner | Same as active, including export and history | `409 ORGANIZATION_NOT_ACTIVE` |
| Manager | Same assigned-site reads as active | `409 ORGANIZATION_NOT_ACTIVE` or `403` |
| Cashier / custom role | Same reads its grants allow | `409 ORGANIZATION_NOT_ACTIVE` or `403` |
| Limited custom role | Same reads its grants allow | `403` when the role lacks the grant, else `409` |

Reactivation restores exactly the same roles, assignments, members, memberships,
payments and settings; nothing is deleted or rewritten by a suspension. A person who
belongs to a suspended gym and an active gym keeps the active gym's full access.

Notifications and announcements in a suspended gym:

- `GET /announcements/count`, `GET /announcements`, `POST /notifications/{id}/read` and
  `POST /notifications/read-all` are allowed for `active` and `suspended` and refused
  with `409 ORGANIZATION_NOT_ACTIVE` while `provisioning`.
- The announcement summary is still an object, with empty announcement counts and the
  caller's unread notification count. The feed keeps the notification page and returns
  an empty announcement list.
- Marking an announcement as read and publishing or managing announcements stay
  refused while suspended. Staff notification row security allows `active` and
  `suspended`.

## Gym data export

`POST /gym-export` with `{ password }` answers with one ZIP of the gym for its Owner.

- It holds `LISEZ-MOI.txt` and one semicolon-separated CSV for each subject, with a byte
  order mark for Excel. Cells that start like a formula get an apostrophe.
  A negative amount such as `-250,00` stays a number.
- The file is never stored, so no link can be shared, stolen or left behind. Each file
  needs the password again.
- Three short steps keep remote calls outside transactions: check the Owner, check the
  password with Supabase Auth, then read. The read is one `repeatable read` snapshot in
  the heavy lane with a 60-second limit. It checks the Owner again and reads 2,000 rows
  at a time from a cursor, one after the other, so daily work keeps the other
  connections.
- A last write checks the Owner again, refuses with `409 GYM_EXPORT_OUTDATED` when a
  member import undo removed members during this export, and adds
  `settings.data_exported` to [Historique](history.md). If it fails, no file is sent; the
  Owner prepares the export again, without the removed members.
- An advisory lock allows one export at a time for each gym (`409 GYM_EXPORT_RUNNING`).
  A ZIP above 50 MB is refused (`413 GYM_EXPORT_TOO_LARGE`).
- A suspended gym can export the same complete data as an active gym, including its
  announcements. Staff announcement row security stays closed while suspended.
- Managers, custom roles, platform administrators and other gyms get 403 before the
  password is checked.
- In `paiements.csv`, the [Caisse total](payments.md#cash-summary) for a range of dates is the sum
  of "Montant" with "Reçu le" in the range, minus the sum of "Montant" with "Annulé le" in the
  range. Both dates use the site's time zone. "Montant net" is what is still valid at the time
  of the export: zero for a cancelled payment, whatever the day.
- In `paiements.csv`, "Prix d’origine", "Prix final" and "Motif du prix" are filled only for a
  [changed price](payments.md#changed-price), and the last columns "Promotion", "Prix normal" and
  "Réduction" only for an [offer](offers.md#at-the-payment). `periodes.csv` ends with the offer
  and the normal price of an amount, and `promotions.csv` with the uses and the money of each offer.
- `lignes-de-paiement.csv` holds every [payment line](payments.md#payment-lines). Its "Montant
  net (MAD)" has the same total as "Montant net" of `paiements.csv`. It has no "Annulé le", so
  use `paiements.csv` to find a Caisse total.
- `mouvements-de-caisse.csv` holds every [cash movement](payments.md#cancellation-and-money-given-back).
  Money given back is negative. After a correction only the difference is a movement, and
  `paiements.csv` names the other payment in "Remplace le paiement" and "Remplacé par le paiement".
- `abonnements.csv` ends with an `Origine` column: `Repris de votre ancien fichier` for an
  imported membership, `GymTrack` otherwise.
- What the gym paid to Gymtrack comes from `private.owner_gym_subscription_payments` and
  `private.owner_gym_subscription_extensions`. They answer the current Owner only, and never
  return the notes, reasons or names of our administrators.
- Photos, passwords, cash codes, account identifiers, old personal values of the history
  and member import undo columns are not included. The history file labels an undone
  import `Import annulé` and shows its removed and kept member counts.

The [inventory](../../scripts/db/gym-export.json) decides which tables belong to the
export. `export-files.spec.ts` fails when an included table is not read and no reason is
written. A feature that adds business data adds its file to
`apps/api/src/gym-export/export-files.ts`.

## Administrator organization and site writes

`POST` and `PATCH` on `/v1/admin/organizations` and on its `sites` accept a time zone
only when the API runtime can read it and `pg_timezone_names` holds the exact name, the
same rule `private.owner_save_site` applies to Owners.

- The check runs after authorization, inside the write transaction and before any
  write, only when a zone is sent. A site created without one inherits the
  organization's zone, which is checked too and refused rather than copied.
- A refusal is `400` `INVALID_TIMEZONE`, shown on the time zone field.
- The edit forms send a zone only when it changed, so other edits leave a stored value
  alone and an Administrator can still correct a bad one.

## GymTrack plans and gym subscriptions

A **GymTrack plan** is what a gym pays Gymtrack for. A **gym subscription** gives one
plan to one gym. Both belong to the platform owners and are separate from the
[membership plans](memberships.md) that a gym sells.

- `GET` and `POST /admin/gymtrack-plans` and `PATCH /admin/gymtrack-plans/{planId}` manage
  the plans. A plan is never deleted; an inactive one cannot be given any more.
- `POST /admin/organizations/{organizationId}/subscriptions` copies the name, price,
  duration and member limit, so a later plan change never alters it. `PATCH` on one
  changes only its end. `POST …/cancel` removes one that has not started.
- The constraint `gym_subscriptions_no_overlap` allows one subscription at a time. The
  administrator ends the running one explicitly with `replacesCurrent`.
- `GET /admin/organizations/{organizationId}/workspace` returns the section with the gym
  page, so the page needs no second request.
- Every route checks the platform administrator inside its transaction, and every write
  adds an audit event. Row security gives gym staff no direct access to either table.

Server code reads the state of a gym only through `private.gym_subscription(uuid)`. It
answers a platform administrator or active staff of that gym, and returns `trial`,
`active`, `ending_soon` (five days or less, with nothing after it), `expired` or
`scheduled`, with the member limit. No row means that the gym never had a subscription.
A later subscription with more places raises the limit at once; one with fewer places
counts from its start. An expired subscription closes nothing: only a suspension does.

Gyms that existed before this feature have "Existing access", without a price, a limit
or an end. A new gym has no subscription until an administrator gives it one.

## Gym payments, billing directory and owner WhatsApp

Platform administrators record what gyms pay Gymtrack separately from member payments
(`private.gym_subscription_payments` and `private.gym_subscription_extensions`).
Recording a gym payment never affects a gym's Caisse totals.

- `POST /admin/organizations/{organizationId}/subscriptions/{subscriptionId}/payments`
  records an idempotent payment (`id`, `amountMinor`, `paidOn`, `methodNote`, and
  optional `newEndsOn` or `durationMonths`). A payment starts at the end of the current
  trial or paid period when it is still running, and on `paidOn` when it has ended.
- Payments are never edited. `GET .../payments/{paymentId}/cancel-preview` and
  `POST .../payments/{paymentId}/cancel` cancel a payment with a required `reason` while
  keeping the cancelled line visible. The end date is recalculated from the remaining
  valid payments and extensions; if a later payment or extension exists, the server
  returns the proposed end date with a `timelineVersion` and requires confirmation
  (`409 PAYMENT_CANCEL_RECALCULATION_REQUIRED` if another admin changes the timeline in
  between).
- `GET /admin/organizations/summary` accepts an optional `subscription` filter
  (`trial`, `active`, `ending_soon`, `expired`, `suspended`) and returns each gym's
  current plan, `memberCount`, `lastActivityAt`, and `ownerName` in the same fixed
  statement count via `private.admin_organization_usage_metrics(uuid[])` (counts and
  timestamps only; never member names, phones, or emails).
- `POST /admin/organizations/{organizationId}/subscriptions/whatsapp-check` verifies
  platform admin access and returns the current gym/owner phone and subscription facts
  before opening the WhatsApp popup; nothing is saved or sent automatically.

## First Owner provisioning

Platform Admins use `/admin/organizations/{organizationId}/first-owner` to read or start
the first Owner operation for an organization in setup.

- Creation accepts a name and email and reserves the operation before calling Auth.
  Retry reuses its reserved principal and verifies provenance on recovery.
- Reissue uses the credential delivery gate after the Owner has been created.
- An email collision never attaches an existing principal.

After the first password change, the Owner uses `GET` and
`POST /owner/onboarding/first-site`. Setup is allowed while business access is closed;
the command rechecks the credential and the Owner's provenance.

## Admin application review queue

`GET /admin/applications` sets `Cache-Control: private, no-store` on successful responses
and on errors raised after its authentication guard. The guard runs before the route
header is set, so its denials have no route-level cache header. The application detail
and reject routes do not set this header.

## Older invitations

New legacy invitations are retired in the API and the runtime database. Existing ones
keep their expiry, acceptance, replay protection and Admin revocation. `/signup`
redirects to `/invite/account`, which verifies a pending token with the submitted
recipient email before calling publishable-key Auth signup. That creates an identity
only; acceptance by the confirmed account separately grants Owner access. Creating an
identity directly at the provider grants no organization access.


## Insurance settings

`GET /gym-details` adds an `insurance` object for the owner, with `enabled`, `kind` (`once`, `yearly`, `calendar`), `priceMinor` (positive MAD minor-unit string or null only while disabled) and `required`. An unconfigured gym is disabled. `PATCH /gym-details/insurance` accepts exactly these four fields and returns the saved terms. The active owner is resolved in the existing identity-bound transaction; the organization mutex serializes changes, including retries, and an actual change records old/new values in gym history atomically. Existing payments are untouched. Migration `20261231033000_insurance_settings.sql` is additive and must be applied before the new API; existing rows are not rewritten. The owner export includes these terms in `salle.csv`. The dashboard setup checklist can skip insurance without enabling it.

### Frais de la salle (#833)

Owner-only `GET /fees?limit=25&offset=0` lists active and stopped fees, with the existing bounded page contract. `POST /fees` creates and `PATCH /fees/{id}` edits the exact fee from the selected gym. The body contains `name`, positive exact MAD minor units `priceMinor`, `required`, `repeatable`, and `active`. The owner can stop or reactivate a fee; no delete route or runtime delete privilege exists. Active names are unique within the gym, and a unique slot between 1 and 20 enforces the active limit across concurrent transactions. A fee's price/name changes never rewrite past payment lines. Collection is separate (#834), so no fee is automatically added to an existing payment in this change. The optional checklist step `fees` can be skipped without activating anything. `frais.csv` exports settings and states. The migration `20261231093000_organization_fees.sql` is additive and must precede the API.

The owner site list includes optional `cashClosingTime` in HH:mm (default 06:00), compatible with older clients. Update using the owner-only cash closing setting described in the payments API.

### Optional staff planning (#838)

The owner enables planning explicitly. Site-local wall dates and start/end times
are retained even on clock-change weeks; an overnight shift is one occurrence on
its start day. A weekly series can be split from a chosen Monday-based occurrence
without modifying earlier occurrences. Single-day exceptions are retained when
later shifts are edited. Copying a week fills missing occurrences and skips
already represented shifts, including recurring shifts. Overlap is a warning.
Inactive or unassigned staff cannot receive a new shift.

`GET /staff-schedule?siteId=&week=` reads a site week; `POST /staff-schedule/settings`,
`/shifts`, `/shifts/change` and `/copy` use the existing identity/credential gate.
Only owners can configure the feature; custom editors need both schedule grants
and an assigned site. The schedule is opt-in, and at the desk the existing
dashboard overview request supplies the next shifts only when enabled.
Owner export includes planning segments and one-day exceptions separately.

The week read adds one bounded projection statement after the existing identity
and scope checks. The Dashboard schedule projection is part of the existing
workspace SQL (no additional HTTP request or client waterfall); an off schedule
does not evaluate the occurrence subquery. Copy executes under the organization
transaction lock and reuses the existing recurrence projection. Verify this
against the real isolated runner and normal per-screen request budgets before
readiness.

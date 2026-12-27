# Domain API notes

Shared customer-domain routes require a verified Supabase bearer token and
`X-Organization-Id`, return static error payloads, and set
`Cache-Control: private, no-store`. Organization selection narrows the request;
live staff scope, site assignments, organization status, and PostgreSQL RLS
establish access. Suspended organizations retain permitted reads; writes
require an active organization. RLS policy shape and the decision to keep
permissive policies separate are recorded in the
[database performance rule](agents/architecture.md#design-principles-yagni-kiss-dry).

A missing, malformed, invalid or expired bearer token returns `401`. When the
API cannot verify a token because signing keys or verifier configuration are
unavailable it returns `503` with `AUTH_SERVICE_UNAVAILABLE`, which
customer-domain routes report as `SERVICE_UNAVAILABLE`, so the session is kept.
A failed credential gate lookup returns `503`, as `CREDENTIAL_STATUS_UNAVAILABLE`
or, where the route maps gate errors into the customer error shape,
`SERVICE_UNAVAILABLE`.
Public demo intake and invitation account eligibility use one database slot per
API instance, wait at most one second for it and queue at most eight callers.

Machine-validated OpenAPI specifications live in:
- [profile-photos-api.yaml](profile-photos-api.yaml)
- [customer-domain-api-contract.yaml](customer-domain-api-contract.yaml)
- [payment-periods-api.yaml](payment-periods-api.yaml)
- [demo-requests-api.yaml](demo-requests-api.yaml)
- [admin-organizations-api.yaml](admin-organizations-api.yaml)

## Private profile photos

`GET`, `PUT` and `DELETE /profile-photos/members/:memberId` use live Member read or update rights and the member's current site. `GET /profile-photos/staff/:staffMembershipId` is Owner-only and reads the associated Auth account photo. `GET`, `PUT` and `DELETE /profile-photos/me` operate on the verified caller's own account, including an account with no current gym membership. All routes pass the credential gate and never accept a submitted account ID as authority. Staff account photos are edited by their owner through **Mon profil**.

**Write.** PUT accepts JPEG, PNG or WebP bytes up to 1 MiB after authorization. A larger body is read to its end without being kept, so the client always receives the 413 answer. The browser first turns a phone picture of up to 25 MB into a 512 px square, so a normal upload is far below that limit. `sharp` decodes the image with only its JPEG, PNG and WebP buffer loaders enabled, a 16.8-megapixel limit and a 5-second limit, applies the EXIF orientation and re-encodes a 256 × 256 WebP. It lowers quality only until the file is at most 30 KB; 50 000 bytes is the hard limit. Metadata and the original are not stored.

**Versions.** Each save uploads a new object, `members/<organization>/<member>/<version>.webp` or `users/<account>/<version>.webp`, then authorizes again and stores the version in `app.customers.photo_version` or `private.account_photos`. No Storage call runs inside a database transaction. Only the replaced version is removed. Cleanup failures are logged and leave private objects that require reference checks before removal. If the database refuses the save, the new object is removed. If the database outcome is unknown, the object is kept because the save may have committed. DELETE removes the object first, answers 503 and keeps the photo if Storage fails, and clears the version only if it has not changed. If that last step fails, a read that needs the object answers 404, a browser that already holds that version still gets 304, and a repeated DELETE finishes the removal.

**Read.** Every GET checks current access, including a GET that sends `If-None-Match`. A missing version answers 404 and an unchanged version answers 304, both without a Storage request. Responses use `Cache-Control: private, no-cache` and the version as `ETag`, so a browser may keep a photo but must ask before each use. Member and Staff detail return `photoVersion`, and the workspace projection returns `user.photoVersion` when the account has a photo, so pages do not request photos that do not exist. **Mon profil** has no workspace read and makes one photo request.

## Internal announcements

`GET /announcements` requires the selected organization header and an active staff membership of any role. Reading needs no role permission; like every custom-role access, a custom role's read requires `RBAC_CUSTOM_ROLE_ACTIONS` to activate at least one action. The private response contains the active total, `unread` and the latest 20 titles, plain-text bodies, IDs and publication timestamps, newest first, each with `read`. Future, expired and withdrawn rows are excluded. Owners see all active announcements within their organization. All other staff see each row once when its audience includes them now: everyone, one of their current sites, their current custom role, or their own staff membership. `receivesAnnouncement` in `apps/api/src/announcements/announcement-audience.ts` owns this rule for the feed, the count, the workspace summary and the recipient count, and the policies on `app.announcements` enforce it again. `GET /announcements/count` applies the same scope and returns the total and `unread` for the bell badge. Both reads return `importantAnnouncement` (the newest authorized active important message, or null), and include `refreshAfterMs` when an active announcement expires, including beyond the first page. The shared dashboard bell reads the count and feed without the unused workspace projection and requests the feed on each bell opening. Every selected-workspace projection also carries `announcementSummary`, the count body computed by `announcementSummaryProjection` in the workspace statement (one `app.announcements` reference, joined to the caller's own rows of `app.announcement_reads` by primary key, with the same Owner, audience, active-organization and time rules; `null` where the count route would refuse). A page whose projection carries it seeds the badge and home banner without an initial count request and schedules the first refresh from its `refreshAfterMs` (at most 5 minutes in degraded delivery); a `null` summary clears the bell like a count denial, a missing or malformed summary requests the count once at mount, and pages without a projection still request the count after workspace verification. Password login and sidebar Dashboard entry both seed from the overview's workspace line, so neither makes an initial count request. Once the earliest expiry reported by `refreshAfterMs` has passed (for example while the tab was hidden), or after a local announcement change or a feed retry, the bell hides the important message until a fresh summary arrives, so an expired or withdrawn message is not shown while its refresh is pending. After a confirmed publication or withdrawal the editing tab posts an organization-only hint (type, organization ID and a per-tab sender id, never announcement text) on the `gymtrack-announcement-hints` `BroadcastChannel`. Other tabs of the same browser ignore hints from themselves, for other organizations or malformed, coalesce the rest for 250 ms (at most once every 3 seconds per tab) and treat one as a local announcement change, so a hidden tab refreshes when it becomes visible and every refresh still re-checks the session revision and server authorization; a browser without `BroadcastChannel` keeps the same-window event only. Hints grant nothing and do not remove polling. The web client can subscribe each tab, once per verified session revision and organization, to the private Realtime Broadcast topic `announcements:<organization id>:<auth user id>` with the signed-in user's access token and verified session user ID (`apps/web/src/lib/announcements/realtime.ts`), only when `NEXT_PUBLIC_ANNOUNCEMENT_REALTIME=private-broadcast`. Authorization uses a dedicated `realtime_auth.announcement_channels` projection table (with `FORCE ROW LEVEL SECURITY` scoped by `auth_user_id = JWT sub`, enforcing completed credential generation and `iat > invalid_before` token cutoff against signed JWT claims while preserving access for users without credential gates, no `SECURITY DEFINER` helper on any `SELECT` policy, and no `authenticated` grants on `app.*` or `private.*`) maintained by write triggers on `app.staff_memberships`, `app.organizations`, and `private.credential_gates`. Access changes (staff site-assignment grants/revocations, membership revocations/role changes, organization suspension, and credential-gate updates) emit an empty `{}` `announcements.changed` invalidation hint to affected channels so visible protected banners clear and reconcile immediately through the authorized API. Publication and withdrawal triggers on `app.announcements`, `app.announcement_sites`, `app.announcement_roles` and `app.announcement_people` send empty `{}` `announcements.changed` hints only to eligible Owners and to the other eligible staff the audience includes, and no `INSERT` policy is granted on `realtime.messages`. Until the reviewed migration is applied and Supabase private channels are enabled, `NEXT_PUBLIC_ANNOUNCEMENT_REALTIME` remains unset and every tab stays in degraded delivery with the 5-minute timer as the cross-device guarantee. In live delivery an event only triggers one authorized summary (or open-feed) read, coalesced for 250 ms; event payloads are ignored and never carry announcement text. The bell is the single owner of connection reconciliation: whenever a connection or reconnection transitions to `live` with `connectedAt` newer than the last verified sync, it invalidates the previous request generation, detaches any pre-connect in-flight count request, and performs exactly one authorized reconciliation (while coalesced manager invalidations are reserved for actual broadcast events); once live and synchronized, the bell schedules nothing while no active announcement expires and wakes only at the earliest expiry. Any subscription failure, closure or timeout, or a missing session token or user ID, returns the tab to degraded delivery. The manager removes failed, closed or timed-out channels. Visible tabs retry after 2 seconds, doubling to at most 30 seconds, or immediately when the browser comes back online. Hidden tabs defer retries until visible. A missing token, a rejected token or a client that did not load releases the subscription until the bell subscribes again. The Supabase browser client is loaded on demand, only when Realtime is enabled. A failed read keeps retrying every 60 seconds even while live. Subscriptions are keyed by `(sessionRevision, organizationId)`, disposed immediately with zero grace period whenever the session revision changes, protected state is lost, or a logout form is submitted (cancelling pending invalidations and requiring a fresh handshake for the next identity), and retain a 1-second release grace only for ordinary remounts within the same verified session revision. In degraded delivery one visible-tab timer refreshes the summary when closed or the feed only when open every 5 minutes or at earlier expiry. The workspace projection keeps the seed's expiry as an absolute browser deadline computed when the projection is received, and two projections are the same only when total, unread number, important message content (ID, title, body, publication time, reading) and that deadline (within one second) match, so a fresh projection with a sooner expiry or edited content replaces the kept one. A transient feed failure can fall back to the count, while an explicit authorization denial clears protected content without falling back. When the tab becomes hidden, the bell pauses its timer and keeps its data and remaining refresh deadline. A return within 60 seconds with an unchanged session resumes that deadline without an extra count request; a return after 60 seconds or more on a page whose workspace carries an `accessFingerprint` keeps the bell paused behind the shell's access check and resumes its remaining deadline only after the check confirms the same workspace, so the return itself adds only a count that was already due. Pages without a fingerprint, or a changed check, reload and the new page alone requests the summary. Closing discards the list, keeps the scheduled refresh deadline for the badge, and can reuse a count already in flight for the same workspace. Only the latest important message is retained for the dashboard home banner. Reopening shows a loading state until the API verifies current assignments, including after reassignment without page navigation. A changed browser session invalidates visible messages and pending responses, including when a tab resumes. Opening an item records a reading; see below.

`POST /announcements/{id}/read` with `{"read":true}` records that the caller opened the text of an announcement they can receive now. It is safe to repeat: `app.announcement_reads` holds one row per announcement and staff membership with the first time, and has no update or delete grant. The caller never names the person. An announcement that is unknown, withdrawn, expired, outside the audience or not tracked gives 404, unless the caller already read it. `unread` counts all tracked active announcements the caller has not read, also beyond the 20 listed; `read` is null when readings are not tracked. Announcements published before migration `20261224072227` have `reads_tracked = false`: they are never unread. The bell badge shows `unread`. Opening the bell records nothing; opening a text in the bell or the banner sends one write and updates the number at once. A failed write restores the unread state, so the next opening tries again. The bell reads its data again after a write only when another answer arrived or was pending during that write. A page restored from the browser history does not bring back a number older than the last reading.

`GET /announcements/history` returns `readings: { recipients, read }`, or null when not tracked. `GET /announcements/{id}/readers` is Owner-only and lists the current recipients in pages, those who have not read first, then the readers by time. Both use the audience as it is now: an Owner, a deactivated person or a person who left the audience is neither counted nor listed, even with a stored reading. Database policies let a person see only their own readings, and an Owner those of the gym. Readings are personal data about staff and never appear in logs.

Publishing, withdrawing and reading history are Owner-only; every other role gets 403. Active Owners use `POST /announcements` with a UUID Idempotency-Key and trimmed title (1–150) and body (1–4000). Replaying the same key, author, content, priority (`normal` by default or `important`), audience and expiration returns the original ID even after withdrawal. A conflicting reuse returns 409. `GET /announcements/history` accepts limit and offset and includes withdrawn and expired messages with expiration status and `audience: { kind, targets }`, where targets carry the current site, role or person names and people also carry their email. It keeps `siteIds` for earlier clients: the sites of a `sites` announcement, otherwise null.

Publication takes `audience`: `{"kind":"everyone"}`, or `sites`, `roles` or `people` with 1–100 distinct `ids` of the selected organization (people are staff membership IDs, never an Owner). `people` needs at least one active person. A foreign or unknown ID is a 400 and nothing is saved. The earlier `siteIds` field still works without `audience`, and omitted or null means everyone. The audience is stored as chosen and followed live: a person who gains the role or the site receives the active announcement, and a person who loses it stops. The older Manager role is not a custom role, so `roles` never reaches Manager accounts; choose `people` for them. `GET /announcements/recipients?kind=&ids=` is Owner-only and returns `{ recipients }`, the active staff who would receive it now, without Owners and deactivated people, using the same validation. An announcement without `audience_kind` in the database is an everyone or a site announcement, so earlier rows need no rewrite.

Optional `expiresAt` is a future UTC ISO instant with milliseconds, entered in Casablanca time. The web server resolves the local minute for preview, rejects ambiguous or missing times, and formats history using the same time zone rules. Confirmation submits the previewed instant. Expiration is exclusive. `POST /announcements/{id}/withdraw` requires `{"confirm":true}`. Repeated withdrawals preserve the initial timestamp. Each transition writes one audit event without message text in the same transaction. Staff see the change when their workspace next loads.

## Administrator organization and site writes

`POST`/`PATCH` on `/v1/admin/organizations` and on its `sites` accept a time zone only when the API runtime can read it and `pg_timezone_names` holds the exact name, the same rule `private.owner_save_site` applies to Owners. The check runs after authorization, inside the write transaction and before any write, only when a zone is sent; a site created without one inherits the organization's zone, which is checked too and refused rather than copied. A refusal is `400` with code `INVALID_TIMEZONE`, which the admin forms show on the time zone field. The edit forms send a zone only when it changed, so other edits leave a stored value alone and an Administrator can still correct a bad one. See [the contract](admin-organizations-api.yaml).

## First Owner provisioning

Platform Admins use `/admin/organizations/{organizationId}/first-owner` to read or start the first Owner operation for an existing organization in setup. Creation accepts a name and email and reserves the operation before calling Auth. Retry reuses its reserved principal and verifies provenance on recovery. Reissue uses the credential delivery gate after the Owner has been created. An email collision never attaches an existing principal.

## Staff creation

An Owner can submit `rolePreset: "cashier"` in place of `customRoleId` to `POST /staff`, with at least one site from the active organization. The staff role catalog exposes the preset name and permission keys for review before submission. Staff creation reuses a matching Caissier role. A same-name role with different grants or an unavailable required action causes a conflict. The preset grants member and membership reads and creation, plan reads, period reads and generation, and cash collection.

## Member search

Member search accepts an exact displayed member number, case-insensitively, alongside the existing name and phone prefix search. The organization and site scope still applies.

Every member response (list, detail, create, update and registration) carries `memberNumber` in the same `GT-000123` form as receipts and Échéances. `contracts/member-number.ts` owns this form. The value comes from the member row already read, so it adds no statement.

## Admin application review queue

`GET /admin/applications` sets `Cache-Control: private, no-store` on successful responses and errors raised after its authentication guard. The legacy list route did not set this header. The authentication guard runs before the route header is set, so its denials have no route-level cache header. The existing application detail and reject routes do not set this header; their guards and error responses are unchanged.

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

## Payment periods and cash operations

Full operation shapes are specified in [payment-periods-api.yaml](payment-periods-api.yaml).

| Method & route | Behavior |
| --- | --- |
| `POST /membership-periods` | Create one complete calendar period (`{ membershipId, periodIndex }` 0–10000; optional `exemptReason` for free plans). Requires 16–200 char `Idempotency-Key`. |
| `GET /membership-periods`, `GET /membership-periods/:id` | List/read authorized periods and derived state (`cancelled`, `exempt`, `paid`, `overdue`, `unpaid`). |
| `GET /membership-periods/:id/checkout` | Read one scoped period and its linked receipt (ID, amount, received time and reversal flag). The receipt is null without a payment or permission to read it, or when the receipt query times out. Other errors propagate. |
| `GET /payments`, `GET /payments/:id` | List/read immutable cash receipts (coverage filters `dateFrom`/`dateTo`; collection filters `receivedFrom`/`receivedTo`, `recordedByAuthUserId`). Collector identity fields reflect staff rows visible to the caller within the organization. `view=ledger` requests the organization ledger and is Owner-only: other roles get `403 FORBIDDEN` before any payment row is read. A `view=ledger` read filtered by `recordedByAuthUserId` also returns `selectedCollector` (display name and role of that person's organization membership, chosen like the items' `recordedBy`, or `null` when the organization has none; never an email or membership ID) from the same transaction, taken from the first receipt when the page has one and from one bounded staff-membership lookup otherwise, so the Caisse labels its selection without a Staff list read. The JSON contract remains available to existing consumers. `receivedFrom`/`receivedTo` are inclusive calendar dates in the collection site's timezone, applied identically on the Owner date-only and the period-join paths: a constant UTC range one day wider than the requested days lets `payments_org_received_at_idx` bound the scan, and the exact collection-local date residual keeps local midnight, clock changes and cross-site collection exact. Each item carries `collectedSiteId`; the Caisse shows received and reversal times in that site's timezone and keeps the membership site label. The Caisse applies filters on submit, including optional `reversal=active|reversed`. Ledger-only `afterId` and `beforeId` seek older or newer receipts by the organization-scoped database tuple `(recorded_at, id)`. Both directions return descending order. Supply at most one anchor and offset zero. Legacy offset links remain supported. The stream resolves workspace and scope together. The unfiltered first Owner ledger page uses the bounded `private.payment_ledger_first_page` invoker plan under runtime RLS. Filtered pages keep the specialized Drizzle joins. |
| `GET /staff` | Owner-only staff directory. Supports `limit`, `offset`, optional exact `authUserId` UUID, and optional `q` (up to 100 characters after trimming). Optional `excludeOwner=true` leaves the Owner out of the page (the Staff page uses it; the Caisse collector search keeps the default, which includes the Owner). Optional `activeOnly=true` leaves deactivated people out (the announcement people search uses it). `q` searches the first non-empty display name, contact email or UUID, and independently searches the UUID and the collector role words (`Propriétaire` or `Owner` for an owner, `Assistant` for the others). Matches are case-insensitive literal substrings and include deactivated collectors. Filters apply before pagination and `hasMore` counts matching rows. |
| `GET /payments/ledger-stream` | Owner-only Caisse read with the same ledger filters and pagination. Requires `view=ledger`. The private newline-delimited response sends one authorized `workspace` frame, then one `ledger` frame containing the same page as the JSON route. No workspace is sent on an authorization failure. An interrupted stream does not mean an empty page. |
| `GET /payments/summary` | Net cash summary (Today / This Week / This Month in collected site timezone; excludes reversed payments and reports reversal counts/amounts by `reversed_at`). |
| `POST /payments/cash-code` | Create/replace the authenticated staff member's personal cash PIN after fresh same-user password verification (stored as salted scrypt verifier). |
| `PATCH /payments/cash-pin-policy` | Toggle whether the organization requires a personal cash PIN on collection (Owner-only). |
| `GET /members/register-and-collect/receipt` | Read a previously recorded registration receipt with the original `Idempotency-Key`. Limited to the submitting actor, organization, and current registration and site permissions. `unconfirmed` does not prove no write occurred. |
| `POST /payments` | Collect full cash payment with `Idempotency-Key` (and cash PIN when required by organization policy). |
| `POST /payments/:id/reversals` | Reverse a settlement with reason, `Idempotency-Key`, and cash PIN when required (Owner-only). |

### Financial authorization and custom roles

| Operation | Action | Required co-grants |
| --- | --- | --- |
| `GET /membership-periods`, `GET /membership-periods/:id` | `periods.read` | none |
| `GET /membership-periods/:id/checkout` | `periods.read` | `payments.read` for the receipt only |
| `GET /payments`, `GET /payments/:id`, `GET /payments/ledger-stream` | `payments.read` | `periods.read` |
| `GET /payments/summary` | `payments.summary.read` | none |
| `POST /membership-periods` | `periods.generate` | `periods.read`, `memberships.read`, `members.read` |

- Custom roles require both the stored grant and deployment activation in
  `RBAC_CUSTOM_ROLE_ACTIONS` (disabled by default). Missing grants return `403`.
- Legacy Managers receive `403` on `/payments/summary`; custom roles see only
  assigned sites.
- **Cash PIN enforcement:** Controlled by the organization Owner via
  `PATCH /payments/cash-pin-policy`. Five wrong PIN attempts lock checkout for
  15 minutes scoped to the **organization and Auth user** across that
  organization's sites; failed guesses commit their counter before returning
  the error.
- **Calendar & legacy rules:** Money uses base-10 integer strings in MAD minor
  units. Period boundaries anchor on the agreement's original start and
  captured snapshot interval (e.g. `2028-01-31` → `[2028-01-31, 2028-02-29)`,
  `[2028-02-29, 2028-03-31)`). Due date equals `startsOn` (zero grace);
  overdue requires `dueDate < site today`. Once a period exists, plan/date
  edits to that agreement are rejected (custom roles are uniformly refused
  plan/date corrections on memberships with `403`).

## Membership deadlines and renewal

### `GET /membership-deadlines`

Returns `200 { items, hasMore }`.

- **Query:** `view=today|upcoming|overdue|expired` (default `today`), optional
  UUID `siteId`, `limit` (1–100, default 25), `offset` (0–100000, default 0).
- **Authorization:** Owners read organization-wide; Managers read assigned
  sites; custom roles need `memberships.read` + `members.read` (plus
  `periods.read` for `overdue`). Inaccessible `siteId` returns `403`.
- **Item fields:** `membershipId`, nullable `periodId`, `name`, `memberNumber`
  (`GT-` + 6+ digit bigint sequence), nullable `phone`, `site`, nullable `plan`,
  `planId`, `date`, `paymentState` (`paid`, `unpaid`, `overdue`, `exempt`,
  `review`). Plan name and period projections apply independent `plans.read`
  and `periods.read` gates. When a gate is not effective for the actor, the
  query omits that gate's relation and emits `plan = null` or
  `periodId = null` with constant `paymentState = review`; effective gates
  keep the original joins, payment states and tie order.
- **Date rules:** `today`/`upcoming` (tomorrow through +7 days) match
  recorded-active end dates in site timezone; `overdue` matches unsettled
  periods with `dueDate < site today`; `expired` matches manually expired or
  past-end recorded-active agreements unless another recorded-active agreement
  for the same org/site/member ends today or later. Sorted by `date`,
  `membershipId` ascending (descending for `expired`), then `periodId`
  ascending.
- **Database tracing:** `membership_deadline_rows` measures the paginated
  read; `membership_deadline_site` measures the optional site check before
  it. Neither span records filter values or row contents. Keep the site check:
  a missing or inaccessible site is forbidden, but an accessible site can
  have an empty page. Unfiltered reads do not look up a separate site row.
- **Successor index:** A synthetic local PGlite probe (embedded PostgreSQL
  17.5) used `memberships_customer_idx` on the expired paths. An added
  active-only index on organization, site, customer and end date did not
  reduce combined planning and execution time in the measured cases, despite
  fewer shared buffer hits on expired pages. The probe used simplified
  queries and tenant policies. Keep the current indexes until the exact
  GymTrack query under the restricted runtime role shows a measurable gain.

### `GET /membership-deadlines/export`

Owner-only. Accepts `view` and optional `siteId`. Streams `text/csv; charset=utf-8`
with attachment filename, six French display columns (the date column header
matches the requested view: `Fin d'abonnement` for `today`, `upcoming`, and
`expired`, or `Paiement dû le` for `overdue`), UTF-8 BOM, semicolon
delimiters, and formula neutralization (omits `phone`, internal IDs, and
amounts). The API fetches up to 2,000 rows at a time and buffers the encoded
CSV until it verifies the 60,000-row limit. Overflow fails before download starts.

The dashboard cancels an in-progress CSV download when the user leaves the
deadlines page or changes the export filters.

### `GET` and `POST /membership-deadlines/{membershipId}/renewal`

- **`GET`** returns `{ start, defaultStart, contiguousStart, todayStart, isLate, expiredOn, planId, plans }`.
  `start` equals `defaultStart` (site today if late, else day after old end).
  Allowed for Owners, assigned Managers, and custom roles with
  `memberships.create`, `periods.generate`, `memberships.read`, `plans.read`.
- **`POST`** returns `201`. Requires `planId`, `startDate`, inclusive `endDate`,
  and exact two-decimal string `price`, plus optional `collectCash` and `pin`.
  Returns `{ id, periodId }`, or `{ id, periodId, receipt }` when
  `collectCash: true` (requires 16–200 char `Idempotency-Key` and
  `payments.collect` for custom roles). Validates active plan/price, start
  after old end, anniversary end date, and no overlapping non-cancelled
  same-plan agreement under the organization write lock.

## Membership validity

`status` is the recorded manual state; `validity.status` is the effective state
computed on every `GET` from one server instant using the site's current
timezone (`validity: { status, localDate, timezone, evaluatedAt }`). `POST`
(`201`) and `PATCH` (`200`) return recorded fields only; reads never mutate
stored data.

| Recorded status | Site-local date | Effective status |
| --- | --- | --- |
| active | Before start date | `scheduled` (Upcoming) |
| active | Start date through end date inclusive | `active` |
| active | After end date | `expired` |
| expired / suspended / cancelled | Any date | Same recorded status |

- `GET /memberships` accepts `limit`, `offset`, `siteId`, `memberId`, `status`,
  `effectiveStatus`, and `include=relations` (filtering precedes pagination;
  `include=relations` adds nullable `member: { id, firstName, lastName }` and
  `plan: { id, name }`).
- `GET /memberships/{membershipId}` accepts `include=relations`, adding
  `relations.member` and `relations.plan` with `access: granted|denied|missing`
  checked independently.
- Web validates server-returned `localDate`/`status` within one calendar day of
  `evaluatedAt` without recomputing site dates locally.

## Owner site management

Owner-only routes (`Cache-Control: private, no-store`):

| Method | Path | Success |
| --- | --- | --- |
| GET | `/sites` | `200 { items, siteLimit: 2 }` ordered by name then ID (no query params) |
| POST | `/sites` | `201` created site |
| PATCH | `/sites/{siteId}` | `200` updated site |

- Both writes require trimmed nonblank `name` (<=150 chars, no NUL) and
  optional named IANA `timezone` (<=50 chars; defaults to org timezone on
  create, current site timezone on edit).
- Returns `404` for edit ID outside selected org, `409 ORGANIZATION_NOT_ACTIVE`
  on inactive writes, `409 SITE_LIMIT_REACHED` on create at quota (edits stay
  allowed at quota). `owner_save_site` serializes quota checks via the shared
  organization write lock and audits in-transaction.

The Caisse stream sends `application/x-ndjson` with `private, no-store, no-transform`. The credential, Owner, and site checks run before the first frame in the same scoped read transaction. The stream ignores the legacy `X-Gymtrack-Workspace: selected` projection header; the workspace frame is already included. The web renders authorized filters from the first frame and checks the second frame before displaying rows. It does not retry on the legacy endpoint or fetch a second workspace. Deploy the stream-capable API before its web consumer; reverse that order on rollback.

## Sign-in emails

`ResendCredentialMailService.sendCredential` sends the temporary password in French. `recipient` chooses the text, and each caller knows it: `owner` for the first Owner of a gym, `staff` for a staff creation or reissue. A resend uses the same text as the first email.

- Both give the sign-in address, the temporary password, the 72 hours and the duty to change it. The Owner text adds the first site; the staff text names the gym and says to tell its owner when the message is unexpected.
- The Owner text names no contact until #651 chooses one that is read.
- Text and HTML carry the same information. The password is in the body only, never in the subject, a header or a log. A gym name is escaped in HTML and cut at 60 characters in the subject.

## Password recovery by email

Owners, staff and Platform Admins recover a password through two public routes
([contract](password-recovery-api.yaml)). The web screens are `/forgot-password`
and `/reset-password`; each posts to its own `…/submit` relay, so the browser
never calls the API or the provider and never receives a session.

`POST /password-recovery` answers `202` for every address before it looks the
account up. The work after the answer runs under `waitUntil` and is not retried:

| Account | Email |
| --- | --- |
| Active | Reset link |
| Temporary password pending or expired | Notice to ask the gym owner or Gymtrack for a new one, without a link |
| Access revoked everywhere, disabled at the provider, unknown or without Gymtrack access | None |

The link is `<origin of MAIL_LOGIN_URL>/reset-password#<secret>`; the request's
host is never used. The secret is in the URL fragment, the page removes it from
the address bar, and opening the page calls nothing. The provider keeps only the
newest link for an account and accepts it once.

`POST /password-recovery/complete` checks the password rule, spends the secret,
checks the account again, sets the password at the provider, moves the stored
session cut-off of a completed first sign-in and then ends all provider
sessions. The recovery session stays inside the API.

- A refused or unchanged password after the secret was spent says that a new
  link is needed. An unconfirmed provider write or cut-off write answers
  `OUTCOME_UNKNOWN`, never success.
- Moving the cut-off is the only change a completed credential gate accepts from
  its own account: a later `invalid_before`, with every other column unchanged,
  inside a transaction that sets `gymtrack.credential_recovery_self`. Access
  tokens issued before it are refused on their next request.
- Ending the provider sessions also stops their access tokens: the API refuses a
  token whose session no longer exists, with or without a stored cut-off.
- A password reset done directly at the provider does not move the cut-off.
  Both first-password-change routes refuse a session that was not signed in with
  a password (`403 PASSWORD_SIGN_IN_REQUIRED`).

Limits per email, per network address and in total are shared by all API
instances through `private.demo_request_rate_limits` under `password-recovery:`
buckets. Reaching the total limit logs and reports `TOTAL_LIMIT_REACHED`.
Delivery problems are reported as `LINK_NOT_ISSUED`, `MAIL_REJECTED`,
`MAIL_UNKNOWN`, `MAIL_UNAVAILABLE` or `DELIVERY_FAILED`, and completion problems
as `CUTOFF_NOT_MOVED` or `SESSIONS_NOT_ENDED`, all under the error category
`password_recovery`.

The API needs `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`,
`MAIL_FROM` and `MAIL_LOGIN_URL`; without them recovery answers `503`. The
per-address limit sees the visitor only when `DEMO_REQUEST_RELAY_SECRET` matches
in the API and web deployments; otherwise all visitors share the web server's
address. `DEMO_REQUEST_TRUSTED_PROXY_HOPS` applies as it does to demo requests.
Apply the migration, then deploy the API, then the web; reverse the order on
rollback. An API without the migration answers `OUTCOME_UNKNOWN` when it cannot
move a cut-off.

## Staff workspace context and credential recovery

- **`GET /v1/me/context`** separates workspace membership, operational sites
  (`{ id, name, timezone }`), and business authorization. Empty site lists are
  valid; malformed context renders `unavailable`; `/no-sites` handles an active
  Manager with zero operational sites. Recognizes Owners, Managers, and
  rollout-recognized custom roles. The live credential decision and the context
  projection run on the same read-only identity transaction.
- **`POST /session/activity`** (no body) records that the signed-in person is
  using the app and answers `{ idleRemainingMs, absoluteRemainingMs }`. It goes
  through the same gate as any other write, changes only the caller's own
  session, stores at most one time per five minutes and never moves the 8-hour
  limit. An ended session answers `401` `SESSION_INVALIDATED`. No other route
  renews a session ([rules](agents/architecture.md#session-expiry)).
- **`GET /access-check`** with `X-Organization-Id` and no query revalidates a
  kept workspace. After the in-transaction credential gate it runs one
  `access_check` statement, the selected-workspace projection without the
  announcement summary, and returns `{ organizationId, accessFingerprint }`
  with `private, no-store`. It runs no context, scope, widget or financial
  SQL. A revoked or invisible membership is `403`, credential denials keep
  their gate status and timeouts are `503`, under the bounded read budget.
  `accessFingerprint` is a SHA-256 digest of an access model version, the
  actor, the activated custom-role actions, platform eligibility, the visible
  membership count, the organization ID, role, lifecycle, custom role ID and
  effective grants, visible site IDs and the cash PIN policy and enrollment.
  Every selected-workspace projection carries the same value, so a page
  compares its first workspace with a later check. Names and timezones are
  excluded. The API never accepts a fingerprint as input: an unchanged value
  only means display continuity, every operation still authorizes live, and a
  changed value means the page must load a fresh authorized workspace.
  The web dashboard shell calls it through the `checkWorkspaceAccess` server
  action (after confirming the session revision cookie) when a tab hidden for
  at least 60 seconds returns with an unchanged session and a registered
  fingerprint. It masks protected content, keeps one check in flight, and
  restores the existing view without a document reload or widget, context or
  cash read only when the organization and fingerprint match under the same
  session revision. A changed fingerprint, a denial, a reauthentication, a
  session change during the check or a missing fingerprint reloads the route
  through the existing safe path; an outage or offline return stays masked
  with a retry, and repeated `online` events coalesce into one check. A retry
  pressed during a check starts another one only if that check fails.
- Member and membership details, period reads, receipts, payment summaries,
  renewal options, deadline exports and staff directory detail reads evaluate
  credentials before input validation and reuse the same identity transaction
  for authorization and data access. The admin workspace also shares one
  repeatable-read transaction for the gate, eligibility and workspace data.
- Customer scope reads membership, live site assignments and role grants in
  one statement. Ordinary identity reads allow five seconds for acquisition.
  Each API instance admits four identity reads and queues up to 32 more.
  Expired waiters are removed before submission. Late connections cannot start
  identity binding or application work. Read transactions disable PostgreSQL
  JIT locally to avoid compilation costs on complex row security plans.
  Write transactions are unchanged.
- **Selected-workspace projection.** A customer `GET` may send
  `X-Gymtrack-Workspace: selected`. `resolveScope` then reads the scope and the
  workspace in one `customer_workspace` statement, in the same transaction, so
  no extra workspace statement runs. The workspace is returned only when the
  whole read succeeds: a later permission, site or co-grant refusal keeps its
  plain error. The 200 body becomes
  `{ data, workspace }` with response header `X-Gymtrack-Workspace: selected`
  and `Vary: X-Gymtrack-Workspace`. `workspace` is
  `{ user, organization, organizationCount, platformAdmin, accessFingerprint }`, and
  `organization` matches the corresponding `/v1/me/context` entry, including
  the required cash flags. Routes that resolve no scope, or resolve two
  organizations, return the plain body without the header, and callers then
  fall back to `/v1/me/context`. A failed projected read never falls back: a
  cancellation keeps its cancellation, a 4xx keeps its mapped refusal, and a
  timeout, network failure, 5xx or unreadable body returns its mapped
  unavailable result without a second context request. Writes, exports, the NDJSON overview and errors are never
  wrapped. Nothing is cached across requests. `/v1/me/context` stays the
  source for login, discovery, missing or ambiguous selection and switching.
  On the Members list, the live scope query supplies the role, active assignment
  IDs, grants and organization status used to authorize the list.
  The completion query also needs site names and timezones, the custom role
  name, cash flags, platform eligibility and the count across organizations.
  The scope and selected-workspace evaluators share one membership relation;
  the workspace evaluator joins the custom `staff_roles` row once on both role
  ID and organization and resolves its permission keys through that alias,
  keeping the live `visibleMembershipCount` assignment check.
  It rereads membership after the business read; earlier authorization data
  cannot substitute for that fresh snapshot. A synthetic PGlite comparison
  (embedded PostgreSQL 17.5) shared the membership scans inside the completion
  statement while preserving its modeled output. It reduced buffer hits but
  increased execution time for an actor with 256 organizations, and removed
  no round trip. Keep the current SQL until an exact Members list comparison
  under GymTrack's runtime policies demonstrates a net benefit.
  The interactive Caisse collector search discards the workspace, so it uses
  the web requester's `lookup`: one plain `GET /staff` with no projection
  header, no `selected_workspace` statement and no `/v1/me/context` call. The
  API's staff permission check is the only grant decision, and a missing
  session, 401, 403 or a page scoped to another organization fails closed.
- **Dashboard overview delivery.** Sections are queued in order (at most four)
  and written without the transaction waiting on socket backpressure. The
  connection is released once the last section query finishes. A disconnect or
  the eight-second deadline aborts remaining section work and destroys the
  response. Each section keeps its own savepoint and `null` failure state.
- `GET /members` supports a UUID `afterId` for forward paging by creation time
  and ID. The anchor must still match the visible filtered list or the page is
  empty. With an anchor, `offset` is returned for display only.
  The Members list uses `afterId` for Next and plain `offset` for Previous and
  legacy links. On a 20,000-member disposable baseline, `afterId` pages stay
  near 19 ms p95 at any depth while the deepest Previous page costs 73 ms p95
  (14 ms on the first page), so no backward cursor is added.
- Cash summaries group by site, collector and local event day before rolling
  up totals. Reversals use the reversal date even for older payments.
  Historical groups outside all windows still appear with zero totals.
  The read window starts at the earliest day, week or month boundary of the
  visible sites, in each site's timezone. It reads `app.payments` for
  receipts received inside the window, then `app.payment_reversals` once, for
  reversals made inside the window plus every reversal of those receipts
  whatever its date, so a receipt reversed before the window starts is never
  counted as cash. Older payments are read again by primary key only when a
  reversal inside the window names them. Each RLS-protected table reference
  adds its nested policy subplans to planning, and the `app.payment_reversals`
  policy embeds the `app.payments` one, so keep it to one reference. Historical site and collector groups come from a
  skip scan over `payments_summary_collector_groups_idx`, so summary cost follows
  recent activity and the number of groups instead of all payment history.
  The index is partial on `amount_minor > 0`, which the table check makes true
  for every row, and only the skip scan repeats that predicate. Without it the
  planner chose the index for collector-filtered ledger pages and sorted every
  matching row instead of reading `payments_recorded_by_idx` in order. Ledger
  queries must not add that predicate. Measure with `pnpm perf:database`.
  `summaryRows` is the legacy query. Production runs it only as the fallback for
  a site that is not ready in the cash projection. One #214 candidate remains in
  test support:
  - `invoker` (candidate B) is the unchanged `summaryRows` SQL as a static
    `SECURITY INVOKER` PL/pgSQL function with an empty `search_path`, qualified
    objects, `EXECUTE` revoked from `PUBLIC` and granted to `gymtrack_runtime`,
    and the scope's organization and site IDs (no actor ID) as arguments. RLS
    still reads the transaction-local identity. PL/pgSQL may keep the plan for
    the life of a backend, which could remove most of the 70–120 ms planning
    cost on reused connections, but PostgreSQL can still choose custom plans
    and pool turnover discards the cache. It lives only in
    `apps/api/test/performance/cash-summary-invoker-candidate.sql`, installed
    by the parity tests and `pnpm perf:database` into disposable databases. It
    becomes a migration only if it wins.
  Same-snapshot parity tests compare the candidate with `summaryRows` for
  the Owner, an assigned Manager and a site-scoped summary role, plus repeated
  Owner and Manager invoker calls on one pooled connection. `pnpm perf:database`
  reports `summary.owner.rows.<candidate>` and
  `summary.manager.rows.<candidate>`. Plan capture logs top-level statements
  only, so the invoker's inner plan needs `auto_explain.log_nested_statements`.
  Switch the caller only on measured evidence.
- Keep the ledger's page-local lateral collector lookup. A synthetic local
  PGlite probe (embedded PostgreSQL 17.5) compared it with materializing
  distinct organization and collector pairs after pagination. With 26 and 101 rows sharing five
  collectors, PostgreSQL's `Memoize` plan already used five staff lookups
  (21 and 96 cache hits); both shapes had the same number of shared buffer
  hits. The distinct-pair version also saved no staff lookups on
  unique-collector pages. Both returned the same ordered rows in the probe, including missing
  names, revoked fallback and ties. This is planner evidence from synthetic
  rows and a simplified organization policy, not a measurement of the full
  GymTrack ledger or runtime RLS. Before changing the live query, compare the
  exact emitted ledger SQL under the restricted Owner request path, including
  the separate empty-page collector fallback, and require lower total query
  cost without changing receipt or collector output.
- Cash-summary cost, measured locally with the dashboard profiles of
  `pnpm perf:database` (disposable PostgreSQL 17, 2 vCPU, service level only,
  20 warm requests per actor, so p95 is not the maximum). The `summaryRows`
  statement spends 98 to 121 ms planning on every profile, from 4 to 100,000
  payments. Execution grows with the rows read through the
  `payments_staff_select` policy: Owner 7 ms (4 payments), 24 ms (10,000, 20%
  recent), 115 ms (100,000, 10%), 12 ms (100,000, 0.5%) and 412 ms (50,000,
  80%); the site-restricted and summary-only actors 18 to 66 ms, 230 to 260 ms,
  30 ms and 820 to 945 ms. Cash-summary p95 stays below 1 s except for the
  site-restricted actor on `recent_heavy` (1,073 ms); the complete dashboard
  stays below 1.3 s warm with a single request in flight. These are measured
  baseline costs, not an improvement: production code and `summaryRows` are
  unchanged, and no tested SQL shape beat it end to end (seed-row group walk,
  single materialized relation inlined or not, grouped single pass, merged
  window reads; one to three runs per tier).
  With 8 concurrent requests over the pool of 4 on `recent_heavy`, the Owner
  workload completes all 40, while the admission deadline rejects 20 of 40
  restricted, 20 of 40 summary-only, 9 of 40 single-tenant and 1 of 40
  mixed-tenant requests (50 of 200, observed directly as `admission_deadline`
  with later requests on the same pool still correct). The five failures of the
  earlier local ladder were only inferred to be admission failures; these are
  attributed from the captured cause. Hosted statement timeouts during BIND have
  not been reproduced locally, so planner CPU, lock waits and contention remain
  hypotheses for them.
  A disposable-only run that removed the `membership_periods` EXISTS conjunct
  from the policy cut planning and execution by roughly half. That is a
  diagnostic upper bound only: the conjunct also enforces `periods.read`
  visibility, so removing it is not an acceptable optimization.
- Cash-summary rebaseline after the bounded window read, with the same
  dashboard profiles on an 8 vCPU host (PostgreSQL 17, pool of 4, 20 warm
  requests per actor), so absolute numbers are not comparable with the 2 vCPU
  baseline above. The `summaryRows` statement still plans in 69 to 104 ms on
  every profile; Owner execution is 3 ms (4 payments), 13 ms (10,000, 20%
  recent), 62 ms (100,000, 10%), 7 ms (100,000, 0.5%) and 217 ms (50,000, 80%),
  and the site-restricted and summary-only actors 11 and 8, 17 and 14, 45 and
  41, 13 and 10, and 127 and 118 ms. Owner first-section p95 is 45 to 64 ms and
  cash-summary p95 120 to 293 ms; the complete warm dashboard p95 stays below
  400 ms for every actor. The 1 to 8 concurrency ladder completes all 375
  requests of each profile with no admission rejection, and every recovery
  probe after it succeeds. Execution still follows the receipts inside the window, not
  history, so the existing query is kept and no rewrite or index is added.
- The `membership_periods_staff_select` policy now restates the caller's live
  Owner, Manager and `periods.read`/`payments.collect` site-assignment sets as
  uncorrelated `IN` subplans inside a single-row `EXISTS` gate. The gate keeps
  PostgreSQL from flattening the correlated `payments` period lookup into a
  hashed scan of every visible membership period, so selective ledger pages
  keep primary-key probes while full scans stop repeating the nested staff,
  role and assignment policy expansion for each row. Measured locally on
  disposable PostgreSQL 17 with 10,000 payments and 1,000 members as
  `gymtrack_runtime`: an Owner full payment scan moved from 56–57 ms/170,560
  shared buffer hits to 29 ms/90,513, a Manager scan from 114–126 ms/300,646
  to 29–31 ms/90,571, and membership-period scans from 32–85 ms/60,480–165,551
  to 5.8–6.0 ms/446–496; `EXPLAIN` planning time stayed near 13 ms for payments
  and 4 ms for periods. With 50,000 payments and 5,000 members, Owner and
  Manager full payment scans fell from 274/557 ms to 135/141 ms and
  membership-period scans from 151/413 ms to 25/24 ms. Exact visible-row
  parity covers Owner, Manager, custom
  `periods.read`/`payments.collect`/`payments.read`/`payments.summary.read`,
  revoked membership and assignment, suspended, unassigned, platform-only,
  missing and multi-tenant identities. Selective Owner ledger-page p50 stayed
  within noise in same-cluster comparisons (2.7 ms before vs 2.4–2.8 ms after).
  These are local measurements, not a hosted or end-to-end claim.
- **Cash projection.** `GET /dashboard-overview` and `GET /payments/summary`
  read `FinancialReadService.readDashboardCashSummary`, which uses one scoped query
  over `app.dashboard_cash_collectors` and `app.dashboard_cash_daily` (plus the
  readiness marker and current active staff label) when every visible site is
  ready. Daily rows carry exact integer receipt and reversal counts and
  nonnegative numeric minor-unit amounts in each site's local date. Write
  triggers on `app.payments` and `app.payment_reversals` maintain the
  projection atomically for the original collection site and collector:
  receipt insertion adds the net counter on the received local day; a reversal
  removes it from that day and adds only the reversed counters on the reversal
  local day. All changes for one site use a deterministic advisory transaction
  lock, and failed writes roll back the projection. The ready path never scans
  source payment or reversal tables. The same projection statement gates
  `collector_totals` on the readiness aggregate before scanning either
  projection relation, so an unready or missing readiness row executes no
  collector or daily scan loops and still returns the `allReady=false`
  sentinel through the outer `readiness` left join. If any visible site is
  unready (including a missing readiness row), the same request rechecks
  cancellation and remaining deadline before calling the legacy summary once,
  so rollback is a per-site readiness flag and an exhausted or cancelled
  budget does not start another query. Timezone edits
  rebuild that site's buckets from source timestamps; pre-existing sites enter
  the migration unready and are activated through the idempotent rebuild
  procedure in [database-migrations.md](database-migrations.md#dashboard-cash-projection-maintenance).
  `readSummary`, used by tests and `pnpm perf:database`, keeps using the legacy
  query. Projection tables have FORCE RLS, the destructive credential-gate
  policy, SELECT-only grants to `gymtrack_runtime`, and a policy admitting only
  a live Owner or a custom role with `payments.summary.read` at a live site
  assignment. Deadline previews use the two-phase preview query only from the
  dashboard overview; general `GET /membership-deadlines` list routes keep the
  original query. Direct-login entry count/first organization reuse one visible
  membership relation, and scope+workspace reuse one selected membership
  relation.

  **Local evidence (code revision `d9ff2ffe4d08c95025b631c567f1b681939b50bd`).**
  Controlled disposable PostgreSQL 17.11 captures used identical fixture data
  and `GYMTRACK_PERF_ANCHOR=2026-12-19T02:30:00Z` (tiny profile: 4 profile
  payments plus the 7 authorization fixtures = 11 payments, 3 reversals), 100
  warm attempts per permitted performance actor, and 20 concurrency cells at
  levels 1/2/4/8. The follow-up matched harness on `96b7582f` production
  (harness-only commit `7a8ab485c206ab7340c0007ef9b78105c3ae157b`) and the
  candidate (`d9ff2ffe`) both exited 0 with identical dataset facts, clean
  provenance and dashboard/ledger acceptance. The cumulative baseline is the
  earlier capture of original base `323bc5e8fa9646224de7400f890cd811a2c10b31`
  plus harness-only commit `0709533477b5c85f4bb600e51b36ea3e3411965f`.

  | Warm actor (`n=100`, all complete) | Original base wall p50/p95 ms | `96b7582f` wall p50/p95 ms | Candidate wall p50/p95 ms | Cumulative wall speedup | Incremental wall speedup | Candidate cash p50/p95 ms | Cash speedup cumulative / incremental |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | Owner | 403.24 / 422.59 | 214.61 / 253.36 | 210.41 / 227.28 | 1.92× / 1.86× | 1.02× / 1.11× | 38.36 / 41.64 | 5.29× / 1.01× |
  | Site-restricted summary role | 419.17 / 434.20 | 223.63 / 239.03 | 218.45 / 227.04 | 1.92× / 1.91× | 1.02× / 1.05× | 40.90 / 42.49 | 5.37× / 1.02× |
  | Summary-only role | 249.92 / 259.91 | 90.96 / 98.62 | 88.31 / 95.33 | 2.83× / 2.73× | 1.03× / 1.03× | 39.82 / 42.05 | 4.55× / 1.02× |
  | Legacy Manager (deadlines only) | 182.35 / 190.77 | 177.20 / 187.56 | 174.48 / 191.18 | 1.05× / 1.00× | 1.02× / 0.98× | — | — |
  | Second-tenant Owner | 399.63 / 419.30 | 212.34 / 224.69 | 209.32 / 224.27 | 1.91× / 1.87× | 1.01× / 1.00× | 38.11 / 40.65 | 5.31× / 1.01× |

  Foreign-organization denial returned 100/100 expected `403
  organization_denied` outcomes; no unexpected failures, degraded sections,
  digest mismatches or recovery failures were recorded. Owner cold complete
  latency was 500.48 ms at the original base, 441.50 ms at `96b7582f` and
  310.12 ms at the candidate. In the matched follow-up, Owner workspace
  delivery p50 moved 46.57→44.81 ms (`customer_workspace` 44.33→42.49 ms),
  upcoming 55.59→54.77 ms, expired 67.74→67.05 ms, first widget 105.12→102.25
  ms, cash 38.83→38.36 ms and complete p95 253.36→227.28 ms. Direct-login
  `dashboard.entry` single observation per actor was 3.84/3.59/3.22 ms for
  chooser/provisioning/admin with no workspace dispatch. All 375 concurrency attempts were complete or
  expected denial (365 complete, 10 expected denials) with zero failures,
  degraded sections, digest mismatches or recovery failures. Statement counts
  stayed 8/7/3/5/8 for Owner/restricted/summary-only/Manager/second tenant
  with matching section counts. Write-path triggers were unchanged in this
  follow-up; the trigger-level write probe (using its harness connection)
  recorded zero errors and deadlocks with per-site lock-wait samples 0/0/4/20
  at levels 1/2/4/8, while the separate register/collect write-plan
  measurements use the restricted runtime connection. Earlier 20-attempt Owner scale
  checks (10,000 and 100,000 payments) measured complete p50 447.72→235.97 ms
  and 478.44→236.35 ms after the cash projection change.
  Focused disposable measurements of the new SQL paths showed workspace
  p50 Owner 87.12→43.27 ms, restricted-limited 59.94→45.52 ms and Manager
  60.88→44.18 ms; restricted-limited deadline previews fell 74.29→24.69 ms
  upcoming and 86.44→41.23 ms expired (p95 156.30→26.10 and 222.07→44.23 ms;
  plan nodes 608→392 and 786→570). Owner and restricted-full preview plans
  and buffer counts stayed unchanged, and moving `membership_periods` behind
  the page limit was rejected after identical nodes/buffers and no consistent
  timing gain. An 8-worker concurrent preview probe (48 calls, zero failures)
  moved query p50 305.85→180.15 ms and p95 510.54→295.81 ms, wall p50
  755.02→370.85 ms, with pool max in-use 4, waiting max 0 and one opened
  connection. For readiness plans, mixed/all-false/missing Owner projection
  statements ran collector/daily actual loops 2/3 and 143–147 shared hits at
  `96b7582f`; the candidate gate produced 0/0 loops and 42–54 hits (mixed
  54, all-false 42, missing 50) with one legacy fallback, while all-ready and restricted-visible-ready controls kept
  the same loops/hits and never scanned source payment or reversal tables.
  The absolute provisional targets are met locally for complete API median
  (210.41 ms ≤ 391 ms) and p95 (227.28 ms < 800 ms), but the controlled 10×
  target is **not** met: Owner complete median improved 1.92× versus the
  original base and 1.02× versus `96b7582f` (cash 5.29× cumulative). The largest
  remaining measured spans are the sequential deadline reads (upcoming p50
  54.77 ms, expired 67.05 ms), workspace delivery (44.81 ms) and the 38.36 ms
  cash section; reaching 10× still needs different round-trip architecture, not
  another local query rewrite. Local focused Playwright at clean candidate
  `d9ff2ffe` passed 7/7 desktop and 7/7 mobile dashboard
  delayed-cash/login/order/action/refresh/logout/switch and multi-organization
  cashier-switch cases with one overview per organization and zero control
  geometry delta. Desktop marks were click→pending indicator 2.4 ms (≤100 ms),
  click→search ready 381.5 ms (≤500 ms), click→deadlines 644.8 ms,
  click→cash pending 57.2 ms and completion 944.9 ms; mobile marks were
  click→first mutation 13.6 ms, click→search ready/deadlines 378.5 ms,
  click→cash pending 80.9 ms and completion 669.5 ms. With the proxy holding
  the primary organization's cash stream across the switch to the secondary
  cashier organization, releasing it after the secondary loaded produced no
  old-tenant content, retained focus/value and deadline-before-cash order, and
  added no duplicate overview or dashboard document (the test does not
  distinguish late delivery from a browser-aborted old request). Browser timing marks are local loopback
  without synthetic network latency; hosted/DEV acceptance remains unverified
  and is not claimed.
- Existing dashboard cash projections (`app.dashboard_cash_collectors`,
  `app.dashboard_cash_daily`, `app.dashboard_cash_site_state`) remain behind
  the readiness gate: the additive migration seeds inherited sites
  `ready=false`, each site is activated or reconciled idempotently with
  `SELECT private.rebuild_dashboard_cash_site('<organization_id>'::uuid,
  '<site_id>'::uuid)` outside long transactions, and a timezone edit rebuilds
  under the per-site lock while preserving readiness. Rollback sets
  `app.dashboard_cash_site_state.ready = false` for affected sites so the
  ready gate skips collector/daily scans and the dashboard falls back to the
  legacy summary until an explicit rebuild restores readiness; no applied SQL
  is rewritten. See
  [database migrations](database-migrations.md#dashboard-cash-projection-maintenance).
- `payments.summary.read` alone is enough for the dashboard cash summary: the
  second `payments_staff_select` branch grants it through a live
  `site_assignments` row for `collected_site_id`, independent of
  `periods.read`, `payments.read` and `payments.collect`. The benchmark's
  summary-only role proves that no member or period details are returned.
- Morocco has kept UTC+0 since 2026-09-20 (IANA 2026c). Each layer has its own
  copy of the rules: PostgreSQL computes stored cash days and reporting
  boundaries from its tzdata, while Node.js and the browser compute default
  dates and displayed times from theirs.
  [The shared clock table](../scripts/db/morocco-clock.json) of instants and
  expected local times, historical and unaffected zones included, is checked in
  Node.js (`pnpm test:delivery`), PostgreSQL (database acceptance), Chromium
  (browser journeys) and on a hosted database by
  [`verify-api-runtime.mjs`](production/rollout.md#clock-data-checks). Sites keep
  the zone name; never replace it with a fixed offset.
- The web server formats receipt times, so the receipt, its copied text and the
  Caisse agree even on a device with old time zone data. Collect, reverse, renew
  and register confirmations use the zone of the site their response names. A
  checkout reload uses the period's site zone, because its linked receipt names
  no collection site. Every current payment writer records the period's site as
  the collection site; a writer that differs must add it to that response. The
  browser formats the time only when the server has no usable zone.
- Cash receipts get their `id` from the API and are inserted without
  `RETURNING`, which would add the `app.payments` SELECT policies to the
  insert. The response uses the transaction time of the created period, which
  equals the defaulted `received_at` and `recorded_at`. The `app.payments` and
  `app.period_settlements` INSERT policies call `private.can_insert_payment`
  and `private.can_insert_period_settlement`, SECURITY DEFINER helpers that
  restate the policy predicates, so planning an insert no longer expands the
  joined tables' SELECT policies. The restrictive credential-gate policy still
  applies to both tables directly, and both helpers return false under a
  blocked gate.
- Customer-domain writes check the live credential gate inside their single
  write transaction before input validation, organization locking and permission checks. Cash PIN setup
  uses two: an authorized pre-read, then external password verification and
  hashing outside any transaction, then a freshly authorized write.
- Registration receipt GET uses the fixed database operation
  `registration_receipt_lookup`, after credential and organization checks. It
  includes the actor-scoped registration query and, only after current site
  permissions pass, the receipt query: one lookup statement when the
  registration record is missing and two when a matching record passes current
  site permissions and is assembled, excluding shared identity and scope setup.
  An existing paid registration without a payment returns `unconfirmed` after
  the second query. The span records no idempotency keys or receipt fields.
  Registration writes and POST replay are unchanged. Keep the two reads
  separate unless a combined query proves equivalent current-site authorization
  before selecting receipt fields and improves measured latency.
- Registration and renewal build a new receipt from rows returned by the
  write transaction. Idempotent retries read the existing scoped result
  without collecting cash again. The browser records `gymtrack.registration.receipt`
  from registration submission (or retry) through rendering the receipt.
  The API span `organization_mutex` includes the advisory lock round trip
  and any contention. Compare it with the full write before changing lock scope.
- Register-and-collect reads the site, plan, cash PIN policy and the same-key
  replay record in one selection shared by the PIN gate and the write; only
  when that selection finds no site and plan does a separate
  `idempotency_replay` lookup keep a replay answerable. The replay decision is
  evaluated after the PIN check and under the organization mutex. The
  membership command record and audit row are written in the same statement as
  the period's record, so a paid registration runs member, membership, period
  (insert plus records), payment and settlement writes: 10 traced application
  statements without the PIN gate, 11 with it and 8 for a free plan, down from
  12, 13 and 10; the 5 to 7 exchange target is not reached. Payment and
  settlement stay separate statements because their triggers and insert policy
  must see the rows written before them. Grouping the post-PIN writes in one
  `SECURITY INVOKER` function (a migration) and profiling the two period
  insert statements remain open. A
  same-key replay rereads only the stored result. The earlier disposable
  PostgreSQL 17 profile (paid with PIN 95/101 ms, without PIN 55/58 ms, free
  52/55 ms p50/p95) predates this change and has not been re-measured.
  Locally, `gymtrack.registration.receipt` measured 158/178 ms p50/p95 over
  20 paid registrations; this is not hosted evidence.
- **`GET /dashboard-overview`** requires `X-Organization-Id` unless the only
  query parameter is `entry=login`, which must be sent without the header;
  any other query, a repeated or unknown entry value, or the header together
  with `entry=login` is `400`. It evaluates the live credential gate before resolving customer
  scope in the same read-only transaction. It returns up to six upcoming, six
  expired and six overdue deadlines and the existing cash summary. The API
  flushes each section as one NDJSON line: upcoming, expired, overdue, then the
  cash summary. The final write runs after the transaction releases its connection.
  Each section requires the permissions of its standalone route.
  Unauthorized sections are omitted. A failed query produces a null section
  if the stream can continue. The API allows up to 2 seconds to acquire the
  transaction and applies transaction-local statement and lock timeouts of 5
  and 2 seconds. One monotonic deadline starts at controller entry: the
  8-second request budget covers admission, acquisition, identity binding,
  the credential gate, scope resolution, sections, streaming and commit.
  The transaction statement timeout is recomputed at binding as the smaller of
  5 seconds and the time left before a 1-second cleanup reserve (a request
  already past it does no database work), and inside its savepoint each
  section caps its statements at 2 seconds per deadline list and 5 seconds for
  the cash summary, again never past the cleanup reserve, and never 0. A
  slow deadline list therefore cannot consume the cash summary's time and the
  connection is not held past the request budget. A section that would start
  with no budget left is null without opening a savepoint. The reserve covers
  rollback to savepoint, the read-completion check, commit and the final write:
  locally they finish within 14 ms under 8 concurrent requests, while hosted
  traces put about 65 ms on each round trip (three statements of identity
  binding, gate and scope took about 200 ms), so four round trips fit with
  margin. Section entry sets the timeout only if the effective value in the
  enclosing transaction is unknown or differs from the section's target. The
  identity binding keeps 5 seconds so scope and workspace reads are not cut at
  the deadline-list ceiling. For an Owner or Manager the `customer_workspace`
  statement also sets the 2-second limit for the deadline lists, and the Owner
  cash section sets its 5-second limit in the staff-admin scope binding, so a
  healthy Owner dashboard runs six statements and no separate timeout update
  (a direct login adds `dashboard_entry`). The binding carries the limit only
  when the limit in force is known and lower. A separate
  `SET LOCAL statement_timeout` remains for custom roles, for less remaining
  budget and after a failed section. The deadline lists run as two statements in
  one savepoint. The upcoming list streams as soon as it is read. Expired and
  overdue then share one statement (`readLatePreviewPages`), so the overdue list
  adds no statement and no round trip, but the expired list waits for it. If the
  shared statement fails, the upcoming list stays delivered and expired and
  overdue are each read again in their own savepoint. A role without the
  effective `periods.read` action runs the expired statement alone and receives
  no `overdue` line. The overdue page follows the rule and order of
  `view=overdue`: it joins the unpaid due periods of the visible sites with the
  organization's settlements as sets and keeps seven rows before it reads any
  member, so its cost grows with the number of billing periods. The pipelined and
  paired `UNION ALL` alternatives measured for #215 were never the production
  default and are removed. The cash summary keeps its own savepoint. A successful section can
  pass its setting to the next one; after a section fails, the next section
  sets its own timeout. PostgreSQL applies
  `statement_timeout` to each statement separately, so the remaining budget is
  recomputed before scope resolution and, for the Owner, after
  staff-admin scope binding and before the cash-summary rows; another
  `SET LOCAL statement_timeout` is sent only when that recomputed value is lower than the one
  in force. An unready cash projection also rechecks cancellation and the
  remaining budget before its legacy summary fallback. The API checks the
  deadline after each timeout update and after
  identity binding, before starting the next business query. At expiry or
  cancellation, the API stops scheduling sections and lets in-flight SQL settle
  before releasing the transaction. The 8-second request budget also bounds
  drain waits. If the deadline expires after
  headers, the API terminates the stream.
  Gate denials retain their 401 or 403 code and a gate lookup failure returns
  `503 CREDENTIAL_STATUS_UNAVAILABLE`.
  One `customer_workspace` statement resolves live scope and the stream's
  first line, `{ workspace }`, together: it selects the exact `customer_scope`
  columns and membership predicate plus the selected-workspace projection
  (including `announcementSummary`) that a workspace-wrapped read returns, so
  both come from one snapshot before any section, and the scope and workspace
  evaluators stay separate. A scope without a workspace is refused with 403
  before headers. Workspace-wrapped reads use the same statement, and
  scope-only reads keep `customer_scope`.
  With `entry=login`, one `dashboard_entry` statement after the gate reads
  platform eligibility, the visible membership count and the first visible
  membership under the `/v1/me/context` recognition rules. Exactly one
  membership that is not an Owner's provisioning organization continues as if
  its ID had been sent, through live scope, the workspace line and the
  permitted sections. Every other state streams one `{ route }` line and runs
  no scope, workspace or section query: `start` for a platform administrator
  with gyms or a provisioning Owner (`/start` keeps the onboarding and
  first-site decisions), `admin` for a platform administrator without gyms,
  `choose` for several memberships and `no-access` for none. Credential
  denials keep their gate status. Nothing opens a second connection. Pending
  invitations are browser-only, so the web keeps its invitation gate before
  rendering protected data from this mode.
  The web's `/dashboard?entry=login` (password login with no pending
  invitation and no `organization` query) opens only this mode: no
  `GET /v1/me/context` and, with an `announcementSummary` in the frame, no
  initial `GET /announcements/count`. It accepts a workspace line only for the
  signed-in user with exactly one organization and no platform-administrator
  role, maps a `{ route }` line through a fixed allowlist (`start` to `/start`,
  `admin` to `/admin`, `choose` to `/select-organization`, `no-access` to
  `/no-access`) and streams the permitted widgets in the first render behind
  the invitation gate: the widget sections are rendered in the server payload
  behind the client pending-invitation gate, so nothing is shown until the
  invitation check resolves, and the API has already authorized the session for
  that organization. The `start` entry route (a provisioning Owner, or a
  platform administrator with organizations) goes to `/start`, which keeps the
  onboarding, first-site and workspace-choice decisions. Once the gate passes, the browser replaces the entry
  address with `/dashboard?organization=<verified id>` through the router's
  `history.replaceState`, so a hard reload keeps the selection without a
  second navigation. An outage makes no context retry and reads credential
  onboarding once, which keeps the session, credential and first-site redirects
  and shows the unavailable state behind the invitation gate only when
  onboarding was verified; a refusal or an unusable frame falls back to the
  context bootstrap, which keeps the same redirects.
  A bare `/dashboard` (no `entry` and no `organization` query) also opens this
  mode. A workspace line renders directly, so a user with one gym makes one API
  request. A `{ route }` line or a refusal goes to the context bootstrap, which
  picks the destination it always picked (`/select-organization`, `/no-access`,
  `/onboarding/first-site`, `/start` or `/login`), so those users make one more
  request than before. An outage renders the service-unavailable screen without
  a context read, as it does for a scoped address.
  For a scoped `/dashboard?organization=<uuid>` the page opens only this
  stream and renders from that frame unless it is an Owner's provisioning
  organization, so the scoped Dashboard needs no `GET /v1/me/context` or
  initial `GET /announcements/count`, for one or several organizations: the
  API has already checked membership of the requested organization. An outage
  (timeout, 5xx, network failure or a stream that ends before any frame)
  renders the Dashboard service-unavailable screen directly without starting a
  sequential `GET /v1/me/context`, so a database stall is not paid twice. Any
  other result (provisioning, a 401 or 403 refusal, or an older API without a
  valid frame) falls back to the context bootstrap, which keeps its `/no-access`,
  `/start`, session-reauthentication, first-site and organization-selection
  routing, reuses the open stream and its announcement summary when the
  identity and organization match, and starts its context read only after the
  first frame. This supersedes the earlier decision to keep
  context and overview concurrent (local context p95 37 ms against 253 ms for
  the overview): hosted DEV traces put about 43 ms on each statement, so the
  separate context request (three statements plus transaction round trips) and
  bell count cost more than the one workspace statement added to the stream.
- **Bounded reads** (`GET /payments`, `GET /payments/{id}`, `GET /payments/summary`, `GET /payments/ledger-stream`, the `GET /membership-periods` routes, `GET /members`, `GET /members/{id}`, `GET /members/register-and-collect/receipt`, `GET /memberships`, `GET /memberships/{id}`, `GET /membership-plans`, `GET /membership-plans/{id}`, `GET /membership-deadlines`, `GET /membership-deadlines/export`, `GET /membership-deadlines/{id}/renewal`, `GET /announcements/history`, `GET /announcements/recipients`, `GET /announcements/{id}/readers`, `GET /sites`, `GET /staff`, `GET /staff/{id}`, the `GET /staff-roles` routes, `GET /access-check`, `GET /v1/me/context`) reuse the dashboard budget through
  `boundedRead` in `src/database/read-budget.ts`. The controller starts one
  monotonic 8-second budget with a 1-second cleanup reserve and passes it, with
  a client-disconnect signal, through admission, acquisition, identity binding,
  the credential gate, scope resolution and the business query: 2 seconds at
  most to acquire, transaction-local statement and lock timeouts of at most 5
  and 2 seconds, never past the reserve and never 0. A request already past its
  useful budget acquires no slot. After the gate and immediately before the
  business query (for the Owner, after staff-admin scope binding) the remaining
  time is recomputed; a `SET LOCAL statement_timeout` is sent only when it is lower than the
  timeout in force, so a healthy request adds no statement, and the budget is
  checked again after that round trip, so no business SQL starts once the
  budget is gone or the client has disconnected. In-flight SQL is bounded by the
  statement timeout and settles before the connection is reused. Public errors
  keep the existing mapping: a failure before the gate decision stays
  `503 CREDENTIAL_STATUS_UNAVAILABLE` and later failures use the customer
  database classification, which `GET /v1/me/context` now shares through
  `CustomerDomainExceptionFilter`: a statement timeout (`57014` with the
  statement-timeout message, never a user cancellation), lock timeout,
  connect timeout or exhausted read budget returns
  `503 SERVICE_UNAVAILABLE` with `Cache-Control: private, no-store` instead of
  an unhandled 500. Every web caller uses the 10-second server API
  timeout, so the API budget ends first. `GET /membership-deadlines/export` is
  the exception: it takes a 60-second budget with statement timeouts of at most
  30 seconds, inside the web download's 120-second limit. It, the payments
  ledger view, the payment summary and the dashboard overview wait in the heavy
  read lane, which admits two at a time per API instance. Writes keep their own policy (statement
  timeout 10 seconds, lock timeout 3 seconds); the pool size is unchanged.
- **`POST /v1/me/password-change`** and **`POST /v1/me/password-change/resume`** return
  `201 { changed: true, sessionValidAfter: <unix_seconds> }` where `sessionValidAfter`
  is the persisted `invalid_before` cutoff second (`Math.floor(invalidBefore / 1000)`)
  returned from the same `UPDATE ... RETURNING` statement (zero extra SQL). `resume` takes `{}` and Verifies the provider receipt for the principal,
  matches generation/operation/mutation against the Owner or staff anchor, and
  atomically completes the gate, sets the cutoff, clears the marker, and audits
  without issuing a second provider password write.

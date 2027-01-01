# Member API notes

Request and response shapes:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).
Photos: [profile photos](profile-photos.md).

## Member search

`GET /members` searches by name and phone prefix, and by an exact displayed member
number. The organization and site scope still applies.

### Names

The saved name never changes. PostgreSQL calculates two search forms in stored
generated columns of `app.customers`, so an edited name is searchable at once.

| Column | Function | Form of `Fatima-Zahra El Alami` |
|---|---|---|
| `search_words` | `private.search_words` | `fatima zahra el alami` |
| `search_key` | `private.search_key`, applied to the words | `fatimazahraelalami` |

- **Words:** lower case, without accents, Arabic short vowels, tatweel, apostrophes
  or invisible characters. Hyphens, dots and any spaces become one space. Every other
  character stays, so `%` and `_` are plain text.
- **Key:** repeated letters become one, a listed variant becomes its usual spelling,
  `el`, `al`, `ben`, `bent` and `ait` join the next word, then spaces are removed.
  A key of one letter matches nothing. The only variant list is in `private.search_key`
  (migration `20261228014000`). Extend it in a new migration that also recalculates
  `search_key`, because stored values do not follow a changed function.
- Each column holds first name first and last name first, each after a newline. A
  term matches when its form starts one of them. A term with an empty form, such as
  `-`, matches no name.
- Matches by phone, code or words come first, then matches by key only. Each group is
  ordered by creation time and ID, newest first.
- A term without a letter, or of one character, compares words, phone and code, without
  variants or a rank.
  A term of one character returns the first page only: `hasMore` is `false`, and a later
  page is empty.
- `Fatima` / `Fatma`, `Amina` / `Amine` and `Ibrahim` / `Brahim` are different names
  on purpose. `Benyoucef` does not find `Ben Youssef`: variants are whole words.
- Spaces do not count in the key, so `Karima` also lists `Karim Alaoui`, after every
  Karima.

The columns are not in the Drizzle table and never in a response. The runtime role
cannot write them. The [duplicate warning](#possible-duplicates) reuses these functions
and columns. Import must do the same instead of a second comparison.

There is no search index: `strpos` runs on the rows of one gym after row security.
Measure before you add one.

### Phone and code

Phone search uses the same rule as saving (`customer-domain/validation/phone.ts`),
so `0612345678`, `06.12.34.56.78` and `612345678` all find `+212612345678`. A term
of 4 to 15 digits also finds every visible member whose phone ends with these
digits. A term of 3 to 9 digits that does not start with `0` also finds the member
with exactly that short code. All of this runs in the one existing list statement.
A term with a letter skips the phone comparison, because saved phones hold only `+` and
digits. This pays for the calculation of the name forms.

### Search panel

`GET /members?include=search&q=…` serves the [header search](../UI-UX.md#member-search). `q` is
required. It matches the same members in another order: short code, old number, full phone, part
of a phone, exact names, then variants. Each item adds `matchReason` (`code`, `phone` or `name`)
and, with the same rights, the [membership summary](memberships.md#membership-summary). All of it
runs in the one list statement.

## Coverage filter

`GET /members?coverage=none` lists only members with no membership whose status is
not `cancelled`. It combines with `q`, `siteId`, `status` and `archived`. The
predicate is one `NOT EXISTS` check on `app.memberships` and adds no statement.
A caller who may not read membership summaries answers `403`, like other refused
filters. The Web hides the filter without that right.

## Bulk coverage

An Owner of an active gym gives one active plan and one end date to up to 500
members. The preview and the save read the same coverage rule as the
[import](memberships.md#bulk-coverage). See [bulk coverage](memberships.md#bulk-coverage).

## Member code and member number

Every member response (list, detail, create, update and registration), receipt and
Échéances row carries two values. Both come from the member row already read, so they
add no statement.

- `memberCode` is the short code that staff use, sent as a string such as `"124"`. It
  is unique inside one organization, across its sites, and starts at `100`.
- `memberNumber` is the old reference in the `GT-000123` form, unique across all gyms.
  `contracts/member-number.ts` owns this form. Keep it: the web app in production
  requires it, and staff can still search it.

Only the database gives a code. The trigger `customers_assign_member_code` takes the
next value from `private.member_code_counters` in the insert transaction and replaces
any submitted value. The runtime role cannot write a code or reach the counter. A code
never changes and is never given to another member, even after a deletion.

A registration adds one counter upsert inside the insert trigger and no API statement;
the counter row stays locked until commit, so registrations of one gym run one after
the other.

Migration `20261227230805` must be applied before the API that reads the column.
The same rule applies to `20261228014000` and the [name search](#names).

## Possible duplicates

`POST /members` and `POST /members/register-and-collect` accept
`confirmedDuplicateIds`, 0 to 5 member ids. Its presence asks for the check, so an older
client keeps its behaviour. `apps/api/src/members/possible-duplicates.ts` owns the query,
the decision and the history line. Every new way to register must use it.

- **Match:** same saved phone, or same full `search_key` in either order, at any member
  status and at every site the person may see. At most five, same phone first, then the
  newest.
- **Answer:** `200` with `possibleDuplicates` when a match is not in the confirmed ids,
  and nothing is written. `201` when the member is created. A warning never blocks: the
  same request with the ids shown creates the member.
- **Fields:** `membershipEndDate` is the last end date of the memberships that are not
  cancelled. The key is absent when the person may not read memberships. The answer never
  has a phone, email, plan or amount. `archived` marks a member in the [archives](#archive-and-return).
- **Another site:** a match the person cannot open changes nothing in the answer, the
  status, the statements or the history, even when its id is sent as confirmed.
- **Cash code:** the warning comes first. The code is not read or counted.
- **History:** a creation with at least one visible confirmed id writes one
  `member.duplicate_confirmed` line with the codes, in the same transaction.
- **Two people at once:** the organization lock runs saves one after the other, so the
  second one sees the member of the first.

`POST /members` also accepts an `Idempotency-Key`. The same key and member data return the
member already created, without a new check or line. Other data is a conflict.
`confirmedDuplicateIds` is never part of this comparison, in either route.

| Statements added | `POST /members` | Register and collect |
| --- | --- | --- |
| Check and previous request | 1, only with the field or a key | 0, one more column of the selection |
| Record the key | 1, only with a key | 0 |
| History, after a confirmation | 1 | 1 |

## Move to another site

`POST /members/:memberId/site` moves a member inside one gym. The member keeps the code,
memberships, periods, dates, prices, payments, receipts and photo.

- **Who:** the Owner, or a custom role with `members.move` and `members.read` at both
  sites. No role has `members.move` by default. A legacy Manager is always refused.
- **How:** `private.move_member_site` checks every right again under the organization lock,
  changes `app.customers.site_id` and adds one row to `app.member_site_moves`. The foreign
  keys of memberships and periods follow with `ON UPDATE CASCADE`. The runtime role cannot
  change a site in any other way.
- **Order:** moves of one member are ordered by `id`, never by time.
- **Site on a past day:** `from_site_id` of the first move after the end of that day in the
  gym's timezone, or the current site when no move came later.
- **Cash:** received cash stays at the site that collected it. An unpaid period moves, so the
  new site collects it. See [receipts after a move](payments.md#receipts-after-a-move).
- **Old site:** its team no longer sees the member. Collect, renew, edit and message check
  answer `404`, write nothing and give no phone.
- **Old page:** the body carries `fromSiteId`. If the member is already elsewhere, the answer
  is `409`, or `404` when the caller cannot see the current site.
- **Retry:** the same key returns the member as it is now and never moves twice.
- **History:** one `member.site_moved` line with both sites and the optional reason.

A move runs at most 7 statements in one transaction. Migration `20261228024000` must be
applied before the API that uses it.

## Archive and return

`POST /members/:memberId/archive` takes a member out of the daily lists.
`POST /members/:memberId/return` brings the same member back. Neither one deletes, collects,
cancels or creates anything else.

- **Who:** the Owner, or a custom role with `members.archive` and `members.read` at the
  member's site. No role has `members.archive` by default. A legacy Manager is always refused.
  A deployment that lists its actions in `RBAC_CUSTOM_ROLE_ACTIONS` must add `members.archive`.
- **How:** `private.set_member_archived` checks every right again under the organization lock,
  changes `app.customers.archived_at` and adds one row to `app.member_archive_events`, which
  is append-only. The runtime role cannot change either one in another way.
- **State:** `archivedAt` is separate from `status`, which keeps its value.
- **Lists:** an archived member is absent from `GET /members` and its search, from
  `GET /memberships` without `memberId`, from every deadline view, preview, export and
  reminder list, and from the Dashboard. `GET /members?archived=true` lists and searches
  only the archives. Reads by id still answer. `GET /membership-periods` and the payment
  lists are records, not daily lists, and stay complete.
- **Running membership:** the archive answers `409 MEMBERSHIP_STILL_RUNNING` until the body
  has `confirmsRunningMembership: true`. A membership runs when it is active and its last day
  is today or later at its site, whether it is paid or not.
- **While archived:** an unpaid period can be collected, and the member stays archived. A
  new membership, a renewal, a settlement and a new period answer `409 MEMBER_ARCHIVED`. A
  reminder check answers `404`. Edit and move still work.
- **Return:** an unpaid period is again in the collection lists, once, with its first dates.
- **Possible duplicates:** the warning still shows an archived member, with `archived: true`.
- **Retry:** the same key returns the member as it is now and never archives twice.
- **History:** one `member.archived` or `member.returned` line for each change. Every event keeps
  its date, its author and its origin, `manual` or `automatic`.

An archive runs at most 8 statements in one transaction. Migration `20261228131059` must be
applied before the API that uses it.

## Confirmed reminders

Staff can [confirm a WhatsApp reminder](memberships.md#confirmed-reminders). Two reads show
it, and both need `members.read` and `memberships.read`.

- `GET /members/:memberId/last-reminder?kind=` returns `{ lastReminder }`: the newest one of
  this kind in the last 24 hours, or `null`. `overdue` also needs `periods.read`. The rule is
  for the member, not for one period, and uses the database clock. It adds 1 business
  statement (`member_last_reminder`).
- `GET /members/:memberId?include=reminders` adds `reminders`: at most 5, of any age, newest
  first. It is `null` without `memberships.read`, and leaves out `overdue` lines without
  `periods.read`. It adds 1 statement (`member_recent_reminders`) to the same transaction.
  Without `include` the answer and its cost do not change. Any other query field is a `400`.
  `include=profile` adds the reminders and the [membership summary](memberships.md#membership-summary).

## Paging

`GET /members` supports a UUID `afterId` for forward paging by creation time and
ID. A name search keeps its own order across pages: exact matches, then variants.
The anchor must still match the visible filtered list, or the page is empty.
With an anchor, `offset` is returned for display only. The Members list uses
`afterId` for Next and plain `offset` for Previous and older links. No backward
cursor is needed until a measurement shows one.

## Register and collect

`POST /members/register-and-collect` creates the member, the membership, its first
period and the cash settlement in one transaction. With `payment: "later"` it writes no
settlement and `receipt` is null ([rules](memberships.md#paid-or-not-paid)).

- The site, plan, cash PIN policy and same-key replay record are read in one
  selection shared by the PIN gate and the write. Only when it finds no site and
  plan does a separate `idempotency_replay` lookup keep a replay answerable.
- The replay decision runs after the PIN check and under the organization mutex.
  A same-key replay rereads the stored result and never collects cash again.
- The membership command record and audit row are written in the same statement as
  the period's record. A paid registration runs 10 traced application statements
  without the PIN gate, 11 with it, and 8 for a free plan.
- Payment and settlement stay separate statements, because their triggers and
  insert policy must see the rows written before them.
- A new receipt is built from the rows the write returned. See
  [receipts](payments.md#receipts).

### Recover a registration receipt

`GET /members/register-and-collect/receipt` reads a recorded registration with the
original `Idempotency-Key`. It is limited to the submitting actor, the organization
and the current registration and site permissions.

- `unconfirmed` does not prove that no write occurred. An existing paid
  registration without a payment, or one recorded as not paid, also returns `unconfirmed`.
  Sending the same registration again with the same key returns the stored result.
- A recorded registration at a site the actor cannot see is a `404`, never `unconfirmed`:
  the member moved, or the actor lost the site. It says only that the actor's own key was
  recorded. The key of another person stays `unconfirmed`.
- `POST /members/register-and-collect` with that key answers the same `404` when the member
  moved, and never registers or collects again.
- The `registration_receipt_lookup` operation runs after the credential and
  organization checks: one statement when the registration record is missing, two
  when it matches and current site permissions pass. Its span records no
  idempotency key or receipt field.
- Keep the two reads separate unless one query proves the same current-site
  authorization before it selects receipt fields, and is measurably faster.

### Automatic archive (#804)

Automatic archive is off unless `AUTO_ARCHIVE_ENABLED` is exactly `true`. While
off, no extra statement runs, no requeue hook is sent, `GET /members` has no
`autoArchive` marker, and the owner routes and the job route answer `404`
before any archive SQL or archive connection.

Owner routes (all require `X-Organization-Id`, `Cache-Control: private, no-store`
and the Owner role; a suspended gym keeps the reads and answers `409`
`ORGANIZATION_NOT_ACTIVE` on Garder):

- `GET /members/auto-archive/upcoming?limit=25&after=<cursor>` lists members
  with a valid current notice that are still eligible to be archived, ordered
  by `archiveOn` then `memberId`. `limit` is 1 to 50 (default 25), `after` is
  the opaque `nextCursor` text of at most 200 characters, and `total` counts
  the same set.
- `GET /members/auto-archive/archived?limit=25&after=<cursor>&date=YYYY-MM-DD`
  lists `app.member_archive_events` rows with origin `automatic`, newest first.
  `date` limits the result to one `Africa/Casablanca` day. Each item says
  whether the member is still archived.
- `POST /members/:memberId/auto-archive/keep` takes `{}` and returns
  `{ memberId, keptUntil }`, where `keptUntil` is today plus six calendar months
  in Casablanca. A second call the same day returns the same answer and writes
  nothing. A member no longer in the upcoming list answers `409`
  `BUSINESS_CONFLICT`; an unknown or other-gym member answers `404`.

`GET /members` adds `autoArchive: true` for an Owner only while the feature is
on. It adds no statement.

The worker is `GET /internal/jobs/member-auto-archive`, called only with the
configured `Authorization: Bearer <CRON_SECRET>` and no JWT. `CRON_SECRET` must
be at least 16 non-whitespace characters. It opens one dedicated
`gymtrack_archive` transaction-pool connection from `ARCHIVE_DATABASE_URL` per
authorized run and never touches `DatabaseService`. There is no cron entry in
`apps/api/vercel.json` or `apps/api/bundle.mjs`; the route answers
`{ outcome: "drained" | "pending" | "busy" }`. A failed run answers `500`; a
deadlock or lock failure (`40P01`, `55P03`) is retried once. Each run writes one
JSON `member_auto_archive_run` console line with `outcome`, `batches`,
`noticed`, `archived`, `deferred`, `durationMs` and `gapHours`. It reports a
`failed`, `backlog` or `missed` alert once at most to active platform admins
through `private.platform_notifications`; `missed` means the previous batch is
older than 30 hours.

Each batch takes the nonblocking transaction advisory lock of its gym, handles
at most 25 candidates and claims or renews the single 90-second lease in
`private.member_auto_archive_lease` using the database clock. A locked gym or
customer is deferred for 10 minutes. The two business statements per batch are
`private.claim_member_auto_archive_batch` and
`private.apply_member_auto_archive_batch`; decisions are always taken live in
`archive-decision.ts` under the locks. New members are found by the persistent
`member_number` cursor and the cursor stops at the first row younger than one
hour.

The anchor is the latest of registration, the last inclusive day of
non-cancelled coverage (including future, unpaid and free coverage), the last
return, **Garder**, and the last payment recorded after the current notice. The
notice date is `anchor + 6 months - 8 days` in `Africa/Casablanca`; the effective
archive date is `max(anchor + 6 months, notice date + 8 days)` and a member is
archived only once today reaches it and 168 hours have passed since
`notice_delivered_at`. Renewal, payment, return, **Garder** or suspension voids
the notice; reactivation clears notices and starts a fresh one. A 3-day gap
between batches keeps a notice and a 6-day gap starts a new epoch and voids it.

Requeue hooks write one `private.requeue_member_auto_archive` statement in the
same transaction only while the flag is on: a cancelled unpaid membership, a
membership edit moving the end date earlier or changing status, a closure undo
with restored members, and **Réactiver** when it changes the member. Writes that
only move the date later need no queue statement.

Owners receive `app.staff_notifications` rows keyed
`member_auto_archive.notice:<date>` and
`member_auto_archive.summary:<date>`, linked to the automatic archive page.
History adds `member.auto_archived` (actor `null`, metadata `{}`) and
`member.auto_archive_kept` (actor the owner, metadata `{ keptUntil }`). Archive
events keep origin `automatic`, and automatic archive never changes a
membership, period or payment.

Migration `20261229160000` adds the worker functions, role, triggers and owner
support on top of the storage from `20261229102208`. Do not enable the flag or
schedule the route until the deployment has applied it.

For activation, checks, monitoring, recovery and rollback, see [automatic member archive operations](../production/member-auto-archive.md).


## Paid insurance periods

Migration `20261231053000_member_insurance_periods.sql` is additive. A period belongs to one member and one actual positive insurance payment line; an exclusion constraint prevents overlapping non-cancelled periods, including lifetime coverage. The payment reversal trigger marks just the period for the cancelled payment and retains its dates. No runtime insertion is granted in this issue; collection is #832. The date helper calculates 12-month or calendar-year dates using the membership start or standalone payment day, advances from a valid prior end, and handles February 29 explicitly.

`GET /members?include=search` returns insurance status in the existing bounded result. While insurance is off, a member without any insurance record has no `insuranceSummary` and no `insuranceHistory`, so a gym that does not sell insurance sees nothing. While it is on, that member reads `unpaid` for every role that can read members. `status` describes today only; `nextStartsOn` is the first day of a paid insurance that starts later. `GET /members/{memberId}?include=profile` adds insurance status plus up to 20 history records, ordered by start and ID, with `insuranceAfterId` for the next page. The current member site controls access even when the member moves; a role with member read access sees dates and status, while only the owner sees monetary values and payment identifiers. Past payment terms are immutable. `assurances.csv` in the owner export contains amount, net, dates and linked line including cancelled periods. No polling or recurring job.

`GET /members?insurance=due&include=membership-summary` filters scoped active, non-archived members in enabled gyms to members who are not insured on the 30th day from today (site-local), so a member who already paid the next period is not listed. Results retain existing pagination and add `insuranceSummary` without an extra HTTP call. `GET /members?include=membership-summary` adds `insuranceEnabled: true` while insurance is on, and the profile adds `insuranceDue: true` under the same 30-day rule; the web shows the filter and the standalone collection only then. The filter has a French, Darija and English manual WhatsApp preview; opening it never sends an automatic message.

### Member answers and departures (#845)

`GET /member-answers/{memberId}` returns the site's answer history, newest
first, with bounded pagination. `POST /member-answers/{memberId}` saves one of
`will_pay`, `returns_soon`, or `not_returning` with an optional reason and
a short factual note. The client generates a stable answer ID for retries.
No payment, date or balance is changed. A non-archiver's departure remains
pending and notifies the owner; the owner resolves it via
`POST /member-answers/{memberId}/{answerId}/resolve`, or simply archives the
member: a manual archive closes the pending answer as a departure, an automatic
one dismisses it. After the owner keeps a member, a new departure answer
notifies again. History follows the member's current site. Only confirmed manual
archive events tied to an answer count as departures. Automatic archives are
reported separately. Notes are included only in the restricted history and
owner export, never in the list's last-answer projection or audit metadata.

The unpaid view sorts members whose last answer was `returns_soon` after other
rows, before pagination, without changing the amount or totals. A newer answer
or a newly recorded unpaid period cancels that override. The list and profile
last-answer summary is part of the existing SQL projection, not an additional
per-row HTTP request. The explicit history dialog uses one bounded read on
opening; owner monthly totals are a separate on-demand report. The owner's
export includes `reponses-membres.csv`. Verify actual request/statement budget
and pagination performance on isolated data before readiness.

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

### Automatic archive worker (#804, inactive)

The worker core has no public route or schedule. It adds no foreground queries.
It accepts a GET with the configured bearer secret and opens one dedicated
`gymtrack_archive` transaction-pool connection per authorized run. Each batch
takes a nonblocking transaction advisory lock, handles at most 25 candidates
and releases the transaction before pausing. Before processing each batch,
the worker claims or renews a single 90-second lease in
`private.member_auto_archive_lease` using the database clock. A competing
invocation cannot take it until expiry, including during pauses. The lease expires automatically after the
last claim. A busy or unfinished run must not count as a completed sweep.

The storage adapter must supply locked current rows and the database clock,
apply decisions in the same transaction, and persist actual notice delivery.
Use the last inclusive day of non-cancelled coverage (including future, unpaid
and free coverage), registration, return or **Garder**, whichever is latest.
Invalidate the notice revision on renewal, payment, return, **Garder** or gym
suspension. A fresh notice is mandatory after reactivation. Both the six-month
Casablanca date and seven full days from delivery must pass before archiving.

Migration `20261229102208` creates empty, private storage with forced RLS.
The ordinary API role cannot read or change either table. The pending index
on `private.member_auto_archive_work` orders non-null action times by instant,
organization and member. Writers must clear the action time when archiving
or suspending, clear both notice fields when changing revisions, and schedule
the later of the Casablanca anniversary and 168 hours after delivery. A null
action time keeps deferrals out of the queue without discarding their dates.
There is no backfill, foreground write or cron invocation in this migration.

Keep scheduling disabled until the restricted database role, work list maintenance,
atomic history and notifications, owner controls, recovery and alerts are ready.

# Membership API notes

Plans, agreements, validity, deadlines and renewal. Request and response shapes:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml) for plans,
memberships and deadlines, and
[payment-periods-api.yaml](../payment-periods-api.yaml) for renewal.

## Membership validity

`status` is the recorded manual state. `validity.status` is the effective state,
computed on every `GET` from one server instant in the site's current timezone
(`validity: { status, localDate, timezone, evaluatedAt }`). `POST` (`201`) and
`PATCH` (`200`) return recorded fields only. Reads never change stored data.

| Recorded status | Site-local date | Effective status |
| --- | --- | --- |
| active | Before start date | `scheduled` (Upcoming) |
| active | Start date through end date inclusive | `active` |
| active | After end date | `expired` |
| expired / suspended / cancelled | Any date | Same recorded status |

- `GET /memberships` accepts `limit`, `offset`, `siteId`, `memberId`, `status`,
  `effectiveStatus` and `include=relations`. Filtering precedes pagination.
  `include=relations` adds nullable `member: { id, fullName, firstName, lastName }` and
  `plan: { id, name }`.
- `GET /memberships/{membershipId}` accepts `include=relations`, adding
  `relations.member` and `relations.plan` with `access: granted|denied|missing`,
  checked independently.
- The web validates the returned `localDate` and `status` within one calendar day
  of `evaluatedAt`, without recomputing site dates locally.

## Agreement terms

An agreement captures its price, interval, calendar rule and currency. Period
generation never reads the plan's current terms. Once a period exists, plan and
date edits to that agreement are rejected. Custom roles are always refused plan
and date corrections with `403`.

## Paid or not paid

Staff say for each membership whether the cash is received now (`cash`) or later (`later`).
Shapes are in [customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).

| Request | Effect |
| --- | --- |
| `POST /memberships/record` | Creates one membership with its first period, for a member who exists |
| `POST /memberships/{id}/settlement` | Records the amount of a membership that has none |
| `POST /memberships/{id}/cancel-unpaid` | Owner only. Cancels a membership recorded by mistake and its unpaid amount |
| `POST /memberships/{id}/correct-import` | Owner only. Corrects one imported end date with a reason ([Imported coverage](#imported-coverage)) |
| [Registration](members.md#register-and-collect), [renewal](#renewal) | Accept the same `payment` field |

- **Rights:** `memberships.create`, `periods.generate`, `memberships.read`, `periods.read`,
  `members.read` and `plans.read`. A settlement does not need `memberships.create`. Only
  `cash` needs `payments.collect` and follows the [cash code](payments.md#cash-pin).
- **What the person saw:** `price`, `startDate` and `endDate` are sent back. When the plan no
  longer matches them, the answer is `200 { membershipChanged }` with the current terms.
  Nothing is saved and the `Idempotency-Key` stays free. The optional `quoteVersion` protects
  the [complete detail](payments.md#one-total-before-paying), also the site of the member.
- **Another price:** `cash` accepts [`priceChange`](payments.md#changed-price) with
  `payments.price.change`.
- **Offer:** `offerId` applies one [offer](offers.md#at-the-payment), with `cash` or `later`. A
  settlement has none.
- **`later`** writes the period as expected, no payment and no receipt (`receipt` is null),
  and one `membership.recorded_unpaid` line. The amount is owed from the start date and is
  collected with `POST /payments`. A `pin` is refused.
- **Free plan:** both choices write an exempt period, with no payment and no line.
- **Overlap:** a membership of the same member and plan on common dates is a `409`.
- **Settlement:** uses the price agreed at creation, never the current plan price. An amount
  that exists, dates that are not whole months of the agreement, or an imported membership
  without an amount, is a `409`.
- **Cancellation:** `private.cancel_unpaid_membership` checks the live Owner again under the
  organization lock. A settled period is a `409`. The rows stay, with the time, the person
  and the reason, and the same dates can be used again.
- **Paid by mistake:** [cancelling the payment](payments.md#cancellation-and-money-given-back) of a
  registration or a renewal collected at once cancels the membership too. Cancelling the payment
  of a settlement keeps the membership without an amount, ready to be settled again.
- **`membership_periods.origin`** is `collected`, `unpaid` or `free`. Only the database sets
  it: a payment written in the transaction of the period makes it `collected`. A later
  collection keeps `unpaid`, so a report can tell late payments apart.

Each command is one request and one transaction. `POST /memberships` stays for older clients
and records no amount. Migration `20261228113000` must be applied before the API that uses it.

### Membership summary

`GET /members?include=membership-summary` and `GET /members/{id}?include=membership-summary`
or `include=profile` add `membershipSummary`: the last membership that is not cancelled, and
the oldest amount still owed. `payment` is `unpaid` as soon as any amount is owed, else
`paid`, `free` or `unrecorded` for the last membership. `imported` is true when that
membership came from an import, else false. An imported membership keeps
`payment: "unrecorded"`, so older Web clients keep opening every list.

- The key is absent without `memberships.read` and `periods.read`, and `null` when the member
  has no membership and owes nothing.
- It is one more column of the statement that already reads the members. It adds no request
  and no statement.

### Imported coverage

An imported membership is an ordinary active membership with `imported_from_file = true`
and no period. It carries no amount to pay, settlement, receipt, collector or debt. It is
created by [member import](member-imports.md#imported-coverage), never by a billing route.

- **No billing:** creating a period for it or settling it answers `409`, and PATCH refuses
  a change of plan or dates with `409`.
- **Summary and deadlines:** the membership summary sets `imported: true` and keeps
  `payment: "unrecorded"`. Deadline rows carry `imported: true`, `periodId: null` and
  `amountMinor: null`, with `paymentState: "review"`; the Web shows
  **Repris de votre ancien fichier** instead of the review label. The CSV export writes
  the same text in its `Règlement` column.
- **Renewal:** the next membership starts the day after the imported end date, or today
  when that date is already past, with no intermediate debt. It follows the ordinary
  [renewal rules](#renewal) and is not imported.
- **Correct one date:** `POST /memberships/{membershipId}/correct-import` is Owner only.
  Its body is `{ expectedEndDate, endDate, reason }`: the reason is trimmed and holds 1 to
  500 characters. It needs a 16 to 200 character `Idempotency-Key` and answers
  `200 { id, endDate }`. It changes only the end date of an active imported membership and
  moves its start to the earlier of its local creation day and the new end date. Nothing is
  deleted and cash does not change. A stale `expectedEndDate`, unchanged date, non-imported
  or inactive membership, or another non-cancelled membership of the member that shares a
  day with the new range answers `409 BUSINESS_CONFLICT`. A suspended gym answers
  `409 ORGANIZATION_NOT_ACTIVE`, an archived member `409 MEMBER_ARCHIVED`, and a missing
  or out-of-scope membership `404`. A replay returns the first answer; the same key with a
  different body is a `409`. One `membership.import_corrected` history line keeps both
  dates, the person, the site, the member and the reason
  ([Historique](history.md)).

### Bulk coverage

`POST /memberships/coverage-batch/preview` and `POST /memberships/coverage-batch`
give one active plan and one end date to 1 to 500 members of one gym. They are
Owner only and the gym must be active. The plan belongs to the gym, not to a
site: another gym's plan is `404 NOT_FOUND`, an archived plan is
`409 BUSINESS_CONFLICT` and refuses the whole action. A member that cannot
receive a plan is listed with its reason instead of failing the group.

- **Coverage:** same rule as [imported coverage](#imported-coverage). A member is
  protected when archived, inactive, or already covered today or later by a
  non-cancelled membership or a non-cancelled period. A covered member reports
  the greatest inclusive end date. An ended membership, with or without an
  unpaid period, protects nothing and keeps its old debt.
- **Preview:** body `{ planId, endDate, selection }`. `selection` is either
  `{ memberIds }` (1 to 500 distinct UUIDs) or `{ filter: { q, siteId, status,
  coverage } }`. A filter never selects archived members and refuses `status:
  "archived"`; `coverage` is the one value `none`. A one-character `q` is refused
  in a filter. A filter with more than 500 members answers `409
  COVERAGE_BATCH_TOO_LARGE` (`Plus de 500 membres`). Answer: `{ selected,
  change, protected, missing, plan, endDate }`, where `protected` lists `{ id,
  memberCode, fullName, siteId, reason, coveredUntil }` and `missing` is a
  count only. `endDate` earlier than the local date of a member that can receive
  answers `400 VALIDATION_ERROR`.
- **Save:** body `{ planId, endDate, memberIds }` with the exact change ids from
  the preview, and a required `Idempotency-Key`. A filter is never sent.
  Answer: `{ state: "assigned", count }` or `{ state: "changed", change,
  protected, missing }`. Under the organization lock the database takes the
  plan and checks every member again in one new statement. If any sent id is
  protected or missing it writes nothing and answers `changed`, so the Owner
  checks the new numbers before confirming with the new list.
- **One transaction:** all 500 rows are inserted with one `INSERT ... SELECT`
  and one history line in one short transaction. This is all or nothing,
  simpler to repeat, and the import already inserts 200 rows per group with the
  same trigger.
- **History:** one `membership.coverage_assigned` line with `{ planName,
  endDate, count }`, category `membership`, no member, and the site only when
  all members share one. The history sentence is: a donné la formule Mensuel
  jusqu’au 30/04/2027 à 37 membres. The export label is **Formule donnée à
  plusieurs membres**.
- **States:** `denied` is `403 FORBIDDEN`; `inactive` is `409
  ORGANIZATION_NOT_ACTIVE`; `not_found` is `404 NOT_FOUND`; `plan_inactive` is
  `409 BUSINESS_CONFLICT`; `past_date` and `invalid` are `400 VALIDATION_ERROR`.
- **Replay:** the same key and body return the stored result; another body is a
  `409`. A `changed` answer records no command, so the same key may be used again
  with the new list.
- **Cost:** preview by ids is one transaction with the scope read plus one
  statement; by filter adds one filter statement. Save is one transaction with
  the scope read, organization lock, replay read, assignment statement and one
  history write.

Migration `20261230023000` must be applied before the API that uses it.

## Deadlines list

`GET /membership-deadlines` returns `200 { items, hasMore }`, plus `unpaidTotal` for `unpaid`.

Two lists serve the Échéances screen. **À encaisser** (`unpaid`) holds money: only unpaid
periods that staff recorded. **À renouveler** (`renewal`) holds memberships that end soon or
have ended. The end of a membership never creates a debt. The four other views serve the
Dashboard and the previous web version.

- **Query:** `view=today|upcoming|overdue|expired|unpaid|renewal` (default `today`), optional
  `late=1-7|8-30|over-30` only with `unpaid`, optional `ends=today|soon|ended` only with
  `renewal`, optional UUID `siteId`, `limit` (1–100, default 25), `offset` (0–100000, default 0).
- **Archived members** are in no view. See [archive](members.md#archive-and-return).
- **Authorization:** Owners read the whole organization; Managers read assigned
  sites; custom roles need `memberships.read` and `members.read`, plus
  `periods.read` for `overdue` and `unpaid`. An inaccessible `siteId` returns `403`.
- **Item fields:** `membershipId`, nullable `periodId`, `name`, `firstName`, `memberNumber`,
  `memberCode`, nullable `phone`, `site`, nullable `plan`, `planId`, `date`, `paymentState`
  (`paid`, `unpaid`, `overdue`, `exempt`, `review`), `imported`, `memberId`, `siteId` and
  nullable `amountMinor` (the price of a period that is still to pay). An imported row has
  `imported: true`, `paymentState: "review"`, `periodId: null` and `amountMinor: null`.
- **`unpaid` and `renewal`** also send `ended` and `daysPast`: the days from `date` to the
  site's current date, 0 today and negative in the future.
- **Total:** `unpaidTotal: { count, amountMinor }` covers the whole filter and only the sites of the
  caller. The same statement computes it. Only an empty page after the first one, such as after
  the last line of a page was paid, reads it with one more statement.
- **Independent gates:** plan name needs effective `plans.read` and the period
  needs effective `periods.read`. Without a gate, the query omits that relation and
  returns `plan = null`, or `periodId = null` and `amountMinor = null` with
  `paymentState = review`.

| View | Selects | Order |
| --- | --- | --- |
| `today` | Recorded-active agreements ending on the site's current date | `date`, `membershipId` ascending, then `periodId` |
| `upcoming` | Recorded-active agreements ending tomorrow through +7 days | same |
| `overdue` | Unsettled periods with `dueDate < site today` | same |
| `expired` | Manually expired or past-end recorded-active agreements, unless another recorded-active agreement for the same organization, site and member ends today or later | `date`, `membershipId` descending, then `periodId` ascending |
| `unpaid` | Every unsettled `expected` period, late, due today or due later, one line per period. `late` keeps 1 to 7, 8 to 30 or more than 30 days after `dueDate` | `date`, `membershipId`, then `periodId` ascending |
| `renewal` | Recorded-active agreements ending today through +7 days, unless the member has a later active agreement at the site, and those of `expired`, only the last one of each member at the site (greatest `date`, then `membershipId`; cancelled agreements do not count). `ends` keeps today, tomorrow through +7 days (`soon`) or `ended` | As `expired`; `soon` is ascending |

An amount in `unpaid` is the one saved when staff recorded the period. A period is there again
after its payment is cancelled only if it was recorded as unpaid before that payment
([cancel a payment](payments.md#cancellation-and-money-given-back)). A period paid late keeps its dates.

**The unpaid total of a past moment** needs no extra data. A period was unpaid at a moment when
its `created_at` is not later, it was not cancelled yet (`cancelled_at`), and it had no payment
with `received_at` at or before that moment, unless that payment was already cancelled
(`payment_reversals.reversed_at`). A test calculates it this way.

`membership_deadline_rows` traces the page read and `membership_deadline_site` the
optional site check. Neither records filter values or row contents. Keep the site
check: an inaccessible site is forbidden, while an accessible site can have an
empty page. Keep the current indexes until the exact query under the restricted
runtime role shows a measured gain.

## Deadlines export

`GET /membership-deadlines/export` is Owner-only and accepts `view` and the optional
`siteId`, `late` and `ends` of the list.

- It streams `text/csv; charset=utf-8` as an attachment: UTF-8 BOM, semicolons,
  French columns and formula neutralization. `Matricule` holds the short
  `memberCode`. It omits `phone` and internal IDs.
- `unpaid` has `Montant (MAD)` and `Jours de retard` (0 when it is not late) in place of
  `Règlement`. The other views omit amounts.
- The date column is `Paiement dû le` for `overdue` and `unpaid`, and `Fin d'abonnement` for the
  other views. An imported row in `review` writes `Repris de votre ancien fichier` in
  `Règlement`.
- The API reads up to 2,000 rows at a time and buffers the CSV until it verifies
  the 60,000-row limit. Overflow fails with `413` `DEADLINE_EXPORT_TOO_LARGE`
  before the download starts.
- The dashboard cancels a download in progress when the user leaves the page or
  changes the export filters.

## Renewal

`GET` and `POST /membership-deadlines/{membershipId}/renewal`.

- **`GET`** returns `{ start, defaultStart, contiguousStart, todayStart, isLate, expiredOn, planId, plans }`.
  `start` equals `defaultStart`: site today if late, otherwise the day after the old
  end. Allowed for Owners, assigned Managers, and custom roles with
  `memberships.create`, `periods.generate`, `memberships.read` and `plans.read`.
- **`POST`** returns `201`. It requires `planId`, `startDate`, inclusive `endDate`
  and an exact two-decimal string `price`, plus optional `collectCash` and `pin`.
  It returns `{ id, periodId }`, or `{ id, periodId, receipt }` with
  `collectCash: true`, which requires a 16–200 character `Idempotency-Key` and
  `payments.collect` for custom roles.
- **`payment`** replaces `collectCash` and follows [Paid or not paid](#paid-or-not-paid). The
  web sends it. It also requires an `Idempotency-Key`.
- Under the organization write lock it validates the active plan and price, a start
  after the old end, the anniversary end date and no overlapping non-cancelled
  agreement on the same plan.
- An imported membership has no period to renew; its renewal still starts the day after
  its end date, or today when the end date is already past.
- Without `payment`, one original membership is renewed at most once, whatever the key. With
  it, the overlap rule prevents a double renewal, so a cancelled renewal can be recorded
  again. The same key with a different membership or body is a `409`.

## WhatsApp reminders

The web prepares the message and the staff member sends it from WhatsApp. The API sends
nothing. It records only a [confirmed reminder](#confirmed-reminders). Just before WhatsApp opens, the web calls
`POST /membership-deadlines/{membershipId}/message-check` with what the page showed. The
same route checks [receipts](payments.md#receipts). Shapes are in
[payment-periods-api.yaml](../payment-periods-api.yaml).

| `result` | Meaning |
| --- | --- |
| `ready` | Nothing changed. Use the returned `phone` |
| `phone-changed` | Only the phone differs, or the member has none |
| `details-changed` | A date, the amount or the state differs, and the caller may read it. Wins over the phone |
| `details-hidden` | A detail differs and the caller may not read it. No other field is returned |

- **Access:** `memberships.read` and `members.read`, plus `periods.read` for a receipt. A
  lost right, another site or gym, or an unknown membership gives `401`, `403` or `404`
  without member data.
- **`payment-due`** checks the named period. `settled` means nothing is owed any more.
  The debt of a cancelled membership is still owed, as in the overdue view.
- **`membership-end`** checks the end date, the period that covers it and, when nothing is
  owed, whether the membership has ended (`ended`), so an old page cannot send the wrong
  text. `renewed` means
  nothing is owed and the member has an active membership at the same site that ends later.
- **`closure`** checks the extension of a membership after a [site closure](closures.md): the
  caller needs `closures.manage` at the member's site, and the answer returns the current
  end date (`details: { purpose: "closure", endDate }`) when it changed.
- Without `periods.read` the query reads no period. A submitted amount or a `payment-due`
  reminder then gives `details-hidden`.
- **Cost:** 1 request, 1 read transaction and 1 business statement
  (`membership_message_check`), only on the click. The phone and the message are never
  logged, and the answer is `private, no-store`.

### Several reminders

Staff prepare the reminders of a list one after another. It is never a bulk send. Two reads
serve it, and nothing is stored. Shapes are in
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).

- **`GET /membership-deadlines/reminder-queue?view=&siteId=&late=&ends=`** returns `{ items, hasMore }`:
  the people in the order of the list, one line per member: the first, or a membership that
  ends later in the list when nothing is owed on the first. It reads at most 500 rows, and
  `hasMore` says that the list is longer. Rights and refusals are those of the
  [list](#deadlines-list).
- **`GET /membership-deadlines/{membershipId}/reminder-state?view=&siteId=&periodId=&owed=`**
  reads one member again by membership, never by page position. `siteId`, `periodId` and
  `owed` say what the caller saw at the start. `periodId` is required for `overdue` and `unpaid`. It
  returns `{ result: "current", item }` with one fresh list row, or
  `{ result: "skipped", reason }`.

The first reason that applies wins:

| `reason` | Meaning |
| --- | --- |
| `moved` | The member is at another site, and the caller can see that site |
| `cancelled` | The membership is cancelled. For `overdue` and `unpaid`, the period is: the debt of a cancelled membership is still owed |
| `renewed` | Nothing is owed and an active membership ends later. For `expired` and `renewal`, also with a debt. Never for `overdue` and `unpaid` |
| `paid` | `overdue` and `unpaid`: the period is settled. Other views: `owed=true`, and nothing is due now for the current period |
| `gone` | The member is no longer in this list, or the period is not one of this membership |

- **Access:** `memberships.read` and `members.read`, plus `periods.read` for `overdue` and `unpaid`. A
  hidden or unknown membership is a `404`, also after a move to a site the caller cannot see.
- Without `periods.read`, `owed` is ignored, so the answer never tells that a member paid.
- **Cost:** 1 request and 1 read transaction each. The queue takes 1 business statement
  (`membership_deadline_rows`), plus the site check with `siteId`. The state takes 1
  (`membership_reminder_state`) for a skipped member and 2 for a current one. No lock.

### Confirmed reminders

`POST /membership-deadlines/{membershipId}/reminders` records that a staff member says they
sent a reminder of kind `expiring`, `expired` or `overdue`. It never proves that WhatsApp
delivered it. Receipts are not recorded.

- **Saved:** member, membership, period, kind, language, date concerned, time and sender, in
  `app.member_reminders`. Rows cannot be changed or deleted. The phone and the text are never
  sent to this route.
- **Derived by the server:** the member, the time, and the date: the due date of the period for
  `overdue`, otherwise the end date of the membership. The sender's `display_name` is copied,
  because colleagues cannot read the team list. It is never the email, and `null` without a name.
- **Access:** `memberships.read` and `members.read` at the site of the member, plus
  `periods.read` for `overdue`. There is no separate permission. The gym must be active.
  Another gym or site, or a period of another membership, is a `404` and writes nothing.
- **Without `periods.read`**, a period sent for `expiring` or `expired` is recorded as `null`.
- **Retry:** the same `Idempotency-Key` and body return the first line. Another body is a `409`.
- **Follows the member:** a line has no site. After a
  [move](members.md#move-to-another-site) the new site sees it and the old site does not. It
  also stays when the member becomes inactive.
- **Read:** see [reminders of a member](members.md#confirmed-reminders).
- **Cost:** 1 request and 1 transaction with 6 statements, or 5 for a retry: gate, gym lock,
  scope, key, line (`member_reminder_insert`), then the key and audit records.

Migration `20261228064000` must be applied before the API that uses it.

## WhatsApp message texts

Each gym can write its own WhatsApp texts. There is one set per gym, for all its sites. A
row of `app.organization_message_texts` exists only for a changed text; every other message
keeps the text of the application.

| Message | Used for | Details |
| --- | --- | --- |
| `welcome` | A new member | `{prenom}` `{salle}` `{code}` `{date}` |
| `ending` | A membership that ends soon or today | `{prenom}` `{salle}` `{code}` `{date}` |
| `comeback` | An expired membership | `{prenom}` `{salle}` `{code}` `{date}` |
| `unpaid` | An unpaid period | `{prenom}` `{salle}` `{code}` `{montant}` |
| `receipt` | The words before (`body`) and after (`closing`) the receipt | `{prenom}` `{salle}` `{code}` |
| `closure` | A membership extended after a site closure | `{prenom}` `{salle}` `{code}` `{date}` |

Languages are `fr`, `darija` and `en`. The insurance message joins this list with
[#832](https://github.com/gymtracksaas/gymsas/issues/832).

- **`GET /message-texts`** returns `{ items }` with the changed texts, 18 at most. It needs
  `memberships.read` and `members.read`, like the deadlines. By default the `closure` message
  is omitted so older web clients still receive the five message kinds they know; send
  `include=closure` to read the closure text. Any other `include` value is a 400.
- **`PUT /message-texts/{message}/{language}`** takes exactly `{ body, closing }` and returns
  the saved text. `closing` is `null` for every message except `receipt`, where it is
  optional. The last save wins.
- **`DELETE /message-texts/{message}/{language}`** restores the text of the application and
  returns 204, also when nothing was saved.
- **Rights:** only the Owner saves or restores, checked by the API and by RLS. The gym must
  be active.
- **Rules:** line breaks become `\n` and the text is trimmed. It then has 1 to 600
  characters, or 250 for each part of the receipt. An unknown detail, a detail of another
  message, any other brace and any other control character are a 400.
- **History:** a real change writes one `settings` line with the message and the language,
  never the text. The same text again, or a restore without a saved text, writes none.
- **Cost:** the read is 1 transaction with 3 statements (`message_texts_read`). A save
  (`message_text_save`) or restore (`message_text_restore`) is 1 request and 1 transaction
  with 5 statements, or 4 when nothing changes: gate, gym lock, scope, write, history.

Migration `20261228073000` must be applied before the API that uses it.

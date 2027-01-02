# Payment API notes

Periods, cash, receipts, the Caisse ledger and summaries. Request and response shapes:
[payment-periods-api.yaml](../payment-periods-api.yaml). Registration with collection is
in [members](members.md#register-and-collect) and renewal in
[memberships](memberships.md#renewal).

## Routes

| Method and route | Behavior |
| --- | --- |
| `POST /membership-periods` | Creates one complete calendar period (`{ membershipId, periodIndex }`, 0–10000; optional `exemptReason` for free plans). Requires a 16–200 character `Idempotency-Key` |
| `GET /membership-periods`, `GET /membership-periods/:id` | Authorized periods and derived state (`cancelled`, `exempt`, `paid`, `overdue`, `unpaid`) |
| `GET /membership-periods/:id/checkout` | One period, its linked receipt and, while it is owed, its [quote](#one-total-before-paying). The receipt is null without a payment, without permission to read it, or when its query times out. Other errors propagate |
| `GET /payments`, `GET /payments/:id` | Immutable cash receipts |
| `GET /payments/ledger-stream` | Owner-only Caisse read; requires `view=ledger` |
| `GET /payments/summary` | Net cash for today, this week and this month |
| `POST /payments` | Collects the full price in cash with an `Idempotency-Key`, and the cash PIN when required |
| `POST /payments/:id/reversals` | Owner-only. [Cancels a whole payment](#cancellation-and-money-given-back) with a reason, an `Idempotency-Key`, and the cash PIN when required |
| `POST /payments/:id/returns` | Owner-only. Records the money given back for a cancelled payment, with an `Idempotency-Key`, and the cash PIN when required |
| `POST /payments/:id/replacements` | Owner-only. Records the correct payment of a cancelled one and links both |
| `GET /payments/:id/correction` | Owner-only. What a cancellation undoes or undid, how the payment can be replaced, and who can give the money back |
| `POST /payments/cash-code` | Creates or replaces the caller's personal cash PIN after a fresh password check |
| `PATCH /payments/cash-pin-policy` | Owner-only. Sets whether collection requires a personal cash PIN |

## Financial authorization and custom roles

| Operation | Action | Required co-grants |
| --- | --- | --- |
| `GET /membership-periods`, `GET /membership-periods/:id` | `periods.read` | none |
| `GET /membership-periods/:id/checkout` | `periods.read` | `payments.read` for the receipt only |
| `GET /payments`, `GET /payments/:id` | `payments.read` | `periods.read` |
| `GET /payments/summary` | `payments.summary.read` | none |
| `POST /membership-periods` | `periods.generate` | `periods.read`, `memberships.read`, `members.read` |
| `POST /payments` | `payments.collect` | `periods.read`, `memberships.read`, `members.read` |
| Any payment with `priceChange` | the action of the payment | `payments.price.change` |

- Custom roles need both the stored grant and activation in `RBAC_CUSTOM_ROLE_ACTIONS`,
  which is empty by default. A missing grant is `403`. Custom roles see only assigned
  sites.
- `view=ledger`, `/payments/ledger-stream`, reversals, returns and the PIN policy are Owner-only
  whatever the grants. Other roles get `403` before any payment row is read.
- Legacy Managers receive `403` on `/payments/summary`.
- `payments.summary.read` alone is enough for the summary. A live site assignment for
  the collection site grants it, and no member or period details are returned.

## Cash PIN

- The PIN is stored as a salted scrypt verifier.
- Five wrong attempts lock collection for 15 minutes for that Auth user across all sites
  of the organization. A failed guess commits its counter before the error is returned.
- Setup uses two transactions: an authorized read, then password verification and
  hashing outside any transaction, then a freshly authorized write.

## Money and calendar

- Money is a base-10 integer string in MAD minor units.
- Period boundaries anchor on the agreement's original start and captured interval, for
  example `2028-01-31` → `[2028-01-31, 2028-02-29)`, `[2028-02-29, 2028-03-31)`.
- The due date equals `startsOn`, with no grace period. Overdue means
  `dueDate < site today`.

## One total before paying

`payments/quote.ts` is the only place that calculates what a person pays. Registration, a
new membership, renewal, settlement and late payment use it, and the web only shows it.

- A `quote` is `{ version, lines, totalMinor }`. Each line has a kind, a label, a quantity,
  a unit price and an amount in whole centimes.
- `version` is a hash of the member, site, plan, duration, dates, lines and total. For a new
  membership the dates are sent apart and checked too, and so is the site of a new member.
- The quote is added to reads the screens already make: `GET /membership-plans`, the renewal
  options, `GET /membership-periods/:id/checkout` and `GET /memberships/:id?include=relations`.
  It adds no request and no statement.
- The payment sends the version back as `quoteVersion`. The API calculates again in the
  payment transaction. When the version differs, nothing is saved, the `Idempotency-Key`
  stays free and the answer is `200` with the new detail: `{ quoteChanged }` for an amount
  already agreed, `{ membershipChanged }` for a new membership.
- `quoteVersion` is optional, so the web released before it keeps working. It is not part of
  the replay comparison: a retry finds the first payment.
- A saved **Non payé** amount uses its saved price and dates, never the plan price of today.
- An [offer](offers.md#at-the-payment) is one more line, of kind `discount` with its name.
- A percentage gives a final price rounded down to a centime (`priceAfterPercentOff`): 15%
  off 199.99 is 169.99.

## Receipts

- Receipts are immutable. Receipt IDs come from the API, and rows are inserted without
  `RETURNING`, which would add the `app.payments` SELECT policies to the insert. The
  response uses the transaction time of the created period, which equals the defaulted
  `received_at` and `recorded_at`.
- The INSERT policies of `app.payments` and `app.period_settlements` call
  `private.can_insert_payment` and `private.can_insert_period_settlement`, SECURITY
  DEFINER helpers that restate the policy predicates. The restrictive credential-gate
  policy still applies to both tables, and both helpers return false under a blocked
  gate.
- Registration and renewal build a new receipt from the rows their write returned. A
  retry reads the existing scoped result and never collects again.
- The web server formats receipt times, so the receipt, its copied text and the Caisse
  agree even on a device with old time zone data. Collect, reverse, renew and register
  confirmations use the zone of the site their response names. A checkout reload uses
  the zone of `receipt.site`, the site that collected the payment. The browser formats
  the time only when the server has no usable zone.
- Every current payment writer records the period's site of that moment as the collection
  site. The two can differ after a move.
- A receipt carries its `membershipId`. The receipt screen can copy its text or open it in
  WhatsApp for the staff member to send. The API sends no message.
- Before WhatsApp opens, the web calls the
  [message check](memberships.md#whatsapp-reminders) (1 request, 1 transaction, 1 business
  statement). The receipt is valid while its payment still settles a period of the
  membership, or while the period is exempt. A reversal removes the settlement; cancelling the
  membership does not cancel its payment.
- Different dates are shown to every caller who can check a receipt. A cancelled receipt is
  shown only with `payments.read`. Others, such as the preset cashier, get
  `details-hidden` alone. The check never reads `app.payments`.

### Receipts after a move

A member can [move to another site](members.md#move-to-another-site). The payment does not
change.

- In every payment answer `siteId` is the collecting site, and the `siteId` filter uses it.
  Period lists use the current site of the period.
- Staff see a payment when its period or its collecting site is at one of their sites. The
  plain list shows what their sites collected. A filter on member, membership, period, state
  or coverage dates shows the periods now at their sites. Never join both rules with one OR in
  the list: it would lose the index.
- When the period is hidden, `memberId`, `membershipId` and `periodState` are `null`.
  `receiptDetails` then has the site name, timezone, member code, name and paid dates, from
  `private.payment_receipt_details`. The code and name are `null` for a role without
  `members.read`. It never has a phone, an email, a member ID or the current site. The name of
  an [offer](offers.md) is not in it, so those staff see the paid amount alone.
- That function runs at most once per page and only for such a row. Owner answers never use
  it.
- A receipt read again names the site that collected it. A free registration or renewal names
  the site of that day, from `app.member_site_moves`.

## Payment lines

`app.payment_lines` says what each payment is for: `membership`, `discount`, `supplement`,
`insurance` or `fee`, with a label and an amount. No screen or API answer shows the lines yet.
Only the [owner's export](organizations.md#gym-data-export) reads them.

- **Who writes them:** the database. A payment for a period that arrives without lines gets
  one membership line at commit, with the plan name and the full amount. With an offer, that
  amount is the reduced price and there is no `discount` line. Registration,
  renewal, late payment and an older API send the same statements as before.
- **What is refused at commit (`23514`):** lines that do not add up to the payment, a number of
  lines other than `payments.line_count`, a gap in the positions, or a membership line that
  differs from the price of the settled period. A line cannot be added, changed or deleted
  after its payment.
- **Payer:** a payment has either a period or a `customer_id`, never both. A membership line
  uses the period of its own payment.
- **Access:** the Owner reads. The runtime role cannot insert lines, `customer_id` or
  `line_count`, and `private.can_insert_payment` refuses a payment without a period. The
  issue that first sells insurance or a fee adds its own write rule.
- **Before selling one:** these readers join the period and must learn payments without one:
  `private.payment_ledger_first_page`, `private.payment_receipt_details`, the ledger, member
  and period filters of `financial-read.service.ts`, `receipt.ts`, the "paid since the
  notice" checks of the automatic archive jobs, "last payment" in `member-limit.ts`,
  and the last branch of the
  `payments_staff_select` policy. Test that such a payment keeps a member after an archive
  notice. The Owner can already cancel it and give its money back.
- **Older labels:** the migration names the line of an existing payment after its plan on that
  day. The name at the time of the sale was never saved, so a renamed plan shows its new name.
- **Release order:** apply the migration before the API that reads `app.payment_lines`. The
  previous API keeps working on the new schema.

## Changed price

The Owner, or a role with `payments.price.change`, can take another price than the normal one
for one payment. No role has the permission until the Owner adds it, and a legacy Manager never
has it.

- **Request:** registration, new membership, renewal and settlement with `payment: "cash"`, and
  `POST /payments`, accept `priceChange: { price, reason }`. `price` or `amountMinor` and
  `quoteVersion` keep meaning the normal price. Without `priceChange` nothing changes, so the
  web released before it keeps working.
- **Refused with 400:** `PRICE_CHANGE_INVALID` for a final price that is not above 0 or equals
  the normal price, `PRICE_CHANGE_REASON_REQUIRED` without a reason (500 characters at most). A
  free plan and `payment: "later"` are refused too: an unpaid amount gets its new price when it
  is collected.
- **What is saved:** `private.record_changed_price_payment` checks the right again, then writes
  the payment with the final amount and two lines: the membership at its normal price, and
  "Réduction" or "Supplément" for the difference. The membership and its period keep the normal
  price, so the next renewal and a payment after a cancellation use it again.
- **Never with a promotion:** an amount with an [offer](offers.md#at-the-payment) answers 409. At commit, the reductions and supplements of such a payment must
  equal exactly the price change.
- **What is shown:** receipts and `GET /payments/{id}` add `priceChange: { originalMinor,
  finalMinor }` only when the price was changed. The history keeps one `payment.price_changed`
  line with both prices, the person and the reason. The reason is only in the history and the
  export.
- **Correction:** a replacement payment always takes the normal price.
- **Cost:** no extra request. A changed payment runs one more statement, a normal one none.

## Cancellation and money given back

Cancelling a payment and giving its money back are two separate facts.

- **What a cancellation undoes:** the saved `membership_periods.origin` decides, inside the
  database, in the same transaction.

  | What the payment did | After the cancellation |
  | --- | --- |
  | It created the period (`collected`, first payment of the period) | The period is cancelled with the same reason, person and time. Its membership is cancelled too when it was created with that period and no other period is left. Nothing is owed |
  | It [settled an old membership](memberships.md) that had no amount | The new period is cancelled. The membership stays, without an amount, and can be settled again with its first price and dates |
  | It settled a period that was already unpaid | The period is unpaid again, once, with its first price and dates |
  | It has no period (insurance or fee alone) | No membership changes |

- A period left unpaid by a cancellation made before migration `20261230103000` is not
  changed. A later payment of that period makes it unpaid again when it is cancelled.
- **Historique:** a cancellation writes `payment.reverse` and, for a payment with a period, a
  second line with the plan, price and dates: `membership.payment_cancelled`,
  `membership.settlement_cancelled` or `membership.unpaid_again`.
- The first payment, its lines and its receipt never change. Other periods keep their payment.
- **`app.cash_movements`** holds each movement of cash: `received` (positive) or `returned`
  (negative), with the person, the site, the payment and the time. A trigger writes the
  received movement of a payment, so all payment writers stay as they were. Existing
  payments got one received movement by their collector. Rows are append-only and the runtime
  role can only read them, as the Owner.
- **Return:** the body has `amountMinor`, `staffMembershipId` (who gave the money), `source`
  (`drawer` or `other`) and `pin` when required. `private.record_payment_return` checks the live
  Owner under the organization lock, reads the money still held again, and accepts exactly
  `cashReturn.dueMinor`. No partial return, no return without a cancellation and no second return: `409`.
  The person must be active and be an Owner or assigned to the collecting site, else `404`. They get
  one [notification](notifications.md), unless they are the Owner who records it.
- **`cashReturn`** is on `GET /payments/:id` and on the answers that return one payment. It is
  null for everyone but the Owner and for a payment that is not cancelled. `status` is `pending`
  until the return is saved, then `returned`. It is `not_recorded` for a cancellation made
  before the migration, because nobody noted the money then; the Owner can still record it. It
  is `none` for a replaced payment with nothing to give back.
- **Replacement:** `POST /payments/:id/replacements` (Owner, with the PIN when required) records
  the correct payment of a cancelled one. It has `planId`, `startDate`, `endDate`, `price` and
  `heldMinor`, the held money the Owner saw. The answer is `{ payment, replaced }`.

  | After the cancellation | What the replacement pays |
  | --- | --- |
  | The period is unpaid again | The same period, with its own plan, dates and price. To change them, first cancel the unpaid membership |
  | The old membership has no amount | The same membership, with its own terms |
  | The membership is cancelled | A new membership at the member's site, at today's price of the plan. A changed plan, price or end date answers `200` with `membershipChanged` and saves nothing |

  Refused with `409`: a payment that is not cancelled, already replaced, or without a period, a
  free plan, an overlapping membership of the same plan, and a `heldMinor` that changed. Money
  still held stays at the site that received it: when the new payment would be at another site
  because the member moved, the Owner first records the return, then replaces with `heldMinor` `0`.
- **`GET /payments/:id/correction`** gives the correction popup all it needs in one request and
  two payment statements: the payment, `effect` (`membership_cancelled`, `period_cancelled`,
  `unpaid_again`, or null without a period), the first `terms`, `replacement` and `people`.
  - `replacement` is null until the payment is cancelled and once it is replaced. `terms` is
    `same` when the first plan, dates and price stay, `new` when the Owner chooses among `plans`
    (active, not free, at most 200). `blocked` says why it is not possible now: `paid_again`,
    `has_amount`, `dates_changed` (an old membership whose end date moved, for example after a
    closure), `member_inactive` or `return_first`.
  - `people` lists who can give the money back (Owners and the active staff of the collecting
    site, at most 200, the caller first), only while money is due.
  - It is a preview. Each command checks the same rules again under the organization lock.
- **`app.payment_replacements`** links the new payment, the payment it replaces and the first
  payment of the chain. Its day decides the offers, insurance and fees still allowed, for the
  issues that sell them. `replacesPaymentId` and `replacedByPaymentId` are on `GET /payments/:id`
  for a caller who sees both payments.
- **Money of a chain:** `private.payment_cash_position` adds the movements of the first payment
  and all its replacements. `held` is that sum. The replacement receives only its total minus
  `held`, and nothing when `held` is enough. What is too much is `dueMinor` of the replaced
  payment. When the last payment is cancelled too, all the held money is due on that one. Its
  received movement can therefore be lower than its amount, or absent.
- **When a period was unpaid:** `membership_periods.created_at`, `origin` and `cancelled_at`,
  `payments.recorded_at` and `payment_reversals.reversed_at` give the state on any past day.
- **Cost:** a return runs one function, one history statement and one notification in the same
  transaction. A replacement is one request and one transaction. Other payments send the same
  statements; their trigger does one more primary key lookup. The Caisse totals do not use the
  movements yet.
- **Release order:** apply the migration before the API. From the migration on, the previous API
  also cancels the membership of a registration or a renewal with its payment.

## Caisse ledger

`GET /payments?view=ledger` and `GET /payments/ledger-stream` share filters, order and
page shape.

- **Dates:** `dateFrom` and `dateTo` select coverage. `receivedFrom` and `receivedTo` are
  inclusive calendar dates in the collection site's timezone. A constant UTC range one
  day wider lets `payments_org_received_at_idx` bound the scan, and the exact
  collection-local check keeps midnight, clock changes and cross-site collection right.
- **Other filters:** `recordedByAuthUserId` and `reversal=active|reversed`. The Caisse
  applies filters on submit.
- **Member filter:** `memberId` alone also returns insurance paid without a membership.
  Combined with `state`, `dateFrom`, `dateTo` or `membershipId`, it returns only payments
  that have a membership period.
- **Paging:** `afterId` and `beforeId` seek older or newer receipts by
  `(recorded_at, id)` inside the organization. Both return descending order. Send at most
  one, with offset zero. Older offset links still work.
- **Collector:** collector identity comes from staff rows visible to the caller. A ledger
  read filtered by collector also returns `selectedCollector` (display name and role, or
  `null` when the organization has none; never an email or membership ID) from the same
  transaction, so the Caisse needs no Staff read for its label.
- **Member code:** each payment carries the member's short `memberCode`, joined in the
  same statement. RLS on `app.customers` decides: a caller who cannot read the member
  gets `null`, never an error.
- **Correction:** for the Owner, each item of `GET /payments` and of the stream has `correction`:
  the two payment links, `cashDueMinor` (still to give back on this payment) and
  `cashReturnTracked` (false when nobody noted the money of an older cancellation). It is null
  for other staff and for a payment that is neither cancelled nor a replacement. The page
  statement calls `private.payment_corrections` once with the ids of the page. Its plan is kept per
  connection, and it reads the links, cancellations and money of all their chains in one query.
- **Site:** each item carries `collectedSiteId`. The Caisse shows received and reversal
  times in that site's timezone. `siteId` is the same site.

The stream sends `application/x-ndjson` with `private, no-store, no-transform`: one
authorized `workspace` frame, then one `ledger` frame.

- The credential, Owner and site checks run before the first frame, in the same scoped
  read transaction. No workspace is sent on an authorization failure.
- An interrupted stream is not an empty page. The web checks the second frame before it
  shows rows, and does not retry on the JSON route or fetch a second workspace.
- The stream ignores `X-Gymtrack-Workspace: selected`; the workspace frame is included.
- Deploy a stream-capable API before its web consumer; reverse that order on rollback.

Query rules:

- The unfiltered first Owner page uses the `private.payment_ledger_first_page` invoker
  plan under runtime RLS. Its repeated `LIMIT` tells the planner how few rows join the
  members. Filtered pages keep the Drizzle joins.
- Ledger queries must not add an `amount_minor > 0` predicate. It makes the planner
  choose the partial summary index and sort every matching row.
- Keep the page-local lateral collector lookup until the exact ledger SQL under the
  restricted Owner path shows a lower total cost with the same output.

## Cash summary

`GET /payments/summary` and the Dashboard read
`FinancialReadService.readDashboardCashSummary`. Buckets use the collection site's
timezone. Groups outside every window still appear with zero totals.

- **Cancelled the same day:** the payment is not counted and its day goes back to what it was.
- **Cancelled on another day:** the first day never changes. The payment stays in the count and
  the net total of the day it was received, and the day of the cancellation shows the minus,
  for the collector and the site that received the money. A week or a month with both days
  counts one payment and a net effect of zero.
- **Reversal counts and amounts** use the reversal date, even for older payments.
- **Below zero:** `netAmountMinor` stays `"0"` and `signedNetAmountMinor` holds the negative
  total. The field is absent otherwise, so a web version that does not know it keeps working.

- **Projection.** When every visible site is ready, one scoped query reads
  `app.dashboard_cash_collectors` and `app.dashboard_cash_daily` and never scans payment
  or reversal tables. Write triggers maintain both atomically for the original
  collection site and collector: a receipt counts on its received local day and a
  reversal on its own day. For a reversal on another day, `cancelled_later_*` keeps what the
  received day must still show and `prior_reversed_amount_minor` what the reversal day takes
  off; `net_*` alone holds only payments that are still valid. A per-site advisory
  lock orders changes, and a failed write rolls the projection back.
- **Fallback.** If a visible site is unready or has no readiness row, the projection
  statement scans no projected rows, and the same request rechecks cancellation and
  budget before it runs the legacy `summaryRows` query once. Readiness, rebuild and
  rollback are in the
  [migration runbook](../database-migrations.md#dashboard-cash-projection-maintenance).
- **Access.** The projection tables have FORCE RLS, the credential-gate policy,
  SELECT-only grants to `gymtrack_runtime`, and a policy that admits only a live Owner or
  a custom role with `payments.summary.read` at a live site assignment.

Rules for changing the legacy query:

- Its window starts at the earliest day, week or month boundary of the visible sites. It
  reads receipts inside the window, then `app.payment_reversals` once: reversals made
  inside the window plus every reversal of those receipts. An older payment is read
  again by primary key only when a reversal in the window names it.
- Keep `app.payment_reversals` to one reference. Each RLS-protected reference adds its
  nested policy plans.
- Only the skip scan over `payments_summary_collector_groups_idx` repeats that index's
  `amount_minor > 0` predicate.
- Do not remove the `membership_periods` EXISTS condition from the payments policy: it
  shows payments collected at another site for the periods a person can read. The branches on
  `collected_site_id` show what the person's own sites collected and check `periods.read`
  themselves.
- `membership_periods_staff_select` uses uncorrelated `IN` subplans inside a single-row
  `EXISTS` gate. Keep that shape, so selective ledger pages keep primary-key probes.
- The `invoker` candidate in
  `apps/api/test/performance/cash-summary-invoker-candidate.sql` is test support only.
  Run `pnpm perf:database` only when the owner requests a benchmark. A production change needs evidence and separate authorization.

## Clock data

Morocco has kept UTC+0 since 2026-09-20 (IANA 2026c). PostgreSQL computes stored cash
days and reporting boundaries from its own time zone data; Node.js and the browser
compute default dates and displayed times from theirs.
[The shared clock table](../../scripts/db/morocco-clock.json) is checked in Node.js
(`pnpm test:delivery`), PostgreSQL (database acceptance), Chromium (browser journeys) and
on a hosted database by
[`verify-api-runtime.mjs`](../production/rollout.md#clock-data-checks). Sites keep the
zone name; never replace it with a fixed offset.

### Insurance collection (v1.16.0, #832)

Registration, membership creation and renewal accept optional `includeInsurance` (boolean) and `insuranceVersion` (64-hex confirmation). Existing quote versions remain membership-only. A due insurance selection returns `membershipChanged.insuranceConfirmation` with the insurance dates/price, full cash quote and confirmation version; optional insurance also offers the alternate selection. No money is recorded on a changed quote. Confirm the selected total; the API checks current settings, coverage on the first membership date, permission, cash PIN and idempotency inside the existing organization write transaction. Required insurance cannot be declined. A free or deferred membership collects only the insurance as a standalone payment; old recorded debt remains its exact amount. The additive receipt `insurance` field distinguishes the insurance price/dates and whether membership money was collected. `POST /payments/insurance` accepts `memberId`, `siteId`, optional `quoteVersion` and `pin` with an idempotency key. A first request or stale confirmation returns a quote; confirmation records one payment and returns its receipt. No membership dates change. A reversal cancels only coverage sourced from that payment. Insurance-inclusive payments cannot use the old membership-only replacement path; reverse and collect using a newly confirmed quote instead. Every insurance answer also carries `offers` and `offerId`, so the chosen promotion and its price stay selected; the collected amount of an offer never counts insurance. When the new period would overlap an insurance that is already paid and starts later, no insurance is sold and the membership is saved, even when insurance is required. `GET /payments?memberId=` returns the membership payments and the insurance paid alone; the second kind has a null `membershipPeriodId`. Ledger responses expose `insuranceAmountMinor` on insurance payments and may have a null membership ID for standalone payments.

The forward-only migration `20261231073000_insurance_collection.sql` adds a nullable receipt source-period reference, its partial index and scoped settings/standalone payment reads, plus an explicitly authorized fixed-search-path atomic recording function. No runtime direct line/insurance write privilege is added. Apply the migration before the new API; old clients remain compatible when insurance is disabled. Old clients must not silently collect required insurance without the new confirmation.

The follow-up migration `20261231073100_insurance_payment_read_policy.sql` preserves the standalone-payment site and grant checks without expanding the nested customer RLS predicates in every payments query. It short-circuits for legacy membership payments and owner reads; the fixed-search-path helper checks the caller, both sites and the effective stored role permissions for standalone staff reads. The existing 100,000-payment export test retains its original timeout.

### Fees in cash checkout

Registration, membership recording, renewal and payment of an existing period accept additive `feeSelections` (at most 20 unique fee IDs and quantity 1–999), `feeVersion` and `feeAmountMinor`. An empty selection without a version requests the current catalog; required first-registration fees cannot be silently skipped. The existing confirmation conveys eligible fees and their exact prices; the API recalculates selected quantities and verifies the version and total inside the write transaction. Returning/imported members and old debts see optional choices; a previously cancelled required one-time fee is required on the next new membership payment, not an old debt. A paid one-time fee is omitted. Older clients with no required extras continue unchanged.

`POST /payments/fees` previews or records fees alone with member/site, idempotency key and cash PIN. A mixed receipt has a single payment and immutable fee snapshots, possibly alongside insurance, membership and a discount/supplement. A free or unpaid membership stays free/unpaid when extras are collected alone or reversed. Profile history pages show the paid line name, quantity, price and cancellation; owner-only `GET /fees/totals` shows all-time net amounts per fee, and `frais-payes.csv` exports original and net figures. No fee is ever saved as unpaid. Once a member moves to a site that staff cannot open, those staff still read the payment total but not its insurance or fee details. Migration `20261231113000_fee_collection.sql` must precede the API.

### Short receipt numbers and snapshots

Every committed payment receives an immutable gym-wide `receiptNumber` starting at 100, regardless of location, year, payment composition or cancellation. Existing payments are numbered by `recorded_at,id` under a write-blocking payment table lock. The statement-level trigger allocates a range once per gym per insert statement and records the names and dates in the same transaction. The immutable payment and line records remain the source of the original amounts; no monetary value is rewritten.

The owner export includes the short number, captured gym/site/member/collector/plan names, dates and historical copy date. New receipts use the day's names even after later profile edits; old ones use available later name-change history to recover an earlier name where possible, and otherwise capture the migration-day name. Historical receipts always indicate **Noms repris le …** so current copied names are not presented as original evidence. The actor name falls back to a role label if a display name was unavailable; phones and authentication identifiers are not captured. For a free or deferred membership with separately collected extras, its source period is attached during that same transaction only. Dates come from before any later gym closure extension. Anyone who can read a payment gets its number; the copied names also need access to the member. After a member moves, staff of the old site get the number and the names of that day from `private.payment_receipt_details`. Search and the dedicated detailed receipt screen are a separate change (#837).

The shared receipt text translates the fixed line labels (insurance, discount and supplement) into the chosen language. Names typed by the gym, such as plans, fees and offers, stay as stored.

Migration `20261231133000_numbered_receipts.sql` precedes the API. Ordinary cash collection returns the snapshot in the existing settlement statement; extras use one additional bounded lookup, and the receipt read/export uses a scoped indexed lookup or join without a second HTTP request.

### Find a numbered receipt

`GET /receipts?number=100` returns one exact receipt or an empty page. Alternatively
`GET /receipts?memberId=<uuid>&before=<receipt-number>` returns at most 25 receipts,
newest first, with an optional nextBefore cursor. The member variant also needs
members.read. No general list, date, collector, count, or aggregate is available.
Owner and legacy Manager, or effective receipts.find (or both payments.read and
periods.read), can search receipts within the original collection sites. Historic
names, paid lines and totals use saved snapshots; cancellation reason is never
returned. Current phone is only returned with current member/site access.
A receipt with a membership that was not collected says so in every language. The web reads
the receipt (or, right after a collection, the member's phone) again on each click that opens
WhatsApp; a changed phone or receipt opens nothing. A retried insurance collection returns
`cancelledAt` when its payment was cancelled since.
The API is additive; deploy it before the web. An explicit RBAC_CUSTOM_ROLE_ACTIONS
list needs receipts.find before adding staff with the new preset; wildcard uses
the implemented action catalogue. No deployment is part of this change.


## Cash sessions

Cash sessions belong to one collecting person and site; the first recorded drawer movement opens the live session. Older payments are not attached retroactively. The existing payment-movement trigger captures collections, including the actual delta of a replacement, without adding another API request. The session link is separate from the immutable payment ledger. A prepared opening amount is consumed once on opening, defaulting to zero.

- `GET /cash-sessions/sites/:siteId` returns the actor's unclosed session or a pending opening amount. Open-state responses never contain expected cash, difference or movement totals.
- `POST /cash-sessions/sites/:siteId/opening` prepares an opening amount using integer minor units before the session opens.
- `POST /cash-sessions/:sessionId/count` takes the counted amount. It persists the count and expected snapshot atomically. The same count can be replayed; a different count is refused. A matching count closes the session; a discrepancy requires a note.
- `POST /cash-sessions/:sessionId/note` closes a counted session with a discrepancy, requiring a nonblank note. Repeating the same note is safe.

All these actions enforce live collection permission and the person's own site. A count seals its movement set; a subsequent payment opens the next session. Owner exports include session records and movement links, with no expected value for uncounted sessions. Hand-over confirmation and reopening are separate features.

- `POST /cash-sessions/:sessionId/adjustments` adds, cancels or contests a recorded cash adjustment, with an exact request ID and required reason. A contest does not change cash.
- `POST /cash-sessions/returns/authorize` reserves the exact amount due for an eligible person and site; authorization is not a cash movement.
- `POST /cash-sessions/returns/:authorizationId/confirm` records the return once for the selected person only. Insufficient balance returns a generic state, not the drawer total. A missing session requires an opening amount.
- `POST /cash-sessions/returns/:authorizationId/revoke` cancels an unused authorization without a cash movement. A stale or confirmed authorization cannot be used for another return.

Request budget: the normal collection flow adds no additional HTTP request or client-side database round trip. Movement/session association runs in its existing payment transaction. The dedicated site page performs one session GET (one business SQL statement for the bounded projection, plus the existing identity/scope statements); opening/count/note/addition/authorization/confirmation/revocation each submit one POST. A payment-specific authorization entry performs one additional existing correction GET. The server projects only owner-authorized history; staff never receive drawer totals before count. The real performance measurement is a separate acceptance gate.

### Cash handover (#843)

- `GET /cash-sessions/sites/:siteId/handovers?status=all&before=<session-id>` lists closed sessions, 25 at a time newest first. Status filters are `all`, `awaiting`, `confirmed`, and `reopened`. Owners see all sessions of the site, collectors see theirs; the explicitly granted custom-role permission `cash.handover.read` permits read-only access to closed sessions of assigned sites. No existing role receives that permission by default.
- `POST /cash-sessions/:sessionId/handover` takes `requestId`, the expected `round`, and `action` (`confirmed`, `reopened`, `counted`, `noted`); only recount takes `amountMinor` and reopening or discrepancy note takes `note`. Confirming and reopening are owner-only. Recount belongs to the original collector while authorized for the site; once that person has lost the access, the owner recounts and writes the note. Exact replay is idempotent; stale rounds and changed replay requests fail. A confirmed amount is always the counted amount.
- The original session and its payment links are not reopened for payments: the distinct append-only round preserves the original count, elapsed times, notes and confirmation, and new payments stay in the live drawer. The expected amount for a recount is the original closed snapshot; a discrepancy requires a note before the next owner confirmation. Owner notification is deduplicated per session. The handover screen lists contested additions before confirmation and shows historic actor and time.
- No extra request on the current drawer page. Selecting history requests one paginated API read, scoped DB resolution and one bounded data SQL statement. A handover is one authenticated command transaction plus a deliberate refresh of the history. Export adds a separate handover-history CSV; original session totals remain in the session CSV.

### Forgotten closings and late corrections (#844)

The site owner saves a local closing time (default 06:00); the deadline is the first occurrence of that wall-clock time after opening in the site's time zone. An overdue drawer remains open, never automatically counted or confirmed. Its late status is shown with a warning; the payment remains linked to the live drawer and the direct payment result flags a late drawer. A late incoming payment and the existing notification and cash screens idempotently materialize a notice for the owner and still-authorized collector when a late session is observed; no new scheduled infrastructure or external messages.

An owner can count the drawer of a person who no longer has collection access to the site, including zero, without restoring access. The expected amount is returned only after the count. A separate reason finalizes closure, records the counter and preserves collector attribution; handover remains the separate owner action from #843. Removing site or staff access does not block; pending ineligible drawer return authorizations are revoked on the final transaction state.

A reversal after the original drawer closed is a correction linked through its immutable original payment movement. A returned movement may happen later from the returner's active drawer or outside the drawer without changing the original count. Corrections and both times are shown separately on the cash screen and in corrections-de-caisse.csv. Original session cash values remain frozen.

Scope: one existing cash read with a bounded late/exceptional and correction projection; one optional notification sync write only if a notice is due. The existing notification page checks on deliberate opening; payments add a boolean to the existing single-payment read, no extra network call.

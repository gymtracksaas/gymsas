# Site closures API notes

A closure closes one site on inclusive site-local calendar dates. Recording it changes no
membership. Extending it gives back the days each concerned membership actually loses, moves
its periods and leaves payments and receipts unchanged. Shapes are in the
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml); shared rules are in
[Domain API notes](../api-notes.md). Migration `20261229030000` must be applied before the API
that uses it.

## Permission and scope

- Owners may read and write every closure of the organization.
- Legacy Managers are refused with `403` on every closure route.
- A custom role needs `closures.manage`, and the action must be activated in the deployment.
  Its site assignments limit the list, the preview, the creation and the detail, extend and undo
  of an existing closure. A site outside its assignments is refused with `403`; a closure of
  another site is `403` or `404` according to visibility. A direct API call cannot cross sites
  or organizations.
- A suspended organization can read closures only when the effective permission allows it;
  every write returns `409 ORGANIZATION_NOT_ACTIVE` and changes nothing.
- Creating or extending requires an `Idempotency-Key` of 16 to 200 ASCII letters, digits,
  underscores or hyphens. The same key and body replay the recorded answer; another body is a
  `409`.

## Closure dates and preview

`POST /closures/preview` takes `siteId`, inclusive `startsOn` and `endsOn`, and optional
`limit` and `offset` query parameters (default 25 and 0, maximum 100 and 100000), and writes
nothing. A range must have `endsOn >= startsOn` and span at most 367 inclusive days. The preview
returns `closureDays`, the total `concernedCount`, `limit`, `offset`, `hasMore` and one page of
`candidates` ordered by name. Preview candidates carry only `membershipId`, `name`, `memberCode`,
`currentEndDate`, `lostDays`, `newEndDate`, `movedCount`, `movedStartDate`, `movedEndDate` and
`skipReason`; phone and split name stay on the detail response. The Web requests one page per
action, so it never loads every member of a large closure.

A membership is a candidate when it is active, its member is not archived, its site is the
closure site and at least one closure date falls inside its inclusive membership coverage
`startsOn..currentEndDate` and is not already compensated by an active closure-extension day
in the ledger. The lost days are only those closure dates inside the current membership
coverage. A membership ending during the closure loses only its covered days; a membership
starting during the closure loses only the days from its start; a membership touching only the
first or last closure day loses that one day. Members of another site, archived members and
non-active memberships are never candidates. Unpaid and paid memberships are both candidates.

Preview and detail also plan the member's renewal chain in one set-based query. When extending
the candidate would move later non-cancelled memberships of the same customer, the candidate
reports `movedCount`, the earliest new start date `movedStartDate` and latest new end date
`movedEndDate`. `skipReason` is `successor_site`, `successor_changed`, `already_extended` or
`overlap` when the whole chain cannot be extended safely.

Each date is treated as a site-local calendar date already exchanged as `YYYY-MM-DD`, so no
server timezone conversion changes the count.

## Extend

`POST /closures/{id}/extend` takes `{}` to extend every eligible candidate, or
`membershipIds` with 1 to 200 unique UUIDs to extend a bounded subset. It returns `200` with
`extendedCount`, `alreadyExtended`, `skippedCount`, the per-membership `extended` changes,
the skipped chain roots and the updated detail first page (`limit` 25, `offset` 0). The Web
sends the current page's pending membership IDs, so staff can extend a large closure page by
page and each response stays bounded.

The organization advisory lock and all affected chain memberships are locked in id order
before planning, so a concurrent renewal, closure extension or undo cannot slip into the
chain. For each requested membership root not yet extended by this closure, the extension
plans the customer's later non-cancelled memberships in `(startDate, id)` order:

1. Root lost dates are the closure dates inside its coverage that no active extension day
   already covers. Each later membership also gets its own lost dates once when the closure
   crosses its coverage.
2. The root keeps its start date and moves its end date by its lost days. Each later
   membership keeps its own lost days and moves forward by the smallest delta that starts it
   after the previous membership's new end date; a gap absorbs days first, and the move
   cascades through every later membership. Only changed memberships are extended.
3. Every non-cancelled period of a moved membership is shifted in descending start order
   across the whole member chain so its `startsOn`, `endsOnExclusive` and `dueDate` move by
   the membership's move delta plus the number of its lost dates strictly before that field.
   A paid period therefore moves with the following periods without overlapping, and a
   receipt keeps the dates it was issued for. Cancelled periods are left untouched.
4. Each changed membership stores its extension with before/after start and end dates, its
   day ledger and its period before/after ledger. The same membership is never extended twice
   by the same closure: repeating the call reports it in `alreadyExtended` and adds no days.
   A different closure with overlapping dates only counts dates still uncompensated by the
   ledger.

An unsafe chain is skipped as a unit without failing the rest of the batch. The `skipped`
entries carry `membershipId`, `memberId`, `name` and one of `reason: "successor_site"`,
`"successor_changed"`, `"already_extended"` or `"overlap"`. A chain is unsafe when the actor
cannot manage a changed renewal's site, a later membership was already changed or extended,
or moving the chain would overlap another membership.

Every extension of a membership writes one `membership` history line
(`closure.membership_extended`) containing the old and new end date, the old and new start
date when the membership moved, and each period's before and after dates. WhatsApp messages
are never sent automatically; staff may open the existing one-by-one message popup for an
extended member.

## Undo

`POST /closures/{id}/undo` takes `{}`. It restores only dates changed by this closure's active
extensions: membership start and end dates and each recorded period's before dates. Active
extensions are grouped by customer chain, and the whole chain is skipped and left untouched
when any link changed or its site is not manageable by the actor. A skipped extension carries
`reason: "changed"` or `"successor_site"`. A link is changed when:

- its membership is no longer active;
- its current start or end date no longer equals the extension's after start or end date;
- a recorded period no longer exists as non-cancelled with its exact after dates;
- another non-cancelled period was added to the membership after the extension; or
- a newer membership of the same customer was created to start after the extended end date,
  as happens after a renewal.

The response reports `restoredCount`, `skippedCount`, `restored`, `skipped` and the updated
detail first page (`limit` 25, `offset` 0). Skipped entries include `membershipId`, `memberId`,
`name`, `extensionId` and `reason`. Each restored membership writes one `membership` history
line (`closure.membership_undo`) with the forward and reverse start-date change when it moved,
the end-date change and period before/after values. Repeating an undo changes nothing and
writes no history line.

## Message check compatibility

The closure WhatsApp message may be prepared from an extended candidate. The existing
`POST /membership-deadlines/{membershipId}/message-check` accepts a closure subject
`{ purpose: "closure", phone, endDate }`. It checks `closures.manage` and site access again,
returns the current phone and, when the end date differs, `details-changed` with
`{ purpose: "closure", endDate }`. It sends nothing.

## Reading and costs

- `GET /closures` accepts `limit`, `offset` and optional `siteId`, returns
  `{ items, limit, offset, hasMore }` newest first, and supports the workspace projection.
- `GET /closures/{id}` accepts `limit` and `offset` (default 25 and 0, maximum 100 and 100000),
  returns the closure, all totals, `hasMore` and one page of candidates, and supports the
  workspace projection.
- Reads are bounded by the standard read budget. The list is 1 request and 3 statements (gate,
  scope, list including extension counts); the detail and preview are also 3 statements each
  (gate, scope, business read). Message check is 3 statements for the closure purpose.
- `POST /closures` is 1 request and 1 transaction with 7 statements (gate, organization lock,
  scope, idempotency replay, closure insert, idempotency/audit write, detail read), or 5 on
  replay. `POST /closures/{id}/extend` and `POST /closures/{id}/undo` are each 1 request and 1
  transaction with 8 statements (gate, organization lock, scope, closure lookup, idempotency
  replay, one set-based SQL extension or undo, idempotency/audit/history write, detail read), or
  6 on replay.
- Extension, undo and chain planning are set-based. Extensions, moved renewals, lost-day rows
  and the period before/after ledger are inserted in one statement; period updates run once per
  period rank across all selected memberships, never per member. Extending 2,000 memberships
  with 1,000 paid successors in bounded groups of 200 stays below the 10-second write statement
  timeout and is covered by a timed integration test with printed measurements. No preview,
  detail or write loads every member of the site into a single browser page.
- PostgreSQL RLS also limits closure tables and functions to the same organization and site
  scope, so a direct table or function call cannot read or change another gym or site.
- Payments, receipts and the checkout view are not updated by closure extensions. They continue
  to show the period as originally paid, while the current membership and period dates reflect
  the extension.

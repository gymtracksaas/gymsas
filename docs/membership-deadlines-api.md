# Membership deadline read API

`GET /membership-deadlines` and `GET /membership-deadlines/export` use the
verified Supabase bearer and `X-Organization-Id`. A live Owner membership
authorizes reads in that organization. An explicit site must belong to that
organization. Successful responses and errors use private, no-store caching.

Both endpoints accept `view=today|upcoming|overdue` and optional `siteId`. The
default view is `today`. List accepts the customer pagination parameters
`limit` and `offset` and returns `{items, hasMore}`. Each item carries
`membershipId`, optional `periodId` (null when unverified), `name`,
`memberNumber`, `site`, `plan`, `date`, and `paymentState`.

Today and upcoming select recorded active agreements by inclusive end date
in the site's timezone. Upcoming covers tomorrow through seven days ahead.
The state refers to the non-cancelled period covering that end date. A
missing period yields `review`. Overdue shows each expected period with an
outstanding settlement whose due date precedes the site's current date.
Its displayed date is the payment due date. The financial states reuse the
payment-period contract.

Export streams `text/csv; charset=utf-8` for the exact filtered row set in stable order.
The web download route returns an attachment with six display columns,
UTF-8 BOM and semicolon delimiters for Excel. Text cells that could start
a spreadsheet formula are neutralized. API responses expose no contact
details, amounts or payment IDs.

Member numbers are allocated by a PostgreSQL bigint identity sequence and
unique constraint, including existing members at migration time. The
display value is GT- followed by the number padded to at least six digits.
Names and site assignments do not affect the member number. The published
member read and write contracts retain their existing shape.

## Owner checkout and renewal

The active Owner opens a period from its deadline row to confirm the amount and
inclusive coverage dates. Cash actions use the [payment contract](payment-periods-api.yaml).
Five wrong personal codes lock checkout for fifteen minutes across the owner's sites
and organizations. Setting or replacing a code requires a fresh password grant for
the same verified Supabase user. The API stores a salted scrypt verifier. Each
collection or correction requires a new code entry. Failed guesses commit their
counter separately from rejected financial operations. Receipt, settlement,
idempotency record and audit event commit together on a successful collection.

`GET /membership-deadlines/{membershipId}/renewal` supplies the next start date,
current plan ID and active plan choices with exact prices and durations.
`POST` at the same path accepts `planId`, `startDate`, inclusive `endDate` and the
displayed decimal `price`. Under the organization write lock the API checks the
original agreement, plan terms and same-plan coverage, then creates a successor
and its first period. The source agreement ID identifies the renewal across
retries. A positive-price successor has an outstanding period until cash is received.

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

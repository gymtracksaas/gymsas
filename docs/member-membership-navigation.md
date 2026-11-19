# Member and membership navigation

The member detail page includes paginated memberships and a creation link for
active members at writable sites. Membership lists show authorized member and
plan names. The member search accepts a name or phone, presents bounded choices,
and keeps the selected organization, site and status in navigation links.

`GET /memberships?include=relations` adds minimal nullable `member` and `plan`
summaries. The default response and POST/PATCH bodies are unchanged. Expansion
uses scoped left joins in the authenticated transaction, with one page query
regardless of the number of records. No migration or new configuration is needed.

## Local verification

Use the repository's declared Node/pnpm versions and the shared DEV setup in
[database migrations](database-migrations.md#local-application-development).
Run [focused local checks](agents/testing-debugging.md#focused-checks) for the
changed member/membership behavior, relevant lint/types and contract checks.
Full web/API pipelines remain required in CI; do not run them locally by default.
The membership PostgreSQL integration suite is included in `pnpm test:database`
and CircleCI database validation; mocked HTTP tests do not replace it.

Start `pnpm dev:api` and `pnpm dev:web` in separate terminals. Use owned synthetic
fixtures and an active Owner account for the following browser journey:

1. Open Members, search for an existing member, and open their detail.
2. Check the Memberships section: plan, dates, stored status and detail links.
   Test an empty history and paginate a history with more than 25 records.
3. Select Create membership. Verify that the member and site are already set.
   Choose an active plan, enter explicit dates, submit once and reload the detail.
4. Follow the member link back. Verify that the new membership appears in history.
5. Open Memberships. Search by name or phone, select one of the results and check
   that only their memberships remain. Verify homonyms using site/phone labels.
6. Apply site/status filters, paginate, refresh, clear the member filter and follow
   the plan link. The selected organization must be preserved.
7. Repeat at a narrow mobile width and using the keyboard only. Check labels,
   focus, loading and unavailable states. An API error must not look like an
   empty history.

Repeat authorization checks with assigned and unassigned Managers, a suspended
organization, revoked staff, and a second organization. Guessed foreign IDs must
not reveal names. Suspended authorized history stays readable; creation remains
denied. An inactive member has no creation shortcut and cannot be used by
tampering with the creation URL. The server rechecks all write permissions.

This feature displays stored dates/statuses. Expiration rules and renewals are
owned by GYM-67 and GYM-68. Record the exact candidate/deployed SHA and outcomes
in the MR and ticket when collecting hosted acceptance evidence.

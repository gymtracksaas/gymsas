# Membership validity

`status` is the recorded manual state. `validity.status` is the effective state
returned by GET membership list/detail, including `include=relations` history.
POST/PATCH still accept and return the existing recorded fields only.

| Recorded status | Site-local date | Effective status |
| --- | --- | --- |
| active | Before start date | scheduled (Upcoming) |
| active | From start date through end date inclusive | active |
| active | After end date | expired |
| expired / suspended / cancelled | Any date | Same recorded status |

The API captures one evaluation instant per read and uses each membership site's
current timezone. The response includes `validity.localDate`, `timezone` and
`evaluatedAt`. PostgreSQL calculates local dates and status using the same
expression for selection and filtering. A site timezone change applies on the
next read. Invalid timezone data fails the request rather than inventing a date.
No client timezone or client-supplied clock controls membership validity.

`GET /memberships?effectiveStatus=expired` selects expired validity before
pagination. The existing `status=active` filter still means recorded active;
both can be combined to find expired records still manually marked active.
`hasMore`, selected organization, assigned sites, private/no-store responses
and historical suspended reads retain their existing rules.

The web's Current status filter uses `effectiveStatus`. Lists and member history
show effective status. Detail/edit show both effective and recorded status so
that editing does not silently overwrite a manual decision. The web validates
the server's reported date/status without using its own current clock or its own
timezone database: the reported site date must be a real calendar date,
consistent with the recorded status, and within one calendar day of the
evaluation instant, the widest span any site offset can produce. PostgreSQL and
the Node runtime can carry different timezone-data revisions, and that difference
must not reject a valid read.

Reads never write `status`, dates or `updated_at`. Changing an active record's
dates changes its next computed validity; changing dates alone cannot reactivate
a manual suspension, cancellation or expiration. Payment paid/unpaid/overdue,
renewal arithmetic and billing periods belong to GYM-56/GYM-68.

## Verification

Run [focused local checks](agents/testing-debugging.md#focused-checks) for changed
validity calculations, filters and callers, plus relevant lint/types and contract
checks with the declared toolchain. Full web/API pipelines remain required in CI;
do not run them locally by default. CircleCI's isolated PostgreSQL validation includes
`membership-validity.integration.test.ts`: start/end boundaries, leap day,
per-site dates, Casablanca clock changes, SQL filtering/pagination, unchanged
stored history, date edits and authorization denials.

For a manual browser check, start local API/web against shared DEV as described
in [local setup](database-migrations.md#local-application-development). Use owned
synthetic fixtures and an active Owner:

1. Create an active recorded membership with yesterday as end date. The list,
   member history and detail must show Expired; detail still shows recorded Active.
2. Create a future membership. It must show Upcoming and appear under that filter.
3. Create a membership ending today in its site timezone. It remains Active.
4. Set a manual Suspended, Cancelled or Expired status. Changing the dates must
   preserve that effective status until an explicit status edit.
5. Filter Current status, paginate, refresh, navigate from member history to detail
   and edit. All views must agree for the evaluation date shown on the detail.
6. Check assigned/unassigned Managers, suspended organization reads and denied
   mutations, revoked staff, and foreign organization/site IDs.

Record actual candidate/API/web revisions and fixture outcomes in the MR/Linear;
unit tests or local synthetic component renders do not establish hosted acceptance.

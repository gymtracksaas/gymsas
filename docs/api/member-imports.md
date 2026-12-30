# Member import draft API notes

Request and response shapes:
[member-imports-api.yaml](../member-imports-api.yaml). Import preview basics:
[member API notes](members.md). Draft history line: [Historique](history.md).

## Owner-only drafts

Only the live Owner of the active gym creates, reads or changes a draft. The database
enforces the same rule with row security: a draft is visible only to the Owner who
created it, and its rows are visible only through that draft.

- `POST /member-imports/drafts` first checks the live gate, Owner scope and site in a
  short identity-bound read transaction, then reads and parses the uploaded file with no
  transaction open, and finally stores the draft and its rows in one short identity-bound
  write transaction that rechecks the live gate, scope and site. A malformed file or a gate
  refusal rolls everything back.
- `GET /member-imports/drafts` lists the Owner's active drafts, 25 per page by default
  and at most 50. Reads never delete an expired draft.
- `GET /member-imports/drafts/{draftId}` opens a draft: counts, free places, the selected
  ready row numbers and one page of rows, optionally filtered by `status`. The page holds 25
  rows by default and at most 100. Reads never delete an expired draft.
- `PATCH /member-imports/drafts/{draftId}/rows/{rowNumber}` changes only the supplied
  fields, skips a row or restores it. Untouched field errors and unreadable originals stay;
  passing null explicitly clears a field. A row that becomes ready is selected when a place
  is free, otherwise its row number is returned in `newlyReadyUnselected`.
- `PATCH /member-imports/drafts/{draftId}/selection` replaces the selected ready rows, or
  accepts `{ "action": "selectFirstReady" }` to select the first `freePlaces` ready rows in
  file order (or all ready rows when there is no limit).
- `POST /member-imports/drafts/{draftId}/save` keeps the draft for 7 days from the first
  call.
- `POST /member-imports/drafts/{draftId}/cancel` deletes the draft and all its rows.
- `POST /member-imports/drafts/{draftId}/import` confirms the selected rows once. It
  freezes the selection counts in `previewCounts`, marks selected rows `waiting` and
  unselected rows `skipped`, then processes waiting rows in file order in groups of at
  most 200. One confirmed draft is one import even if confirmation is retried or two
  requests race: the retry returns the current result without importing or notifying
  again. Confirming with no selected row answers `400 IMPORT_SELECTION_EMPTY`.
- `POST /member-imports/drafts/{draftId}/continue` processes only the waiting rows of a
  confirmed import, in file order and groups of at most 200. It does not start while a run
  lease is active or after the import completed. A blocked import stays paused until the
  Owner acts and calls Continue.
- `GET /member-imports/drafts/{draftId}/result` returns the result: `status` (`importing`
  or `imported`), `running`, `canContinue`, `blockedReason`, fixed `confirmedAt` and
  `expiresAt`, `expired`, frozen `previewCounts`, live `counts` (`imported`, `refused`,
  `skipped`, `waiting`), `freePlaces` and `refusedCsvAvailable`. Opening the result
  directly reads this state once; the screen polls nothing and refreshes only on
  **Actualiser**.
- `GET /member-imports/drafts/{draftId}/refused.csv` streams refused rows for correction
  and upload again.

The existing `GET /member-imports/template` and `POST /member-imports/inspect` routes are
unchanged, so the released Web app keeps working when the API is deployed first.

## Rows and checks

Rows are stored and checked in groups of 500, never one query per row. Each row keeps its
file row number starting at 2 (the first row is the header), its normalized values, its
state, its error codes and up to five matches per source.

- Ready, duplicate and error states come from the same normalization and validation rules
  as member registration.
- Duplicates are searched inside the file and among the gym's members with the same
  phone or the same name forms as the registration duplicate warning. Phone matches come
  first.
- A correction, skip or restore checks the row and every row that had or now has the same
  phone or a close name. Counts are recalculated in both directions from the stored rows.
  The answer contains the corrected row and only the other rows that changed.
- The registration duplicate rule and import `name_key` share one SQL function,
  `private.member_duplicate_name_key(text)`, including short names, accents, Arabic and
  archived members.
- Unreadable phone, email or date values are stored as null with a bounded original text
  (`unreadablePhone`, `unreadableEmail`, `unreadableEndDate`, at most 1000 characters) so
  the Owner can see and correct them. They follow the same deletion rules as the draft and
  are never logged or written to history. Clearing one requires an explicit clear action.
- `planName` longer than 150 characters and a full name longer than 200 characters are
  reported as row errors (`PLAN_NAME_TOO_LONG`, `NAME_TOO_LONG`) without cutting the
  offending value (stored bounded to 151 and 201 characters).
- A skipped row keeps its values and can be restored. Its duplicate warning disappears
  while it is skipped; it does not match other rows while skipped.
- Nothing is merged automatically.

## Places and selection

The draft returns `memberLimit`, `membersUsed` and `freePlaces` from the gym's current
subscription. When there is no limit, or every ready row fits, ready rows are selected at
first. Otherwise no row is selected and the Owner chooses.

Selecting more rows than `freePlaces` answers `409 IMPORT_SELECTION_LIMIT_REACHED`. The
API never cuts rows silently. Only ready rows can be selected. The screen offers
`Sélectionner les N premières lignes prêtes` (N is the free-place count, file order) and
select/clear of the ready rows on the current page, each in one request.

## Confirmation, groups and limits

- A confirmed import processes waiting and ready rows in file order. Each group is one
  short identity-bound transaction of at most 200 rows; the pool is released between
  groups. A row that was selected and ready can still be refused when it is reached.
- Invalid rows and rows that duplicate an existing member or another row of the file are
  refused, not saved. In particular, if a colleague registers the same person after draft
  creation but before processing, the row becomes `refused` as `DUPLICATE_MEMBER` and no
  duplicate member is created. Refusal checks and member inserts are serialized with
  member and admin writes under advisory locks `230026` then `230031`, so concurrent member
  creation cannot slip past a group's place or duplicate check.
- Before inserting members, the group counts free places after refusals. It imports only
  up to the available places in file order and leaves the rest `waiting`. A full limit
  stops the run with `blockedReason: "MEMBER_LIMIT_REACHED"` and `canContinue: false`. A
  suspended gym stops adding members with `blockedReason: "ORGANIZATION_NOT_ACTIVE"`.
  After reactivation, nothing continues automatically: the Owner must click
  **Actualiser** then **Continuer**.
- Imported members follow the four cases in [Imported coverage](#imported-coverage)
  below. A row with no formula and no end date creates a member without a membership,
  period or unpaid amount and appears **Sans abonnement**.
- The import completes (`status: "imported"`) only when no waiting row remains. Then the
  finalize transaction writes one `member_import.imported` history line and one
  `member_import.completed:<draftId>` notification to the gym's live owners with the
  message (for example `Import terminé : 2 membres enregistrés, 1 ligne refusée.`) and
  link `/dashboard/members/import?organization=<org>&result=<draftId>`.
- Crossing the 80% and 90% member-limit thresholds in one insert statement sends only the
  90% notification; the existing member-limit threshold trigger owns that message. It is
  separate from the completion notification.

## Imported coverage

A row has one of four outcomes:

| `Formule` | `Date de fin` | Outcome |
| --- | --- | --- |
| Empty | Empty | Member without membership, 0 MAD to collect |
| Empty or any formula | Present | Error `PLAN_REQUIRED` until the Owner chooses a plan or removes the date |
| Present, active plan matched once | Empty | Member without membership; the formula is ignored |
| Present, active plan matched once | Present | Member covered until that date by an imported membership |

A date needs exactly one active plan in the organization whose trimmed, case-insensitive
name matches the row's formula. Unknown, inactive or duplicated plan names leave the row in
error with `PLAN_REQUIRED`. A plan alone is ignored. Past dates are accepted.

Confirming a dated row creates an ordinary `app.memberships` row in the same transaction
as the member, with `imported_from_file = true`, the matched plan, the row's end date and
status `active`. Its start date is the earlier of the site-local import day and that end
date; the historical start is never derived from the plan duration. It creates no
`app.membership_periods` row, payment, settlement, receipt, collector or debt, so cash
totals and reports do not change. The member reads **Repris de votre ancien fichier**;
the membership summary and deadline rows carry `imported: true`. Renewal starts the day
after that end date, or today when the end date is already past, with no intermediate
debt. The Owner can [correct one date](memberships.md#imported-coverage) with a reason.

The plan match is checked again when the group is processed. A plan disabled or turned
into a duplicate name after draft creation refuses the row. The runtime role cannot write
`imported_from_file`, insert a period for an imported membership, or change its plan or
dates with PATCH. If the coverage insert does not return the group's dated row count, the
whole group rolls back and a retry decides again.

## Refused rows CSV

The refused CSV is built from refused rows only, in file order. It is UTF-8 with BOM,
semicolon delimiter and quoted cells, with columns
`Ligne;Nom complet;Téléphone;Email;Formule;Date de fin;Motif`. Reasons are
`Membre déjà existant (même téléphone ou nom proche)`, `Doublon dans le fichier` or
`Ligne invalide`. Unreadable original phone, email and date values are returned when no
normalized value exists.

Cells that could start a spreadsheet formula (`=`, `+`, `-`, `@`, tab, CR/LF or full-width
equivalents, including leading whitespace/invisible characters) are prefixed with one
apostrophe. The normal import ignores the `Ligne` and `Motif` columns, and removes that
leading apostrophe only when the remainder is such a formula cell; apostrophes that are
not guarding a formula stay untouched. A corrected refused file (or an unchanged exported
file) can therefore be uploaded again normally: only the rows that are still valid and
not duplicates are imported. The CSV is unavailable after the fixed 7-day expiry and
answers `404` when no row was refused.

## Expiry and cancellation

- A new draft expires 24 hours after creation (`expiresAt`). `Enregistrer le brouillon`
  moves it to 7 days from the first save and leaves that date unchanged on later saves.
- An unconfirmed draft answers `410 IMPORT_DRAFT_EXPIRED`. Only write actions delete a
  draft or its rows: an expired draft is deleted when the Owner tries a write action on
  it, and creating a new draft removes expired drafts of that gym. Reads keep the rows and
  answer `410` immediately.
- Once confirmed, the import's `expiresAt` is fixed at `confirmedAt + 7 days` and never
  moves. At that instant waiting and refused rows are deleted; the draft record keeps its
  counters, `previewCounts` and `status`, and the result still reports the same numbers
  with `expired: true` and `blockedReason: "IMPORT_EXPIRED"`. The result, Continue and
  confirm routes purge remaining rows opportunistically when the import is expired and no
  run lease is active; the refused CSV answers `410 IMPORT_DRAFT_EXPIRED`.
- The uploaded file bytes are not kept: the API reads them in memory and stores only the
  normalized draft rows. `Annuler` asks the Owner to confirm on the screen, then deletes the
  draft and all its rows. Opening the draft again answers `409 IMPORT_DRAFT_CANCELLED`.
- Confirmation claims the draft by changing its status from `draft` to `importing` under
  the same row lock. Cancel and confirm cannot both win: the draft lock serializes them.
  The loser receives `409 IMPORT_DRAFT_NOT_EDITABLE` for cancel, or a `cancelled` outcome
  for the confirmation owner.
- `private.purge_expired_member_import_drafts()` is a `SECURITY DEFINER` function with a
  fixed `search_path`, deleting all gyms' expired `draft` rows in bounded batches with
  `SKIP LOCKED` and returning only a count. It has no browser or runtime grant. A scheduled
  caller is not connected yet. An idle gym keeps its expired draft rows until its next
  owner write call or that purge runs.
- `private.purge_expired_member_import_rows()` is a separate `SECURITY DEFINER` function
  with no browser or runtime grant. It deletes confirmed `importing`/`imported` rows older
  than 7 days in batches of up to 1,000 with `FOR UPDATE OF draft, import_row SKIP LOCKED`,
  skipping drafts with an active lease and keeping every draft counter. The result read
  also purges that draft's own expired rows when no lease is active.

## History

Cancelling writes one `member_import.cancelled` line in the `member` category with
`siteId` and `resourceId` set to the draft ID. Its metadata and `importSummary` hold only
the six row counts: total, ready, duplicates, errors, skipped and corrected. No name,
phone, email, plan or corrected value is logged, and a cancelled import saves no member.

Completing an import writes one `member_import.imported` line in the `member` category
with `siteId` and `resourceId` set to the draft ID. Its metadata and `importResult` hold
only `imported`, `refused`, `skipped` and `waiting`; `importSummary` stays null. Paused,
running, expired or repeatedly confirmed imports write no line until they complete, and
the same import never writes a second completion line or notification.

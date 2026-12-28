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

## Expiry and cancellation

- A new draft expires 24 hours after creation (`expiresAt`). `Enregistrer le brouillon`
  moves it to 7 days from the first save and leaves that date unchanged on later saves.
- An expired draft answers `410 IMPORT_DRAFT_EXPIRED`. Only write actions delete a draft
  or its rows: an expired draft is deleted when the Owner tries a write action on it, and
  creating a new draft removes expired drafts of that gym. Reads keep the rows and answer
  `410` immediately. Only rows with status `draft` can expire or be deleted; importing,
  imported or cancelled drafts are never removed by expiry.
- The uploaded file bytes are not kept: the API reads them in memory and stores only the
  normalized draft rows. `Annuler` asks the Owner to confirm on the screen, then deletes the
  draft and all its rows. Opening the draft again answers `409 IMPORT_DRAFT_CANCELLED`.
- Confirmation claims the draft by changing its status from `draft` to `importing` under
  the same row lock. Cancel and confirm cannot both win: the draft lock serializes them.
  The loser receives `409 IMPORT_DRAFT_NOT_EDITABLE` for cancel, or a `cancelled` outcome
  for the confirmation owner (#812).
- The migration adds `private.purge_expired_member_import_drafts()`: a `SECURITY DEFINER`
  function with a fixed `search_path`, deleting all gyms' expired `draft` rows in bounded
  batches with `SKIP LOCKED` and returning only a count. It has no browser or runtime
  grant. A scheduled caller is not connected yet. An idle gym keeps its expired draft rows
  until its next owner write call or that purge runs.

## History

Cancelling writes one `member_import.cancelled` line in the `member` category with
`siteId` and `resourceId` set to the draft ID. Its metadata and `importSummary` hold only
the six row counts: total, ready, duplicates, errors, skipped and corrected. No name,
phone, email, plan or corrected value is logged, and a cancelled import saves no member.

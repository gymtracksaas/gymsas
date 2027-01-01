# Gym history API notes

`GET /history` lists the sensitive actions done in one gym for its Owner. The Web page
is named **Historique**. The shape is in the
[contract](../customer-domain-api-contract.yaml); shared rules are in
[Domain API notes](../api-notes.md).

## What the Owner sees

All lines live in `private.audit_events`. A line is visible only when its writer gives it
a `history_category`. Without one it stays private: Platform Admin actions, credentials,
announcements and normal daily work (payments, paid registrations and renewals).

| Category | Actions |
| --- | --- |
| `member` | `member.updated`, `member.duplicate_confirmed`, `member.site_moved`, `member_import.imported`, `member_import.cancelled`, `member_import.undone` |
| `membership` | `membership.updated`, `membership.import_corrected`, `membership.coverage_assigned`, `membership.recorded_unpaid`, `membership.unpaid_cancelled`, `membership.payment_cancelled`, `membership.settlement_cancelled`, `membership.unpaid_again`, `closure.membership_extended`, `closure.membership_undo` |
| `payment` | `payment.reverse`, `payment.return`, `payment.replace`, `payment.price_changed` |
| `staff` | `staff.created`, `staff_membership.deactivated`, `staff.assignment_changed`, `staff.cash_pin_reset` |
| `role` | `staff_role.created`, `staff_role.permissions_updated` |
| `plan` | `membership_plan.created`, `membership_plan.updated`, `offer.created`, `offer.updated`, `offer.started`, `offer.stopped`, `offer.deleted` |
| `site` | `site.created`, `site.updated` by the Owner |
| `settings` | `settings.cash_pin_policy_updated`, `settings.message_text_updated`, `settings.message_text_restored`, `settings.data_exported`, `settings.report_downloaded` |

- RLS shows these lines only to the live Owner of the gym. The API refuses every other
  role. Nothing in the app can update or delete a line.
- A line is written in the same transaction as its action. A failed action leaves no
  line, and a save that changes nothing writes none.
- One statement reads the page. With `actorAuthUserId`, an empty page adds one read of
  the person's name.
- Pages use `afterId` and `beforeId`, never an offset. Dates are days in
  `Africa/Casablanca`.
- `member.duplicate_confirmed` says that a member was created despite similar profiles. Its
  `duplicateCodes` hold only the codes of these profiles
  ([rules](members.md#possible-duplicates)). A normal registration writes no line.
- `member.site_moved` has the old site in `sites.removedIds`, the new one in `sites.addedIds`
  and the optional reason ([rules](members.md#move-to-another-site)). The reason is a
  personal value.
- A WhatsApp text line names its message and language in `messageText`, never the text
  ([rules](memberships.md#whatsapp-message-texts)). `messageText` is null for other actions.
- An offer line keeps the name of the offer, also after its deletion, and its old and new terms
  in `changes`: `audience`, `offerPrice`, `amountOff`, `percentOff`, `startsOn`, `endsOn` and
  `offerPlans` ([rules](offers.md#history)).
- A cancelled member import keeps only its row counts (`totalRows`, `readyRows`,
  `duplicateRows`, `errorRows`, `skippedRows`, `correctedRows`) in `importSummary`. It never
  keeps a name, phone, email or corrected value ([rules](member-imports.md#history)).
  `importSummary` is null for other actions.
- A completed member import puts only its result counts (`imported`, `refused`, `skipped`,
  `waiting`) in `importResult` and leaves `importSummary` null
  ([rules](member-imports.md#history)). `importResult` is null for other actions.
- An undone member import puts only `removed` and `kept` in `importUndo` and leaves
  `importSummary` and `importResult` null ([rules](member-imports.md#history)).
  `importUndo` is null for other actions and omitted by the Web parser when absent.
- `membership.recorded_unpaid` and `membership.unpaid_cancelled` carry the plan name, price and
  dates in `membershipTerms` ([rules](memberships.md#paid-or-not-paid)). It is null for other
  actions. The reason of a cancellation is a personal value.
- `membership.import_corrected` carries the old and new end dates in `changes`, with the
  site, the member and the Owner. Its reason is a personal value. It records no cash
  movement and the exported history labels it `Date reprise corrigée`.
- `membership.coverage_assigned` gives one plan and one end date to several members
  in one action ([rules](memberships.md#bulk-coverage)). It has no member, carries the
  plan name, end date and count in `coverageBatch` (`planName`, `endDate`, `count`),
  and has a site only when all members share one. `coverageBatch` is null for other
  actions and omitted by the Web parser when absent. Its sentence is "a donné la
  formule Mensuel jusqu’au 30/04/2027 à 37 membres" and the exported history labels it
  `Formule donnée à plusieurs membres`.
- `closure.membership_extended` and `closure.membership_undo` carry the membership end-date
  change in `changes` and the before/after dates of each affected period in the private
  metadata ([rules](closures.md#extend)).
- `settings.data_exported` says who downloaded the [gym data](organizations.md#gym-data-export)
  and when. It carries no other value.
- `settings.report_downloaded` says who downloaded a [monthly report](monthly-report.md#files) and
  when. It carries no other value.
- Lines written before migration `20261228005500` have no member code and may have no
  old values. They still open.

## Personal values

Names, phones, emails and free text about a member go in
`private.audit_event_personal_values`, never in `metadata`. The line keeps only the names
of the changed fields, the member's short code, the person and the time.

- Deleting the member row deletes these values. The line stays.
- `private.erase_member_history_values(organization_id, member_id)` erases the values
  and returns their count. No role can execute it yet: the feature that removes a
  member's data must grant it with its own access rule.
- A value that no longer exists is reported in `erasedFields`.

Never record a password, cash code, verifier, token or WhatsApp text, in either table.

## How a new feature adds an action to Historique

1. Call `AdminAuditService.record` or `recordAuditEvent` with the `tx` of the action,
   after the write succeeded.
2. Add `history` with a `category`. Add `siteId` when the action belongs to one site and
   `memberId` when it concerns a member. The database fills in the member code.
3. Put other values in `metadata.changes` with `historyChanges(before, after)`. Read the
   old values in the same transaction, after the organization lock.
4. Put personal values in `history.personal`. This needs `memberId`.
5. A new field or target type also needs the allowlist in
   `apps/api/src/gym-history/gym-history.mapper.ts`, the contract and the Web sentence. A
   new category also needs a migration for its CHECK.
6. Test that the line exists, that a failed or empty save writes none, and that no
   personal value is in `metadata`.

A payment command passes the same `history` and `metadata` to `recordCommands`, which
keeps its single statement.

# Staff and role API notes

Owner-only staff and role administration. The creation shape is in
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml). The other
routes here have no OpenAPI path yet, so this page and the code describe them.

## Staff directory

`GET /staff` supports `limit`, `offset`, and:

| Query | Effect |
| --- | --- |
| `authUserId` | Exact account UUID |
| `excludeOwner=true` | Leaves the Owner out; used by the Staff page. The Caisse collector search keeps the default, which includes the Owner |
| `activeOnly=true` | Leaves deactivated people out; used by the announcement people search |
| `q` | Up to 100 characters after trimming |

`q` searches the first non-empty display name, contact email or UUID, and
independently the UUID and the collector role words (`Propriétaire` or `Owner` for
an owner, `Assistant` for the others). Matches are case-insensitive literal
substrings and include deactivated collectors. Filters apply before pagination and
`hasMore` counts matching rows.

`GET /staff/{staffMembershipId}` returns one staff membership of the organization.

The Caisse collector search uses the web requester's `lookup`: one plain
`GET /staff`, with no workspace projection and no `/v1/me/context` call. The API's
permission check is the only grant decision. A missing session, 401, 403 or a page
scoped to another organization fails closed.

## Staff creation

`POST /staff` requires an `Idempotency-Key` and one of `customRoleId` or
`rolePreset: "cashier"`, never both. It answers `provisioned` or
`reconciliation_required`; reuse the same key and input to reconcile.

### Transaction boundary

The 2026-12-29 source review confirmed that creation remains a sequence of short
identity-bound transactions around the external Supabase Auth and email calls:
reserve the operation, create the provider principal, finalize membership and
credential intent, set the initial credential, then record delivery. The
organization mutex is not held across provider or mail I/O, and retries converge
through the reserved principal and idempotency keys. Collapsing these stages into
one transaction would hold a four-slot pool connection during network calls and
weaken reconciliation after an unknown outcome, so no safe merge was made.
Measure the hosted route before changing this flow.

The Caissier preset needs at least one site from the active organization. It grants
`members.create`, `members.read`, `memberships.create`, `memberships.read`,
`plans.read`, `periods.read`, `periods.generate` and `payments.collect`. Creation
reuses a matching Caissier role. A same-name role with different grants, or a
required action that is not activated, is a conflict. The role catalogue returns the
preset name and permission keys for review before submission.

## Staff changes

| Route | Behavior |
| --- | --- |
| `POST /staff/{id}/assignment-edits` | Previews a new custom role and the complete site set (`{ customRoleId, siteIds }`). Returns effective access gained and lost, an `intent` and its expiry |
| `POST /staff/{id}/assignment-edits/confirm` | Applies the reviewed `{ intent }` once. An expired or used intent, or a changed membership or role, is a conflict |
| `POST /staff/{id}/deactivate` | Revokes access and audits. The Owner cannot be deactivated. Repeating it returns `changed: false` |
| `POST /staff/{id}/cash-pin/reset` | Deletes that active person's cash PIN in this organization |
| `POST /staff/operations/{operationId}/credential/reissue` | Platform Admin only. Sends a new temporary password while onboarding is not complete |

A deactivated person is refused on the next protected request, even with a token
that is still valid.

## Roles

| Route | Behavior |
| --- | --- |
| `GET /staff-roles`, `GET /staff-roles/{roleId}` | Role definitions with the permission catalogue |
| `GET /staff-roles/permissions` | Catalogue only: group, `grantable`, `implemented`, `activated`, `requires` and limits of each key |
| `POST /staff-roles` | Creates a role; assigns nobody |
| `POST /staff-roles/{roleId}/permission-edits` | Previews added and removed keys and the affected staff. Returns an `intent` and its expiry |
| `POST /staff-roles/{roleId}/permission-edits/confirm` | Applies the reviewed `intent` once; a changed role or impact is a conflict |

A stored grant gives no access until `RBAC_CUSTOM_ROLE_ACTIONS` activates the same
action. `apps/api/src/authorization/implemented-actions.ts` lists the actions bound to
a route. Announcement reading is the [one exception](announcements.md#reading).

The site-bound `receipts.find` permission allows exact number or selected-member
receipt search, without payment lists, totals or cancellation. Selected-member
search requires `members.read`. The migration grants it only to the untouched
eight-right Caissier preset; edited or differently named roles retain their grants.

Staff detail includes `hasOpenCash`; the owner sees the warning before access removal. It never blocks deactivation or moves historical payments, and an ineligible outstanding drawer return is ended on the final transaction state.

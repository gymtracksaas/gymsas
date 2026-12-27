# Member API notes

Request and response shapes:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).
Photos: [profile photos](profile-photos.md).

## Member search

`GET /members` searches by name and phone prefix, and by an exact displayed member
number, case-insensitively. The organization and site scope still applies.

Phone search uses the same rule as saving (`customer-domain/validation/phone.ts`),
so `0612345678`, `06.12.34.56.78` and `612345678` all find `+212612345678`. A term
of 4 to 15 digits also finds every visible member whose phone ends with these
digits. All of this runs in the one existing list statement.

Every member response (list, detail, create, update and registration) carries
`memberNumber` in the `GT-000123` form also used by receipts and Échéances.
`contracts/member-number.ts` owns this form. The value comes from the member row
already read, so it adds no statement.

## Paging

`GET /members` supports a UUID `afterId` for forward paging by creation time and
ID. The anchor must still match the visible filtered list, or the page is empty.
With an anchor, `offset` is returned for display only. The Members list uses
`afterId` for Next and plain `offset` for Previous and older links. No backward
cursor is needed until a measurement shows one.

## Register and collect

`POST /members/register-and-collect` creates the member, the membership, its first
period and the cash settlement in one transaction.

- The site, plan, cash PIN policy and same-key replay record are read in one
  selection shared by the PIN gate and the write. Only when it finds no site and
  plan does a separate `idempotency_replay` lookup keep a replay answerable.
- The replay decision runs after the PIN check and under the organization mutex.
  A same-key replay rereads the stored result and never collects cash again.
- The membership command record and audit row are written in the same statement as
  the period's record. A paid registration runs 10 traced application statements
  without the PIN gate, 11 with it, and 8 for a free plan.
- Payment and settlement stay separate statements, because their triggers and
  insert policy must see the rows written before them.
- A new receipt is built from the rows the write returned. See
  [receipts](payments.md#receipts).

### Recover a registration receipt

`GET /members/register-and-collect/receipt` reads a recorded registration with the
original `Idempotency-Key`. It is limited to the submitting actor, the organization
and the current registration and site permissions.

- `unconfirmed` does not prove that no write occurred. An existing paid
  registration without a payment also returns `unconfirmed`.
- The `registration_receipt_lookup` operation runs after the credential and
  organization checks: one statement when the registration record is missing, two
  when it matches and current site permissions pass. Its span records no
  idempotency key or receipt field.
- Keep the two reads separate unless one query proves the same current-site
  authorization before it selects receipt fields, and is measurably faster.

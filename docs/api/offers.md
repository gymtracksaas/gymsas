# Offers API notes

An offer lowers the price of chosen membership plans for new members, renewals or both. The
shape is in the [contract](../customer-domain-api-contract.yaml); shared rules are in
[Domain API notes](../api-notes.md).

## Routes

| Route | Who | Result |
| --- | --- | --- |
| `GET /offers` | Owner; staff with `plans.read` at one assigned site | Page of offers |
| `POST /offers` | Owner | `201 { id }` |
| `PUT /offers/{offerId}` | Owner | 204, every value replaced |
| `PUT /offers/{offerId}/state` | Owner | 204, `active` starts and `ended` stops |
| `DELETE /offers/{offerId}` | Owner | 204 |

- The Owner reads every offer. Other staff must send `siteId` and read only the active ones.
  RLS lets staff of the gym read the two tables; the API keeps planned and ended offers from
  them.
- Writes need an active gym and are refused by the API and by RLS for every other role.
- Copying an offer is a new `POST` with the values of the old one. There is no copy route.

## State

The state is calculated at each read. No job changes it.

| State | When |
| --- | --- |
| `ended` | The Owner stopped it, or its last day is over |
| `active` | Its first day has come |
| `planned` | Its first day is later, or it has none |

- Both days are included, in the time zone of the site in `siteId`, or of the gym without it.
- Starting an offer sets its first day to today, also when a later day was planned. Stopping is
  final: an ended offer cannot be started or changed, only copied.
- Asking again for the current state changes nothing and writes no history line.

## Price

- `price` is a special price, `amount` is taken off, `percent` is 1 to 99 and uses the rounding
  of [one total before paying](payments.md#one-total-before-paying): down to the centime.
- The result must be above 0 MAD and below the price of the plan, for every chosen plan. If
  not, nothing is saved and `400 OFFER_PRICE_INVALID` gives the names in `planNames`. A free
  plan can have no offer.
- When a plan price changes later, `offerPriceMinor` is recalculated. It is null when the rule
  above no longer holds.
- An offer has 1 to 50 plans of the same gym. A plan of another gym is a 404.

## At the payment

- **Asked for:** `include=offers` gives the offers of a new member when no site is chosen yet,
  `memberId` those of a member at their own site, and `siteId` those at one site. All need
  `memberships.create`. A member at a site the caller cannot use has no offers.
- **Proposed:** `GET /membership-plans` with one of these keys and the renewal options give each plan
  its `offers`, each with its own [quote](payments.md#one-total-before-paying). Only offers
  active today at the site, for this plan and this member, with a price above 0 MAD and below
  the normal one.
- **Order:** the lowest price first, then the one that ends first, then the oldest. The first is
  the best one.
- **New or renewal:** a member with another membership that is not cancelled, or created by an
  [import](member-imports.md), is a renewal. Everyone else is new, also after a first membership
  cancelled by mistake.
- **Chosen:** registration, a new membership and a renewal accept `offerId` with the
  `quoteVersion` of that offer. `price` keeps meaning the normal price. `offerId` with
  `priceChange`, or without `quoteVersion`, is a 400.
- **Checked again:** when the offer no longer gives the confirmed total, nothing is saved and
  `200 { membershipChanged }` gives the current total and the offers left.
- **Saved:** `membership_periods` keeps the reduced price, the offer, its name and the normal
  price. The trigger calculates them again and refuses any other price. The membership keeps the
  normal price, so the next one starts from it.
- **Non payé:** the reduced amount stays owed after the offer ends, and is collected as it is. An
  amount recorded without an offer never gets one, and a price cannot be changed on top of an
  offer (409).
- **Result:** the Owner reads `uses` and `collectedMinor`: the payments of the offer that are not
  cancelled, and their money. An amount still unpaid is not a use.
- An offer that was applied can be stopped, not deleted (409).

## History

Each real change writes one `plan` line: `offer.created`, `offer.updated`, `offer.started`,
`offer.stopped` or `offer.deleted` ([history](history.md)).

## Web page

`/dashboard/promotions` makes one `GET /offers` read of 25 offers. Opening the form adds one
`GET /membership-plans` read; prices are calculated in the browser. Saving, starting, stopping or
deleting is one write, then the page reads its list once more. The two `PUT` routes and `DELETE` answer 204
without a body, and the web client accepts that.

The result of each offer comes with the list. An offer that was used cannot be deleted there.

### Payment forms

- Registration, a new membership and a renewal select the best offer. Staff can pick another one
  or « Sans promotion ». Another price can be written only without an offer.
- Registration and renewal make no extra request: the offers come with the plans. The registration
  screen keeps these plans for up to 5 minutes between two registrations, so a new offer can be
  missing from the list until then. The API always checks the offer when it saves. Choosing a
  member in the list of a new membership adds one `GET /membership-plans?memberId=` read. If it
  fails, the form says so, offers a retry and keeps the normal price.
- When the offer changed, nothing is saved. The form shows the new total before a new attempt. A
  retry after a lost answer sends the same offer.
- Correcting a payment that also cancelled its membership never keeps the offer, even for the
  same plan. The dialog says it first. A membership recorded as unpaid and paid later keeps its
  offer and its reduced price, because its terms do not change.
- A receipt shows the normal price, the reduction and the offer name.

## Cost

One request and one transaction for each action, gate and scope included:

| Action | Statements |
| --- | --- |
| Read a page | 3 (`offers_list`) |
| Create | 6 (`offer_plans_read`, `offer_save`) |
| Change | 7, or 6 without a real change (`offer_read`, `offer_plans_read`, `offer_save`) |
| Start or stop | 6, or 4 when already done (`offer_read`, `offer_state_save`) |
| Delete | 5 (`offer_delete`) |
| Read the plans or the renewal options with offers | no extra statement |
| Pay with an offer, or answer `membershipChanged` | 1 more (`plan_offers_read`) |

Migrations `20261230233000` and `20261231013000` must be applied before the API that uses them.

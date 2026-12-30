# Offers API notes

An offer lowers the price of chosen membership plans for new members, renewals or both. The
shape is in the [contract](../customer-domain-api-contract.yaml); shared rules are in
[Domain API notes](../api-notes.md). Applying an offer at the payment is
[#828](https://github.com/gymtracksaas/gymsas/issues/828).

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

## History

Each real change writes one `plan` line: `offer.created`, `offer.updated`, `offer.started`,
`offer.stopped` or `offer.deleted` ([history](history.md)).

## Web page

`/dashboard/promotions` makes one `GET /offers` read of 25 offers. Opening the form adds one
`GET /membership-plans` read; prices are calculated in the browser. Saving, starting, stopping or
deleting is one write, then the page reads its list once more. The two `PUT` routes and `DELETE` answer 204
without a body, and the web client accepts that.

## Cost

One request and one transaction for each action, gate and scope included:

| Action | Statements |
| --- | --- |
| Read a page | 3 (`offers_list`) |
| Create | 6 (`offer_plans_read`, `offer_save`) |
| Change | 7, or 6 without a real change (`offer_read`, `offer_plans_read`, `offer_save`) |
| Start or stop | 6, or 4 when already done (`offer_read`, `offer_state_save`) |
| Delete | 5 (`offer_delete`) |

Migration `20261230233000` must be applied before the API that uses it.

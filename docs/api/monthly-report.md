# Monthly report

The numbers of one month for a gym, for each site and for all sites. This page defines every
number. The code follows it, not the other way round.

## Request

`GET /monthly-report?month=YYYY-MM` with `X-Organization-Id`. Only the Owner can read it; anyone else
gets `403`. A bad month or a month that has not started gets `400`. The answer is
`{ month, finished, sites: [{ id, name, report }], total, hasInsurance, previous }`. `finished` is
false while the month is running. One request is one short read in the `heavy` lane: the access statements and one call of
`private.monthly_report`, which checks the Owner again. Every number comes from
`private.monthly_report_events`, with one row for each event, so a list behind a number can use the
same rows.

- **Comparison:** `previous` is the month before, with the same numbers. While the month is running,
  it holds only the same number of first days, in `previous.days`: on the 10th, the first 10 days.
  A shorter month before is compared whole. Both months come from one statement.
- **Lists:** `GET /monthly-report/list?month=&number=&siteId=&item=&offset=` gives the lines behind a
  number, newest first, 50 per page. `count` and `amountMinor` are the number of the report and
  `lines` the number of lines. A payment and its cancellation in the same month are two lines. `item`
  keeps one plan, fee, offer or departure reason. Another gym's site gets `403`.

## Files

`POST /monthly-report/file` with `{ month, siteId?, format: "pdf" | "csv" }` answers the file. Only the
Owner can ask for it. Another gym's site gets `403`.

- **Same numbers:** both files use the answer of `GET /monthly-report` through
  `reportFileSections`, with the month before. Nothing is calculated again.
- **Content:** the PDF has the gym's name and logo, the month, the site, the definitions and, for a
  running month, **Mois en cours**. No file has a member's name. A logo that cannot be read within
  2 seconds is left out.
- **Pages:** the definitions stay together with their heading and move to a new page when they do not fit.
  A value that is not available shows **Non disponible** across its count and amount columns.
- **CSV:** UTF-8 with a byte order mark, `;` and decimal commas for French Excel. Each line repeats the
  month and the site.
- **History:** `settings.report_downloaded` is saved before the file is sent. If that fails, no file is
  sent. Nothing is stored.
- **Work:** one short read in the `heavy` lane, the file outside any transaction, then one short write.

`pdfkit` draws the PDF, because it shapes Arabic letters and needs no browser. `bidi-js` orders text
that mixes Arabic and Latin letters. The font is IBM Plex Sans Arabic, which has both. They add about
0.7 MB of code and 0.5 MB of fonts to the API, loaded at the first PDF and not at the start.
`apps/api/bundle.mjs` copies the fonts to the deployed function.

## Rules for every number

- **Month:** from 00:00 on the first day to 00:00 on the first day of the next month, on the clock
  of each site. A payment at 00:30 on the 1st in Casablanca is in the new month.
- **End of the month:** that last midnight, or now while the month is running.
- **Past values only:** a number uses saved events and their dates. It never uses today's price,
  site, archive state or unpaid state, so a finished month does not change. Only the name of a
  plan is today's name.
- **Site:** the site of that day. A member's past site comes from `app.member_site_moves`: the
  first move after the moment tells where the member was. Without a later move it is the current
  site. `memberships.site_id` and `membership_periods.site_id` follow a move, so they are not used.
- **All sites:** the sum of the sites. It is never calculated another way.
- **Detail:** memberships, insurance and fees are the lines of the same payments. They add up to
  the collected amount and are never added to it.
- **Not income:** imported coverage, the opening cash and the cash added to a drawer.
- **Not available:** a month that ended before the app saved a value gives `null`, never `0`.
- **Money:** whole centimes, as a string.

## Numbers

| Number | What counts | Day | Site |
| --- | --- | --- | --- |
| Collected | Payments minus cancellations | `received_at` of the payment, `reversed_at` of the cancellation, as in Caisse | Site that collected |
| Memberships | The `membership`, `discount` and `supplement` lines of those payments, by plan | As collected | Site that collected |
| Insurance | The `insurance` lines | As collected | Site that collected |
| Fees | The `fee` lines, by fee | As collected | Site that collected |
| Offers | Number of payments made with the offer, and the money of their membership lines minus cancellations | As collected | Site that collected |
| Money given back | `returned` cash movements | Day of the return | Site of the drawer that gave it, or the site that collected when it was given outside a drawer |
| Still to give back | Cash still held at the end of the month for a cancelled or replaced payment | End of the month | Site that collected |
| Unpaid | Periods recorded before the end of the month, with a price, not cancelled and not paid at that moment. A payment already cancelled at that moment does not count as paid | End of the month | Member's site at that moment |
| Unpaid, archived members | The same, for members archived at that moment. Never added to unpaid | End of the month | Member's site at that moment |
| Registrations | New members. Imported members are counted apart | Day the member was created | Member's site at that moment |
| Renewals | A new membership of a member who already had one, also an imported one | Day it was recorded | Member's site at that moment |
| Memberships by plan | First memberships and renewals recorded in the month, the most popular plan first, whatever its money | Day it was recorded | Member's site at that moment |
| Returns | **Réactiver** | Day of the return | Member's site at that moment |
| Departures | Archives that confirm **Ne revient pas**, by reason, once each time | Day of the archive | Member's site at that moment |
| Automatic archives | Archives of the nightly job. Never added to departures | Day of the archive | Member's site at that moment |
| Cash differences | First count minus expected cash of closed sessions. The count is the number of sessions with a difference | Day of the closing | Site of the session |

## Choices

- **A cancellation** counts in the month when it was made. The month of the payment does not change.
- **A late payment** is money of its day. It is not a renewal and not a second sale of the plan.
- **A cancelled membership** stays in the registrations, renewals and plans of its month. Only the
  money of the cancellation's month changes.
- **A corrected payment** is not a second sale. When a replacement payment creates a new membership,
  that membership is not counted. If the correction was made before the end of the month, the sale
  counts for the corrected plan.
- **Imported coverage** is never a sale, a renewal or unpaid.
- **Another period of the same membership** is not a renewal. Only its money counts.
- **An archive by hand without Ne revient pas** is neither a departure nor an automatic archive.
- **A free membership** is a sale of its plan with no money, and is never unpaid.
- **A cancellation made before the app followed the cash** has no known amount to give back. It is
  not in still to give back. Its return, when recorded later, counts as money given back.
- **An unpaid period cancelled before its date was saved** is left out of every month.

## When each value starts

`private.report_sources` keeps the first moment of each value that the app did not always save. The
migration sets it to the first saved event, or to its own time when there is none yet.

| Source | Numbers |
| --- | --- |
| `archives` | Returns, automatic archives, unpaid of archived members |
| `departures` | Departures |
| `cash_returns` | Money given back, still to give back |
| `cash_sessions` | Cash differences |
| `unpaid` | Unpaid, unpaid of archived members |
| `offers`, `insurance`, `fees` | The detail of the same name |

A number is available when the month ended after that moment.

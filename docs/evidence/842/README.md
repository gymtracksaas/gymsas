# Cash session (#842) disposable acceptance evidence

Captured on 31 December 2026 using an isolated PostgreSQL 17.12 database, local built API/web, and Chromium 158 under Playwright 1.66.1. All names and amounts are synthetic. No shared DEV or production data was accessed or changed.

- [Blind count before confirmation](proof-cash-session-blind.png)
- [Persisted count and required discrepancy reason](proof-cash-session-difference.png)
- [Closed owner session with −100 MAD discrepancy](proof-cash-session-count.png)
- [Generic insufficient-cash message](proof-cash-return-insufficient.png)
- [Recipient's confirmed return, 100 MAD addition, and zero final drawer](proof-cash-return-confirmed.png)

Two real browser journeys passed (25.6 seconds total including harness startup/cleanup). The first collects three 800 MAD payments, closes with a 100 MAD discrepancy and adds a fourth payment to a new session. The second authorizes a 200 MAD refund, signs in as the named manager, refuses the initial 100 MAD balance, records a 100 MAD addition and confirms the return before counting 0 MAD.

## Observed request budget

Actual isolated API trace measurements; these count client-visible database statements including scope/identity statements. Trigger-internal work is not an additional client round trip. These are ranges, not p95 or production benchmarks.

| Request | Samples | DB statements/request | Observed ms |
| --- | ---: | ---: | ---: |
| Read own/site session | 14 | 3 | 12.1–56.2 |
| Prepare opening | 1 | 4 | 53.7 |
| Save count | 2 | 4 | 17.2–18.8 |
| Save discrepancy note | 1 | 4 | 18.1 |
| Authorize return | 1 | 5 | 42.5 |
| Confirm return (including refusal/opening) | 3 | 5 | 15.6–18.0 |
| Record addition | 1 | 4 | 20.1 |
| Existing payment correction read | 2 | 5 | 85.9–226.3 |
| Existing collection | 5 | 10 | 64.0–180.9 |

Each action makes one POST, followed by an authoritative page revalidation. The standard session page performs one session GET; a payment-linked authorization also reads its existing correction resource. The old payment path adds no API request or separate application-side DB query. Real PostgreSQL concurrency and export assertions are in the integration suites.

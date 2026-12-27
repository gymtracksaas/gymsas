# Authentication API notes

Who the caller is: tokens, sessions, first password change and password recovery.
Shared rules are in the [API index](../api-notes.md). Session limits are owned by
[architecture](../agents/architecture.md#session-expiry).

## Tokens and gate errors

| Situation | Answer |
| --- | --- |
| Missing, malformed, invalid or expired bearer token | `401` |
| Session logged out, revoked, past a limit or owned by someone else | `401` `SESSION_INVALIDATED` |
| Signing keys or verifier configuration unavailable | `503` `AUTH_SERVICE_UNAVAILABLE`, reported as `SERVICE_UNAVAILABLE` by customer-domain routes, so the session is kept |
| Credential gate lookup failed | `503` `CREDENTIAL_STATUS_UNAVAILABLE`, or `SERVICE_UNAVAILABLE` where the route uses the customer error shape |

Member and membership details, period reads, receipts, payment summaries, renewal
options, deadline exports and staff detail reads check credentials before they
validate input, and reuse that identity transaction for authorization and data.
Customer-domain writes check the live gate inside their single write transaction,
before input validation, the organization lock and permission checks.

## Session activity

`GET` and `POST /session/activity` answer
`{ idleRemainingMs, absoluteRemainingMs }` for the caller's own session, with
`private, no-store`.

- `GET` only reads the remaining times. The browser uses it when its local
  deadlines are missing or unusable.
- `POST` takes no body and records that the signed-in person is using the app. It
  is the only route that renews a session. It stores at most one time per five
  minutes and never moves the 8-hour limit.
- An ended session answers `401` `SESSION_INVALIDATED`.

## Onboarding and first password change

`GET /v1/me/onboarding` returns
`{ credentialState, canChangePassword, nextStep, organizationStatus, expiresAt }`.
It and the two password routes below stay reachable while a temporary password
blocks business access. The guard still verifies the token and the session.

- **`POST /v1/me/password-change`** takes only `{ newPassword }`.
- **`POST /v1/me/password-change/resume`** takes `{}`. It verifies the provider
  receipt for the principal, matches generation, operation and mutation against
  the Owner or staff anchor, then completes the gate, sets the cutoff, clears the
  marker and audits atomically. It never sends a second provider password write.
- Both return `201 { changed: true, sessionValidAfter: <unix_seconds> }`.
  `sessionValidAfter` is the persisted `invalid_before` second, returned by the
  same `UPDATE ... RETURNING` statement.
- Both refuse a session that was not signed in with a password:
  `403 PASSWORD_SIGN_IN_REQUIRED`.

After completion, a new Owner continues with the
[first site](organizations.md#first-owner-provisioning).

## Sign-in emails

`ResendCredentialMailService.sendCredential` sends the temporary password in
French. `recipient` chooses the text: `owner` for the first Owner of a gym,
`staff` for a staff creation or reissue. A resend uses the same text.

- Both give the sign-in address, the temporary password, the 72 hours and the
  duty to change it. The Owner text adds the first site. The staff text names the
  gym and says to tell its owner when the message is unexpected.
- The Owner text names no contact until #651 chooses one that is read.
- Text and HTML carry the same information. The password is in the body only,
  never in the subject, a header or a log. A gym name is escaped in HTML and cut
  at 60 characters in the subject.

## Password recovery by email

Owners, staff and Platform Admins recover a password through two public routes
([contract](../password-recovery-api.yaml)). The web screens are
`/forgot-password` and `/reset-password`; each posts to its own `…/submit` relay,
so the browser never calls the API or the provider and never receives a session.

`POST /password-recovery` answers `202` for every address before it looks the
account up. The work after the answer runs under `waitUntil` and is not retried:

| Account | Email |
| --- | --- |
| Active | Reset link |
| Temporary password pending or expired | Notice to ask the gym owner or Gymtrack for a new one, without a link |
| Access revoked everywhere, disabled at the provider, unknown or without Gymtrack access | None |

The link is `<origin of MAIL_LOGIN_URL>/reset-password#<secret>`; the request's
host is never used. The secret is in the URL fragment, the page removes it from
the address bar, and opening the page calls nothing. The provider keeps only the
newest link for an account and accepts it once.

`POST /password-recovery/complete` checks the password rule, spends the secret,
checks the account again, sets the password at the provider, moves the stored
session cutoff of a completed first sign-in and then ends all provider sessions.
The recovery session stays inside the API.

- A refused or unchanged password after the secret was spent says that a new link
  is needed. An unconfirmed provider write or cutoff write answers
  `OUTCOME_UNKNOWN`, never success.
- Moving the cutoff is the only change a completed credential gate accepts from
  its own account: a later `invalid_before`, with every other column unchanged,
  inside a transaction that sets `gymtrack.credential_recovery_self`. Access
  tokens issued before it are refused on their next request.
- Ending the provider sessions also stops their access tokens: the API refuses a
  token whose session no longer exists, with or without a stored cutoff.
- A password reset done directly at the provider does not move the cutoff.

Limits per email, per network address and in total are shared by all API
instances through `private.demo_request_rate_limits` under `password-recovery:`
buckets. Reaching the total limit logs and reports `TOTAL_LIMIT_REACHED`.
Delivery problems are reported as `LINK_NOT_ISSUED`, `MAIL_REJECTED`,
`MAIL_UNKNOWN`, `MAIL_UNAVAILABLE` or `DELIVERY_FAILED`, and completion problems
as `CUTOFF_NOT_MOVED` or `SESSIONS_NOT_ENDED`, all under the error category
`password_recovery`.

The API needs `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`,
`MAIL_FROM` and `MAIL_LOGIN_URL`; without them recovery answers `503`. The
per-address limit sees the visitor only when `DEMO_REQUEST_RELAY_SECRET` matches
in the API and web deployments; otherwise all visitors share the web server's
address. `DEMO_REQUEST_TRUSTED_PROXY_HOPS` applies as it does to demo requests.

Apply the migration, then deploy the API, then the web; reverse the order on
rollback. An API without the migration answers `OUTCOME_UNKNOWN` when it cannot
move a cutoff.

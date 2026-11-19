# GYM-73 — Temporary-password onboarding security contract

Status: **Security design contract with GYM-78 and GYM-79 implementation resolutions recorded.** Hosted Auth, mail delivery, database application and restricted-runtime PostgreSQL acceptance remain unverified.
Owner: GYM-73 (design gate). GYM-78/79 implementation and the cutover work in GYM-87 are separate delivery gates.

## Authority, baseline and evidence

- [GYM-73](https://linear.app/egawilldoit/issue/GYM-73) owns this design gate; parent [GYM-71](https://linear.app/egawilldoit/issue/GYM-71).
- [Round 1 confirmed decisions Q1–Q14](https://linear.app/egawilldoit/document/gymtrack-sprint-2-round-1-confirmed-decisions-q1-q14-b36a036e188a) is the approved business reference.
- Companion design: `docs/architecture/sprint2-organization-onboarding-lifecycle.md`
  (GYM-72, on `feat/72-organization-lifecycle-onboarding`, **not yet on `develop`**).
  GYM-72 hands decision **D10** to this ticket.
- Source inspection baseline: latest fetched `origin/develop`,
  `16bc1f9e6b0d4a7c7e67539a805f65108b792f13`. This ticket's `14d71289` is historical.
- **Confirmed (do not reopen):** Q2 — the approved Owner receives a **temporary password by
  email to the submitted address** with a **mandatory password change on first login**;
  Q8 — employees receive a temporary password by email and must change it on first login;
  Q3 — Admin approves in the dashboard, not via an email link; Q12 — exactly one protected
  Owner per organization; Q6 — only Owner, staff and Platform Admin log in in Sprint 2.
- **Explicitly rejected here:** requiring a strictly single-use login. Q2/Q8 require a
  mandatory change, not single use. Strict one-use is recorded as optional hardening (D2),
  and is not a blocker.
- **Explicitly rejected here:** silently replacing the emailed password with a magic link.

Evidence levels used: **SOURCE VERIFIED** (installed package/SDK type or repository source),
**LOCAL TESTED** (a command was run in this worktree), and provider-documentation citations.
Nothing in this document is **CI VERIFIED**, **DEV VERIFIED** or **PRODUCT APPROVED**.
No command in this document was run against Supabase, hosted DEV, a mail provider or PROD.

---

## 1. Capability matrix — native vs custom, with verification

One claim per row. "Installed SDK" means the bytes actually resolved in this checkout.

| Capability | Native / Custom | How this was verified |
|---|---|---|
| Admin user creation | **Native.** `GoTrueAdminApi.createUser`, `POST /auth/v1/admin/users`, service-role only. | Source: `node_modules/.pnpm/@supabase+auth-js@2.117.2/node_modules/@supabase/auth-js/src/GoTrueAdminApi.ts:480`; type `dist/module/GoTrueAdminApi.d.ts:330`. Installed version from `pnpm-lock.yaml:1544` (`@supabase/auth-js@2.117.2`). Docs: `https://supabase.com/docs/reference/javascript/auth-admin-createuser` (fetched; not executed against a provider). |
| Admin-set password | **Native.** Set `password` on create or `updateUserById`. | Source: `src/GoTrueAdminApi.ts:480,784`; `AdminUserAttributes` inherits `password` from `UserAttributes` (`dist/module/lib/types.d.ts:450`, `:465`). |
| `email_confirm` (mark address confirmed without a click) | **Native.** `email_confirm?: boolean`, service-role only. | Source: `dist/module/lib/types.d.ts:487-491`. SDK note (`GoTrueAdminApi.ts:471-475` area): `createUser()` does **not** send a confirmation email. |
| Forced / flagged password change (`must_change_password`) | **Custom. Does not exist.** | `grep -rn "must_change_password\|force.*change" .../auth-js/dist/module` → no match. `AdminUserAttributes` fields enumerated from `dist/module/lib/types.d.ts:465-544` (`user_metadata`, `app_metadata`, `email_confirm`, `phone_confirm`, `ban_duration`, `role`, `password_hash`, `id`, plus inherited `password`/`email`/`phone`/`current_password`/`nonce`). No gate field. |
| Password expiry | **Custom. Does not exist.** | Same enumeration; no expiry field. Provider enforces strength/length/leaked-list only (`https://supabase.com/docs/guides/auth/password-security`, fetched, not executed). |
| Session invalidation | **Partial.** `auth.admin.signOut(jwt, scope)` with `scope ∈ {'global','local','others'}`. The Admin variant takes the **user's own JWT**, not the user id. `ban_duration` is available on `updateUserById`. | Source: `dist/module/GoTrueAdminApi.d.ts:61`; `SIGN_OUT_SCOPES` in `dist/module/lib/types.d.ts:2052-2053`; ban field `dist/module/lib/types.d.ts:499-510`. |
| Admin sign-out **by user id** (no user JWT) | **Not available in the installed SDK.** | `GoTrueAdminApi` public surface enumerated from `dist/module/GoTrueAdminApi.d.ts` lines 61/129/249/330/356/430/575/608. No `signOut(userId)`. |
| Recovery-link email | **Native, but it is a link/OTP, never a password.** `resetPasswordForEmail`; `admin.generateLink({type:'recovery'})`. | Source: `dist/module/GoTrueClient.d.ts:2143`; `dist/module/lib/types.d.ts:808,833,859`. |
| Email templates | **Native but insufficient for Q2/Q8.** Template variables are `ConfirmationURL`, `Token`, `TokenHash`, `SiteURL`, `RedirectTo`, `Data`, `Email`, `NewEmail`, … — no plaintext password variable. | `https://supabase.com/docs/guides/auth/auth-email-templates` (fetched; not executed). Template/`mailer_*` keys via the Management API are the same set. |
| SMTP / provider delivery | **Two separate channels, not one.** (a) **Auth mailer** — native plumbing: Supabase Auth renders and sends its own templates (confirmation, recovery, invite, email change) through the project's SMTP configuration. (b) **Application sender** — **does not exist**: nothing in this repository sends mail, so there is no transport, credential or template for an application-generated message. | Repo: `grep -rni "smtp\|mailgun\|resend\|sendgrid\|postmark" apps/` → no application match. `supabase/config.toml` ships the local-only template/config surface for the **Auth** mailer only. |
| `inviteUserByEmail` | **Native, sends an invite *link*, not a password.** | Source: `src/GoTrueAdminApi.ts:230`. |

### 1.1 The load-bearing gap (CRITICAL capability finding)

**Supabase Auth has no native way to deliver a plaintext temporary password.** Its mailer
renders templates whose injectable values are links, tokens and `.Data` (user metadata);
there is no password variable, and `createUser` explicitly sends no email at all. `.Data` is
renderable, so smuggling a password through user metadata is *technically* possible and is
forbidden here on security grounds — it would persist a live credential in user metadata and
in provider mail history, and it is not a credential-delivery contract. Therefore, under the
confirmed Q2/Q8 design:

1. The **password must be generated by our trusted server** and handed to the provider
   through `createUser`/`updateUserById`.
2. A **new, application-owned mail integration** must send the plaintext password to the
   submitted address. It cannot be Supabase's Auth mailer.

Those are two delivery channels, and configuring one does not configure the other:

| Channel | Who renders and sends | Who configures it | What it can carry | Exists today |
|---|---|---|---|---|
| **Auth mailer** | Supabase Auth, from its own templates | the hosted project's SMTP settings (plus the redirect allow-list) | links, OTP tokens and template `Data`. No password variable exists; putting one in `Data` is forbidden, not impossible | provider-side plumbing; no project values in this repository |
| **Application sender** | our API, from our own template | a server-only provider credential and sender identity, delivered by the config repository | the temporary password, and only inside that message | **nothing** — no transport, no credential, no template |

A **shared SMTP provider account** can serve both channels: one provider relationship, two
independently configured senders (the Auth project's SMTP settings and the API's own
transport credential). Sharing the account does not make the channels interchangeable, and
configuring the Auth mailer alone still leaves the application sender unimplemented.
Choosing each channel's provider is **D5a** and **D5b**; both were recorded by the product
owner on 2026-10-22 (§7.1). This section fixes what each channel is responsible for.

This is the central custom component of this contract. The current repository has **no**
mail integration and **no** Auth admin credential (see §2).

### 1.2 What this means for "one-time" and "expiry"

Native Supabase has **no** one-time login and **no** password expiry. Section 3 supplies a
server-enforced gate for the mandate in Q2/Q8; §4 supplies rotation for retry. Strict
one-time delivery remains unproven and is treated as optional hardening (D2), not a
precondition.

---

## 2. Trusted server boundary

**Where the Auth admin (secret) key lives.** Only inside the **NestJS API process**. The
existing runtime configuration mechanism is `@nestjs/config`
(`ConfigModule.forRoot({ isGlobal: true })`, `apps/api/src/app.module.ts:17`), which reads
process environment; locally from `apps/api/.env` (see `apps/api/.env.example`). The new
value is added as a **server-only** variable:

```
# apps/api/.env.example — placeholder only; never a real value in source.
# Supabase Auth secret key. Server-only. NEVER use in web, NEVER prefix NEXT_PUBLIC_.
SUPABASE_SECRET_KEY=<placeholder-server-only>
```

`apps/api/.env.example:7-8` already states "Never use the service-role key here" for
`SUPABASE_PUBLISHABLE_KEY`; this contract preserves that split and adds the secret strictly
on the API side. Hosted delivery of the value is owned by the config repository
(`trackgym101/-gymsas-config`, target `main`), not by this MR.

**How it is read.** A dedicated, injectable credential service reads it once through
`ConfigService.get<string>('SUPABASE_SECRET_KEY')` and fails closed (503 `AUTH_UNAVAILABLE`,
mirroring `CurrentAuthAccountService.authUnavailable`,
`apps/api/src/owner-invitations/current-auth-account.service.ts:74-80`) when absent. It
never exposes the value on a property readable by a controller.

**A second, distinct secret.** The application sender of D5b needs its own credential — a
provider API key or SMTP password — with a different blast radius from the Auth secret key.
It is a **separate** server-only variable (`MAIL_TRANSPORT_API_KEY` or the provider's
equivalent), delivered by the same config repository, read through the same fail-closed
credential service, and never reused as the Auth key or vice versa. The Auth mailer's own
SMTP credential (D5a) is configured on the hosted project and never enters this repository.

**Why it never reaches the browser, logs, audit or issue.**

- **Browser:** the web app only ever holds `NEXT_PUBLIC_SUPABASE_URL` /
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`apps/web/src/lib/supabase/{client,server}.ts`).
  The secret has no `NEXT_PUBLIC_` form and is not imported by `apps/web`.
- **Logs / error reports:** the credential service never logs request or response bodies;
  provider errors are mapped to the sanitized envelope of §2.1, never re-thrown raw
  (see `apps/api/AGENTS.md`: "Never expose raw SQL/provider errors, credentials or false
  write success").
- **Audit payloads:** `AdminAuditService.record` stores `metadata` verbatim
  (`apps/api/src/admin-provisioning/admin-audit.service.ts:18-25`). Credential events audit
  only opaque ids (`auth_user_id`, operation id, generation, delivery attempt id) — never
  the key and never the password.
- **Linear / review output:** this MR contains placeholders only; no live value exists in
  the ticket, the branch or this document.

**Alternative considered and not chosen for Sprint 2:** a Supabase Edge Function holding
the key. Rejected because the repository ships no Edge Function, it would add a second
deployable and a second secret environment, and the API is already the trusted server
boundary that verifies identity and owns the membership transactions. (D8)

### 2.1 Error and redaction contract

- The temporary password exists only in the provider call and in the one application-sender
  message of D5b. It is never **stored** in an Auth template definition, user or app
  metadata (`.Data` could render a string, which is exactly why using it for a credential is
  forbidden), logs, audit payloads, Linear, this contract, or any durable record; the
  operation row keeps only an opaque delivery-intent status.
- One generic public error for credential operations; no provider error code, no email
  existence signal, no password echo.
- Never return a generated password in an HTTP response, log line, audit row, trace or
  screenshot. The only consumer of the plaintext is the mail-provider call.
- Forbidden in any audit/observability payload: the secret key, the generated password,
  the mail provider credential, the raw Auth/user error body, the full JWT.

---

## 3. The `must_change_password` gate

### 3.1 Persistent state

New **private** table (names indicative; exact DDL belongs to GYM-79 under the migration
runbook), e.g. `private.credential_gate`:

| Column | Meaning |
|---|---|
| `auth_user_id uuid PRIMARY KEY` | The protected identity (one gate per identity). |
| `generation integer NOT NULL` | Monotonic credential generation. Incremented on every (re)issue. |
| `state text NOT NULL` | `change_required` \| `completed` \| `revoked`. |
| `organization_id uuid` | The org whose onboarding set the gate (diagnostic; not the authority). |
| `issued_at`, `expires_at timestamptz` | Issue window (expiry policy D1). |
| `invalid_before timestamptz` | Any access token with `iat <= invalid_before` for this identity is refused. |
| `completed_at timestamptz` | Set with the verified change. |
| `operation_id uuid` | Links to the provisioning operation and delivery intent (§4). |

**Why Postgres and not `user_metadata`/`app_metadata`.** `raw_user_meta_data` is
client-writable via `updateUser` and is echoed into the access token; `app_metadata` is
service-role-only but is a point-in-time copy inside the JWT, so a refreshed or already
issued token carries a stale value. A gate read from a stale token is not enforcement.
The DB row is read live on every request.

RLS/grants (to be authored in the implementing ticket, not here): FORCE RLS, no grants to
`anon`, `authenticated` or `service_role`, and narrow `gymtrack_runtime` grants; the gate
table is never exposed to the browser.

### 3.2 Who sets and clears it

- **Set** by the credential/orchestration service at provisioning time, in the same DB
  transaction that creates the Owner membership and the delivery intent. Auth and mail
  calls are outside that transaction (no remote calls inside an open transaction —
  `apps/api/AGENTS.md`).
- **Cleared** only by the verified change endpoint (§3.4) after the provider has accepted
  the new password; the clear, the generation check and the session-cut-off all commit
  together.

### 3.3 Which guard enforces it, and the allowlist

Every protected controller in the app already funnels through `SupabaseJwtGuard` — directly
(`me`, `owner-invitation-acceptance`, `admin-*`, `owner-invitations`) or via
`@CustomerDomainHttp()` (`members`, `membership-plans`, `memberships`, `payments`). The gate
is therefore enforced **inside that same choke point** (extend `SupabaseJwtGuard`, or add a
guard that is composed with it in `@CustomerDomainHttp` and each `@UseGuards`), so identity
verification and gate enforcement cannot drift apart. A NestJS `APP_GUARD` is **not**
suitable: global guards run before `SupabaseJwtGuard`, so `request.user` is not yet
available.

Default is **deny**. The gate check reads `private.credential_gate` for `user.id` on the
supplied transaction and rejects with `403 PASSWORD_CHANGE_REQUIRED` unless the route
carries an explicit allowlist marker (e.g. a `@PasswordChangeAllowed()` decorator).

**Exact allowlist while the gate is set** (nothing else, including every business route):

| Route | Why |
|---|---|
| `POST` credential-change (new, e.g. `v1/me/password-change`) | The only way to clear the gate. |
| `GET` onboarding status (new, e.g. `v1/me/onboarding`) | Minimal, server-derived: current required step, selected authorized organization, safe retry state. No PII, no credential, no raw token. Optional `POST` reissue is **disabled** until D3 is approved. |
| `GET /` , `GET /health`, `GET /health/database` | Unauthenticated; not identity-scoped. |
| Web `/logout` | Not an API route; ends the session. |

**Explicitly denied while the gate is set:** `/v1/me/context`, `/members*`,
`/membership-plans*`, `/memberships*`, `/membership-periods*`, `/payments*`,
`/v1/admin/*`, `/v1/staff-invitations/*` and any future `/v1/staff/*`. Decision on
`/v1/me/context` itself is D11; the recommendation is to deny it and use the dedicated
onboarding read, because context already reveals organization names, roles and sites.

### 3.4 The verified change

Chosen path (D9): the **API performs the change**, not the browser client.

1. Guard verifies the JWT and that the gate is `change_required`.
2. Endpoint validates the new password against the provider's configured policy and the
   approved local policy (D13).
3. API calls `auth.admin.updateUserById(user.id, { password })` using the server-held
   secret key.
4. On success, in one DB transaction: `state='completed'`, `completed_at=now()`,
   `invalid_before=now()`, and an audit row with ids only.
5. API cuts sessions: `auth.admin.signOut(<caller's access token>, 'global')` (the installed
   SDK's only admin sign-out form, §1) — and the API independently refuses any token with
   `iat <= invalid_before` (§3.5.6), so correctness does not depend on provider revocation
   being instant.
6. The client re-authenticates with the new password; a fresh JWT is required for business
   access.

Rejected alternative: the browser calls Supabase `updateUser`. The API cannot then prove
the provider accepted the change (only an `updated_at` heuristic), so a client boolean
would become the authority. Rejected.

### 3.5 Bypass enumeration (every path a valid JWT could try)

| # | Path | Outcome under this design |
|---|---|---|
| 1 | Directly minted / forged token | Rejected by `jose` JWKS verification, issuer, audience, subject and `role='authenticated'` (`apps/api/src/auth/supabase-jwt.service.ts:63-78`). Unchanged. |
| 2 | Refreshed session after the gate is set | Token refresh mints a new JWT, but the gate is read from Postgres per request, never from claims. Denied. |
| 3 | Second organization (shared identity) | The gate is **per identity**, so a legitimate pre-existing identity is never given a temp password for a second gym (§5) and therefore never acquires a spurious gate. If an identity genuinely has a gate, it applies to all organizations. |
| 4 | Platform Admin token | The gate applies to **all** identities, including Platform Admins, so an identity carrying a pending change cannot reach `/v1/admin/*`. Platform Admins are pre-existing and never issued temp passwords, so this is a safety default, not a break. (D12) |
| 5 | Expired-then-refreshed token | Refresh yields a valid JWT; the per-request gate still denies. Widening the token lifetime does not widen the allowlist. |
| 6 | Concurrent request racing the change | `invalid_before` is set at completion. A business request whose token was issued at or before completion is refused **even after** the gate flips to `completed` — closing the "attacker with the temp password keeps a live session after the legitimate user changes it" hole. Two concurrent change requests resolve on `generation`: the loser sees the gate already `completed` and is refused. |
| 7 | Deactivated-then-reactivated account | Deactivation is live membership resolution (already per request). Reactivation alone must **not** re-arm or clear the gate: a `completed` gate stays completed and no new temp password is issued unless an admin explicitly resets the password, which **must** create a new `generation` with `invalid_before=now()`. Never reuse a `completed` gate for a new temp password. |
| 8 | Calling Supabase Auth directly (skipping our API) | The user can obtain a JWT, but every business operation goes through the API guard, and business tables grant nothing to `anon`/`authenticated`/`service_role`. Direct provider access therefore reaches only the allowlist. |
| 9 | UI redirect only | Rejected by construction: the guard is the enforcement; the `/start` branch (step below) is presentation. A UI redirect is explicitly **not** enforcement. |

`/start` gains a `must_change_password` destination that outranks invitation and workspace
routing; it is a rendering decision layered on top of the guard, never the guard itself.

---

## 4. The outbox / delivery question

### 4.1 Retry without storing a plaintext password

**The retry never needs the same password.** Every (re)issue **rotates**: generate a fresh
random password, `updateUserById`, increment `generation`, set `invalid_before=now()`, and
mark the prior delivery intent `superseded`. Any earlier email therefore contains only a
dead password. The outbox therefore stores **no plaintext at all** — only an opaque intent.

### 4.2 State machine

```
provisioning_claimed
  → credentials_issued        (Auth user has a password; gate set; intent created)
  → delivery_sent             (mail provider accepted the request)
  → delivered_known           (optional: provider webhook says delivered — only if the
                               chosen provider supports it and the owner approves)
  → password_changed          (verified change cleared the gate)
Failure/terminal: delivery_failed | superseded | revoked | reconciliation_required
```

Transitions:

- `credentials_issued → delivery_sent`: outside the DB transaction, keyed by `attempt_id`
  and fenced by `generation`. A stale worker cannot send for a superseded generation.
- `delivery_failed`: recoverable only by **rotation** (`superseded` + new generation), never
  by resending an old plaintext.
- `reconciliation_required`: process crashed, or Auth accepted but the DB finalize failed.

### 4.3 Idempotency keys

| Scope | Key |
|---|---|
| Provisioning operation | `operation_id` = stable function of (approved application id, operation version). Re-drive returns the recorded outcome. |
| Credential (re)issue | `(auth_user_id, generation)`; `generation` is the fence. |
| Mail attempt | `(auth_user_id, generation, attempt_id)`. |

Same key + same body replays the recorded result; same key + different body conflicts.
Exact-once *email* is not achievable and is not promised — the target is **at most one
usable password**, guaranteed by rotation.

### 4.4 Partial-failure matrix

| Failure | Where the design stops | Invariant held | Recovery |
|---|---|---|---|
| Auth user created, mail failed | `delivery_failed`; org stays `provisioning`; Owner membership exists; gate `change_required` with no delivered password | No usable credential left in the world; no second principal | Rotate on the same `auth_user_id` (never a second `createUser`) |
| Mail sent, DB finalize failed | Intent stuck at `credentials_issued`/`pending`; provider may have accepted | We never sent before the intent row existed | Reconcile the attempt; if the outcome is unknown, **rotate** rather than blind-resend (we hold no plaintext to resend) |
| Membership created, organization provisioning failed | Not possible: org, membership, gate and intent commit in **one** DB transaction, ordered org → membership → gate/intent. Auth + mail are outside it | No orphan membership without its organization | Transaction rolls back; re-drive re-checks state |
| Duplicate submit | Same `operation_id` + same body → recorded receipt; different body → conflict | No duplicate Auth principal, no duplicate Owner (existing partial unique active-Owner index) | Return the recorded outcome |
| Process crash mid-flight | Durable attempt row with lease + `generation` fence; `reconciliation_required` | A stale worker cannot finalize or issue a competing credential | Fresh worker re-reads state, re-checks admin authority/approval, resumes with the same ids |
| Existing email / Auth collision | Fail-closed hold (see §5) | No silent takeover, no ownership attach by email match | Owner-approved reconciliation or support path (D6) |

**Do not** call Auth or the mail provider inside an open DB transaction
(`apps/api/AGENTS.md`); the matrix above is a saga with DB claim → external call → DB
finalize, fenced by `generation`.

---

## 5. Existing accounts and shared identity

The identity provider is global and keyed by email; Gymtrack memberships are per
organization. Three cases:

1. **Email already has a verified Auth user.** Never overwrite the password and never attach
   an Owner membership on an email match — that is account takeover from a public
   Book-a-Demo field. **Fail closed:** approval enters a reconciliation/hold state; no
   organization Owner and no credential change. Policy for resolving it is **D6: owner decision recorded 2026-10-22 — fail closed, no
   attach, no credential overwrite, a verified claim path is not implemented**.
2. **One person staff at two gyms.** Do not issue a second temp password to an existing
   identity. The second gym's membership is added only after the existing user
   verifies/accepts through an approved path; no credential is overwritten. If a temp
   password is ever issued to an identity that already has other-gym access, it must be
   treated as a **credential reset** with global session invalidation and a new gate
   generation. **D7: owner decision recorded 2026-10-22 — no automatic attach, verified reuse deferred.**
3. **Previously deactivated account.** Deactivation does not delete the Auth identity.
   Reactivation must not reset the password and must not clear or re-arm the gate by itself
   (§3.5.7). Any new temp password is a reset and follows the same rotation + invalidation
   rule.

---

## 6. Executable test plan

Each case names the command, the fixture and the expected observable outcome. **AUTOMATABLE
TODAY** = runnable in this environment; **NEEDS PG17** = blocked locally (§6.1);
**NEEDS MAIL DECISION** = depends on **D5b**, the application sender (D5a, the Auth
mailer, is never on the credential path); **NEEDS HOSTED AUTH** = provider round-trip.

### 6.1 Environment limits observed in this worktree (do not report as PASS)

- `pnpm test:database` → exit 1, `Isolated PostgreSQL binaries unavailable; real DB gate
  pending.` (LOCAL TESTED). PostgreSQL 17 binaries do not exist
  (`/usr/lib/postgresql/17/bin` absent; only 14 and 16 are installed).
- Pointing the harness at PG16 makes
  `test/database-security.integration.test.ts` fail its suite:
  `AssertionError: Unsupported PostgreSQL version / 16 !== 17`, 22 tests **skipped**
  (`scripts/db/verify-state.mjs:20-21` hard-codes `serverMajor: 17`; enforced at
  `verify-state.mjs:31`). **BLOCKED, not PASS.**

### 6.2 Positive and negative cases

| ID | Case | Command | Fixture | Expected observable outcome | Class |
|---|---|---|---|---|---|
| T1 | Gate read is default-deny for business routes | `pnpm --filter api exec vitest run src/auth/supabase-jwt.spec.ts` (extended) | Synthetic user with `credential_gate.state='change_required'` | `GET /members` `/membership-plans` `/memberships` `/membership-periods` `/payments` `/v1/admin/*` `/v1/staff-invitations/*` all `403 PASSWORD_CHANGE_REQUIRED`; `/v1/me/context` denied per D11 | AUTOMATABLE TODAY (unit/HTTP with a fake gate reader) |
| T2 | Allowlisted routes pass while gated | same as T1 | Same user | `GET v1/me/onboarding` `200`; `POST v1/me/password-change` reachable | AUTOMATABLE TODAY |
| T3 | Existing valid JWT cannot bypass the gate | `pnpm --filter api exec vitest run --config vitest.config.e2e.ts test/<new-gate>.e2e-spec.ts` | Valid, unexpired JWT minted before the gate was set, gate `change_required` | Business route `403`, not `200` | AUTOMATABLE TODAY |
| T4 | Token issued at/before `invalid_before` is refused after completion | same as T3 | Gate `completed`, `invalid_before = now()`, token `iat` one second earlier | `403` (stale-session hole closed) | AUTOMATABLE TODAY |
| T5 | `/start` routes to the change screen and outranks invitation/workspace | `node --experimental-strip-types --test apps/web/src/lib/auth/start-routing.test.mjs` (extended) | Context with `must_change_password=true` + a pending invitation | Destination = change screen | AUTOMATABLE TODAY |
| T6 | Gate table cannot be read by browser roles | `pnpm test:database` | Disposable PG17, `anon`/`authenticated`/`service_role` | `SELECT` denied; FORCE RLS active; `gymtrack_runtime` has only narrow grants | **NEEDS PG17 (BLOCKED here)** |
| T7 | Direct restricted-runtime insert cannot forge a `completed` gate | `pnpm test:database` | Two independent connections as `gymtrack_runtime` | Forged completion rejected by policy/constraint | **NEEDS PG17 (BLOCKED here)** |
| T8 | Business reads/writes denied at the DB backstop while gated | `pnpm test:database` | Gate `change_required`, valid membership | Rows not returned / writes rejected | **NEEDS PG17 (BLOCKED here)** |
| T9 | Failed mail creates no second principal | `pnpm --filter api exec vitest run --config vitest.config.e2e.ts test/<new>.e2e-spec.ts` | Provider stub forced to fail after the Auth user exists | One `auth_user_id`; retry rotates; no second `createUser` | AUTOMATABLE TODAY (with a fake mail port) |
| T10 | Duplicate submit returns the recorded receipt | same as T9 | Same `operation_id` + body twice; then a different body | Same receipt; then conflict | AUTOMATABLE TODAY |
| T11 | Existing-email collision fails closed | same as T9 | Pre-existing verified Auth user with the submitted email | No Owner created, no password overwrite, hold/reconciliation state | AUTOMATABLE TODAY (fake Auth port) |
| T12 | Real admin create + set password + `email_confirm` | `pnpm dev:api` against hosted DEV (authorized operator) | A disposable synthetic address | Auth user created; `signInWithPassword` with the temp password succeeds | **NEEDS HOSTED AUTH** |
| T13 | Session invalidation on change | same | Same | After change, old refresh/JWT can no longer reach business routes; gate `completed` | **NEEDS HOSTED AUTH** |
| T14 | Real delivery to a controlled mailbox | authorized manual run | Controlled inbox | Mail arrives with the temp password; no secret in logs/traces/screenshots | **NEEDS MAIL DECISION** |
| T15 | Redaction | `grep`/log review on the branch + `pnpm check:api` | — | No password, OTP, secret key or service key in source, logs, audit rows, error bodies or this MR | AUTOMATABLE TODAY |

---

## 7. Decision register

D1–D4, D5a, D5b, D6 and D7 are **owner decisions recorded on 2026-10-22**
(§7.1). D8 is a **technical resolution** made by GYM-78, and D9–D14 are
**technical resolutions recorded by GYM-79** (§§7.2–7.3). These technical
choices do not manufacture additional product decisions.

| ID | Decision | Options | Original recommendation | Approver |
|---|---|---|---|---|
| D1 | Temporary-password expiry | (a) no app expiry; (b) fixed TTL; (c) TTL tied to the application | (b) 72h, matching the existing invitation TTL (`owner-invitations.service.ts:16`) | Product owner + security |
| D2 | Strict single-use login | (a) require it; (b) optional hardening | (b) **not required** — Q2/Q8 mandate change, not single use; native single-use is unavailable. Do **not** block on this | Product owner (acknowledgement) |
| D3 | Resend / reissue policy | (a) Admin-triggered only; (b) self-service "resend"; (c) none | (a) now, with rotation on every reissue; (b) later | Product owner + security |
| D4 | Lost-password recovery before first change | (a) reissue temp password; (b) Supabase recovery link | Before first change the temp password **is** the credential, so (a); reuse the Supabase recovery link only **after** first change | Product owner |
| **D5a** | **Auth mailer** configuration: provider, sender domain, templates and redirect allow-list for the provider's own messages (confirmation, recovery, invite, email change) | (a) Supabase's default mailer; (b) the project's custom SMTP | (b) once a real domain exists, so provider security notices and recovery mail come from a domain the team controls. This channel can never carry a temporary password | Product owner + environment owner |
| **D5b** | **Application sender** for the temporary-password message: transport, provider, sender identity, template and delivery-failure contract | (a) an application-owned transactional API; (b) our own SMTP submission using the same provider account as D5a | (a) — a minimal HTTP call with a per-provider API key is the smaller integration and gives per-message delivery evidence; (b) is acceptable and shares one vendor relationship, but adds an SMTP client, connection management and a second credential shape | Product owner + environment owner + security (the message carries a credential) |
| D6 | Existing-email collision / takeover policy | (a) fail-closed hold; (b) verified claim; (c) auto-link | (a), then an approved (b) path | Product owner + security |
| D7 | Shared identity across organizations | (a) reuse existing identity, no credential change; (b) issue reset | (a) | Product owner + security |
| D8 | Trusted-server boundary | (a) API process holds the secret; (b) Edge Function | (a) | Architecture/security reviewer |
| D9 | Change execution path | (a) server `updateUserById` + global sign-out + `invalid_before`; (b) client `updateUser` + heuristic proof | API-owned password update, then confirmed global sign-out, then atomic gate clear and cutoff | Security reviewer |
| D10 | Gate completion vs session revocation proof | (a) rely on provider revocation; (b) API-enforced `invalid_before`; (c) both | Require known password-update and global sign-out success; retain app cutoff because access JWTs remain valid until expiry | Security reviewer + hosted proof (T13) |
| D11 | Is `/v1/me/context` allowlisted while gated? | (a) deny, use a dedicated onboarding read; (b) allow | Deny context and every business/Admin route; allow only JWT-verified onboarding status and password-change endpoints | Architecture + product owner |
| D12 | Does the gate apply to Platform Admins? | (a) yes, all identities; (b) exempt | Yes; identity-level guard and database policy apply regardless of role | Security reviewer |
| D13 | Password generation + provider strength policy | length/charset/leaked-list, min length | 20 random alphanumeric characters (at least 119 bits), API validates user replacement length; provider strength/leaked-password policy remains authoritative | Environment owner + security |
| D14 | DB-level gate backstop | (a) API guard only; (b) guard + policy predicate at `withCustomerRead/Write`/`withIdentity` | Guard plus restrictive RLS predicates across business tables; expired and revoked gates deny access | Security reviewer + GYM-79 |

### 7.1 Owner decisions recorded (2026-10-22)

The product owner closed the rows below on 2026-10-22. The decision is recorded
here, in the register that owns it. The implementation of the GYM-78 part is
the approval path; the GYM-79 part is still to be built.

| Row | Owner decision | Consequence |
|---|---|---|
| **D1** | The temporary-credential gate expires after **72 hours**. | The credential expires at 72 hours; the gate remains active and business access stays denied until an Admin rotates the credential or the Owner completes the change before expiry. |
| **D2** | There is **no single-use claim**: the initial credential may be used to sign in repeatedly until it is changed or until it expires. | The gate is a "must change" state, not a one-shot token. Native single-use remains unavailable and is not simulated. |
| **D3** | A resend or reissue is **Admin-only** and **rotates** the credential. There is no self-service resend. | Every reissue invalidates the previous credential and starts a new generation. |
| **D4** | Recovery before the first change is an **Admin-triggered rotating reissue**. There is no self-service recovery path before the change. | A lost initial credential is an operator action, never a browser action. |
| **D5a** | The provider's own mailer stays a **separate channel** from the application sender. | Provider messages (confirmation, recovery, invite, email change) never carry the initial credential. |
| **D5b** | The initial credential is delivered by an **application-owned HTTP transport** (Resend), with a **configurable verified sender** and a **configurable login URL**. | The sender identity and the login URL are configuration, not code. The credential exists only inside the send call. |
| **D6** | An address that already has a principal is **never attached and never overwritten**: the attempt **fails closed**. The persisted outcome is `failed`, because the provider's answer is known. | No takeover, no credential overwrite, no account-existence oracle in the Admin answer. A verified claim path is still undecided and is not implemented. |
| **D7** | There is **no automatic attachment of an existing identity** and **no credential overwrite**. The verified reuse of an existing identity is **deferred**. | While the deferral stands, one Auth principal backs at most one provisioned organization. GYM-78 therefore binds the principal once and uniquely. |

### 7.2 Technical resolution recorded by the GYM-78 implementation (2026-10-22)

This is an implementation choice, not an owner product decision.

| Row | Technical resolution | Evidence |
|---|---|---|
| **D8** | The API process holds the server-only secret and uses the repository's established transport: a native `fetch` against `/auth/v1/admin/*`. No SDK dependency is added. The adapter reads the secret through `ConfigService`, fails closed with a fixed code, and never logs or forwards it. | `apps/api/src/auth-admin/auth-admin.service.ts` |

The same work recorded that admin create accepts a custom principal id and an
`app_metadata` correlation in one transaction, and admin read returns by id.
For GYM-79, the official `updateUserById` documentation specifies the password
update request but does not promise session revocation. The official global
sign-out documentation says refresh tokens are revoked, while existing access
JWTs remain valid until expiry. Therefore the API requires both a known password
update and a known global sign-out before it clears the gate, and records an
application `invalid_before` cutoff in the same completion transaction.

* The change gate must not be cleared before a **known** password update and
  global sign-out success. If either outcome is unknown, the gate stays set.
* An **unknown** password-update outcome keeps the identity gated and becomes a
  reconciliation task. It is never treated as a successful change.

### 7.3 Technical resolutions recorded by GYM-79

These are implementation resolutions, not new owner product choices.

| Row | Resolution | Evidence |
|---|---|---|
| **D9** | The API performs the Auth admin password update outside database transactions, then calls global sign-out with the verified user's bearer token. The gate clears only after both are known successful. | [`updateUserById`](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid) documents the password update; [`signOut`](https://supabase.com/docs/guides/auth/signout) documents global refresh-token revocation. |
| **D10** | Completion stores an `invalid_before` cutoff with the gate transition. Global sign-out revokes refresh tokens; cutoff rejects old access JWTs. Unknown/rejected sign-out leaves the gate set. | [Supabase sign-out](https://supabase.com/docs/guides/auth/signout) states access JWTs remain valid until expiry. |
| **D11** | Live verified JWTs reach only `/v1/me/onboarding` and `/v1/me/password-change` while gated. Context, invitation, business and Admin routes remain denied. | `apps/api/src/auth/supabase-jwt.guard.ts`; `apps/api/src/credentials/credentials.controller.ts`. |
| **D12** | Gate lookup is identity-level and does not branch on Platform Admin or staff roles. | `apps/api/src/auth/credential-gate.service.ts`; `supabase/migrations/20261020000000_credential_onboarding.sql`. |
| **D13** | Temporary passwords use 20 cryptographically random alphanumeric characters with required character classes. Mail delivery uses Resend HTTP and configurable sender/login URL. Its 24-hour idempotency window is transport deduplication only, never credential persistence or recovery authority. | `apps/api/src/credentials/temporary-password.ts`; [Resend send email](https://resend.com/docs/api-reference/emails/send-email); [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys). |
| **D14** | A stable database predicate is installed as a restrictive policy on protected app tables. Active, expired and revoked gates deny restricted-runtime reads and writes even if a caller bypasses the API guard. | `supabase/migrations/20261020000000_credential_onboarding.sql`; restricted-runtime PostgreSQL acceptance remains a CI catalog gate. |

---

## 8. Summary answers

- **Is the mandatory password change enforceable server-side?**
  **Yes in the GYM-79 application implementation.** A durable identity gate,
  live JWT guard, restricted-runtime database policy, Auth update/revocation
  sequence and `/start` gate branch enforce it. Hosted migration application,
  provider behavior, delivery and real PostgreSQL acceptance remain separate
  evidence gates.
- **Implementation boundary:** the application sender uses a separate Resend
  HTTP credential and verified sender; the Auth mailer remains separate. No
  password is persisted in the database, user metadata, audit or logs.

---

## 9. Repair record (2026-10-22)

Two defects in this contract were corrected against `develop` `ce02a0f`. **No decision was
approved and no row was closed by either repair.**

**D5 conflated two delivery channels.** It offered "(a) Supabase custom SMTP; (b) app-owned
transactional API" and recommended (a) "so provider security notifications and templates
stay coherent", as if configuring Supabase's SMTP implemented the temporary-password
delivery this contract requires. It does not: §1.1 establishes that Supabase Auth has **no
native password variable**, that its templates carry links, tokens and `.Data` only, and
that `createUser` sends no email at all. `.Data` *is* renderable user metadata, so a
password could be smuggled through it — which this contract forbids on security grounds
(it would persist a credential in user metadata and in provider mail history), not because
the renderer is incapable of printing the string. Either way, the Auth mailer is not the
channel this contract specifies, and D5b is. D5 is therefore split:

- **D5a — Auth mailer:** the project's SMTP, sender and templates for Supabase Auth's own
  messages. Open, product owner + environment owner. This channel is never on the
  credential path.
- **D5b — application sender:** the transport, provider, sender identity and delivery-failure
  contract for the one message that carries a temporary password. Open, product owner +
  environment owner + security.

A single provider account may serve both, but they are two configurations with two
different credentials: the Auth mailer's SMTP credential lives on the hosted project, and
the application sender's credential is a separate server-only variable delivered by the
config repository. Neither channel may **store** a password in a template definition, user
metadata, a log, an audit row or any durable record. The application sender does **render**
the password into the one transmitted message — that transitive message is the only place a
password is ever visible outside the provider call, and D5b cannot exist without it. Storing
it in the template itself would put it in provider configuration and message archives, which
is what this rule forbids. Provider selection is recorded for both channels (D5a: separate
Auth mailer; D5b: app-owned Resend HTTP transport), and the magic-link substitution remains
rejected.

**At the preparation revision the register was read as if its recommendations were
approvals.** At that time nothing was approved and the tracker status was corrected back to
**In Progress**. On 2026-10-22 the product owner recorded D1–D4, D5a, D5b, D6 and D7
(§7.1); D8 was resolved technically by the GYM-78 implementation (§7.2), and
D9–D14 are resolved technically by GYM-79 (§7.3). Hosted acceptance remains a
separate delivery gate.

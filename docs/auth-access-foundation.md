# Auth access foundation (Wave 1 integration contracts)

Flow: Supabase Auth (web, `@supabase/supabase-js` + `@supabase/ssr`) issues a
user JWT → browser calls NestJS API with `Authorization: Bearer <jwt>` →
API verifies the JWT with `jose` against the Supabase project's JWKS/issuer
(`SUPABASE_URL`, no service-role key) → verified `sub` resolves the live-DB
context (membership/role via `MeModule`) → owner/manager UI renders from
`GET /me` and role-gated dashboard routes.

Wiring owned by this contract commit:

- `apps/api`: `jose` dependency; `AppModule` imports `AuthModule`
  (`./auth/auth.module.js`) and `MeModule` (`./me/me.module.js`) alongside existing `ConfigModule` + `DatabaseModule`.
- `apps/web`: `@supabase/supabase-js` + `@supabase/ssr` dependencies;
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_API_URL` documented in `apps/web/.env.example`.
- `apps/api/.env.example`: `DATABASE_URL`, `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY`, `PORT=3001`, `CORS_ALLOWED_ORIGINS`,
  `GYMTRACK_TARGET_ENV` (empty values, no secrets).

Deferred hardening (not in this commit):

- Refresh-token rotation / server-side session handling in web.
- Strict `CORS_ALLOWED_ORIGINS` + cookie policy per target env.
- Rate limiting on auth endpoints.
- JWKS caching/issuer pinning review and key-rotation runbook.

## Database security foundation

`GET /v1/me/context` is guarded by server JWT verification and returns
`Cache-Control: private, no-store`. The verified JWT subject alone becomes
`gymtrack.auth_user_id` using bound `set_config(..., true)` inside a read-only
transaction. All membership and site queries use that same transaction.
Commit and rollback clear identity before the pooled connection is reused.
User-editable metadata, request bodies, query strings and caller role flags
never supply database identity or authorization.

The four existing tables use SELECT-only RLS for `gymtrack_runtime`.
Membership policies admit only the user's own unrevoked memberships;
organization policies reference those memberships, assignment policies
reference those memberships, and site policies reference memberships and
assignments. This dependency graph is acyclic and uses invoker privileges;
no security-definer helpers, BYPASSRLS or blanket policies are needed.
Owners see all organization sites, managers see only unrevoked assignments,
unassigned managers retain organization context with `sites: []`, and the
endpoint enumerates all authorized organizations before UI selection.
A missing transaction identity returns no rows on any of the four tables.
Revoked memberships/assignments confer no access. This scope adds no suspended
or organization-status semantics and no write policies.

The custom PostgreSQL setting is an internal trust boundary: possession of the
runtime database credential can set it. It is not a JWT verifier inside SQL.
Only the trusted API may hold that credential; clients and the Supabase Data
API have no direct business-table grants. Future protected API queries must
resolve verified identity and use the transaction helper.

See [activation, configuration and validation evidence](database-security-foundation.md).

# Auth access foundation (Wave 1 integration contracts)

Flow: Supabase Auth (web, `@supabase/supabase-js` + `@supabase/ssr`) issues a
user JWT → browser sends it to Next.js → a server request forwards the bearer
token and the separate server-only Vercel Preview bypass to NestJS → API
verifies the JWT with `jose` against the Supabase project's JWKS/issuer
(`SUPABASE_URL`, no service-role key) → verified `sub` resolves live database
context through `MeModule` → staff UI renders from `GET /v1/me/context`.

Current implementation:

- `apps/api`: `jose` dependency; `AppModule` imports `AuthModule`
  (`./auth/auth.module.js`) and `MeModule` (`./me/me.module.js`) alongside existing `ConfigModule` + `DatabaseModule`.
- `apps/web`: `@supabase/supabase-js` + `@supabase/ssr` dependencies;
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_API_URL` documented in `apps/web/.env.example`.
- `apps/api/.env.example`: `DATABASE_URL`, `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY`, `PORT=3001`, `CORS_ALLOWED_ORIGINS`,
  `GYMTRACK_TARGET_ENV` (empty values, no secrets).

Remaining hardening work:

- Refresh-token rotation / server-side session handling in web.
- Cookie policy per target environment.
- Rate limiting on auth endpoints.
- JWKS caching/issuer pinning review and key-rotation runbook.

## Database security foundation

`GET /v1/me/context` is guarded by server JWT verification and returns
`Cache-Control: private, no-store`. It is a rendering summary, not an
authorization token. The verified JWT subject alone becomes
`gymtrack.auth_user_id` using bound `set_config(..., true)` inside the
read-only `withIdentity` transaction helper. All membership and site queries
use that same transaction.
Commit and rollback clear identity before the pooled connection is reused.
User-editable metadata, request bodies, query strings and caller role flags
never supply database identity or authorization.

The staff-membership and site-assignment tables expose SELECT-only RLS to
`gymtrack_runtime`. Organization and site tables retain SELECT plus the
reviewed Admin Lite INSERT and column-limited UPDATE privileges, all governed
by RLS. Membership policies admit only the user's own unrevoked memberships;
organization policies reference those memberships, assignment policies
reference those memberships, and site policies reference memberships and
assignments. This dependency graph is acyclic and uses invoker privileges;
no security-definer helpers, BYPASSRLS or blanket policies are needed.
In the private schema, `platform_admins` is SELECT-only,
`audit_events` is INSERT-only, and `staff_invitations` has no runtime
access. These are narrow reviewed grants, not broad business-table privileges.
Active Owners see their organization sites, active Managers see only their
assigned sites, unassigned Managers retain organization context with
`sites: []`, and the endpoint enumerates authorized organizations before UI
selection. Organization lifecycle is present in the canonical database; its
staff-context behavior is being implemented separately.
A missing transaction identity returns no rows on any of the four tables.
Revoked memberships/assignments confer no access. Staff lifecycle behavior
does not grant business writes; protected API operations must resolve current
authorization independently.

The custom PostgreSQL setting is an internal trust boundary: possession of the
runtime database credential can set it. It is not a JWT verifier inside SQL.
Only the trusted API may hold that credential; clients and the Supabase Data
API have no direct business-table grants. Future protected API queries must
resolve verified identity and use the transaction helper.

See [activation, configuration and validation evidence](database-security-foundation.md).

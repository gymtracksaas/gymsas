# Auth access foundation (Wave 1 integration contracts)

Flow: Supabase Auth (web, `@supabase/supabase-js` + `@supabase/ssr`) issues a
user JWT → browser calls NestJS API with `Authorization: Bearer <jwt>` →
API verifies the JWT with `jose` against the Supabase project's JWKS/issuer
(`SUPABASE_URL`, no service-role key) → verified `sub` resolves the live-DB
context (membership/role via `MeModule`) → owner/manager UI renders from
`GET /me` and role-gated dashboard routes.

Wiring owned by this contract commit:

- `apps/api`: `jose` dependency; `AppModule` imports `AuthModule`
  (`./auth/auth.module.js`, Agent 2) and `MeModule` (`./me/me.module.js`,
  Agent 4) alongside existing `ConfigModule` + `DatabaseModule`.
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
- RLS + non-BYPASSRLS runtime role review for membership/role reads.
- JWKS caching/issuer pinning review and key-rotation runbook.

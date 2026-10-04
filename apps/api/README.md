# Gymtrack API

NestJS ESM API for authenticated organization/site operations and customer-business data. Read [API rules](AGENTS.md), [domain context](../../CONTEXT.md) and [database security](../../docs/agents/database-security.md).

From the repository root, run `pnpm install --frozen-lockfile`, populate `apps/api/.env` using approved DEV values and `apps/api/.env.example` variable names, then `pnpm dev:api`. The API defaults to port `3001`. `SUPABASE_URL` and the publishable key configure identity verification; `DATABASE_URL` is a server-only restricted `gymtrack_runtime` connection. The migration connection, SOPS age identity and deployment token do not belong in this runtime file. Set `CORS_ALLOWED_ORIGINS` to exact approved web origins. [Config workflow](../../docs/simple-delivery.md) owns environment values.

`pnpm check:api` covers lint, typecheck, unit/e2e and build; `pnpm test:database` exercises isolated PostgreSQL/RLS. `GET /health` checks liveness, while `GET /health/database` verifies database readiness and security prerequisites. A good liveness response does not prove database access. For `401`, inspect issuer/audience/signature and session; for `403`, inspect current membership/site assignment; for missing rows, verify runtime role and transaction-local identity without logging tokens or secrets. See [debugging](../../docs/agents/testing-debugging.md).

The current context endpoint is `GET /v1/me/context`. New app routes intend to omit `/v1`; update consumers and tests before changing the existing route. Schema changes go through [versioned SQL](../../docs/database-migrations.md).

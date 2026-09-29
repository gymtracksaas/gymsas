# API guidance

- This is the NestJS app in the shared pnpm workspace. Default local port is `3001`; web is `3000`. Keep CORS limited to exact configured origins.
- Read root [AGENTS.md](../../AGENTS.md) first. Use `pnpm --filter api lint`, `pnpm --filter api exec tsc --noEmit`, `pnpm --filter api test`, `pnpm --filter api test:e2e`, and `pnpm --filter api build` as appropriate.
- Do not add Wave 1 identity, tenancy, or business tables in Wave 0. Future schema changes are reviewed SQL under `supabase/migrations/`; never edit shared schema in the dashboard or add a second ORM migration history.
- Keep runtime database credentials separate from migration credentials. No secret or project ref is committed in this app.

# Gymsas API instructions

These rules extend the repository-root `AGENTS.md` for work under `apps/api`.

## Commands

Run from the repository root:

```bash
pnpm --filter api start:dev
pnpm --filter api lint
pnpm --filter api test
pnpm --filter api test:e2e
pnpm --filter api build
```

For dependency changes also run:

```bash
pnpm peers check
pnpm install --frozen-lockfile
```

## Current baseline

- NestJS 12
- ESM package
- TypeScript strict mode
- NodeNext module/module resolution
- Vitest for unit and e2e tests
- oxlint for linting

Preserve ESM-compatible relative imports, including the `.js` extension where required by NodeNext output.

## Architecture

The API is a modular monolith, not a collection of microservices and not Nest's multi-project monorepo mode.

Target business modules:

- `access`
- `organizations`
- `members`
- `memberships`
- `payments`
- `notifications`
- `entitlements`
- `reporting`
- `audit`

Cross-cutting areas may include `administration`, `workflows`, `jobs`, and `platform`.

Rules:

- A business module owns its writes.
- Keep module interfaces explicit.
- Do not mutate another module's data by reaching around its public boundary.
- Reviewed cross-module reads are acceptable when they do not create hidden write ownership.
- Keep controllers thin. Business rules belong in application/domain services, not route handlers.
- Keep framework and persistence details out of core business rules where practical.
- Do not create an npm package or artificial abstraction layer for every module.

## Security and tenancy

- Every tenant-owned operation must carry explicit organization/site context.
- API authorization is mandatory even when the caller has a valid Supabase Auth session.
- Never trust client-provided organization/site identifiers without checking the caller's assignment.
- Database RLS and restricted SQL roles are defense in depth, not replacements for API authorization.
- Never expose service-role credentials to the web app.

## Membership and payments

- Contract validity, monthly period state, and portal access are separate states.
- Do not add a `members.paid` boolean.
- A monthly membership period may exist before payment.
- `payments` records payment entries; the effective settlement is modeled separately; reversals preserve corrections/history.
- Financial writes that can be retried require idempotency and a single transaction for related state changes.
- Cash is the MVP payment method. Do not add payment-gateway logic unless explicitly requested.

## Persistence

The database layer is not implemented yet. The target is shared PostgreSQL on Supabase, with one migration source under `supabase/migrations`.

Do not introduce a second migration engine. Drizzle/Postgres.js and the restricted runtime role remain implementation choices to prove during the database foundation work; do not present them as already implemented.

## Testing

- Unit-test business rules close to the owning module.
- Use e2e tests for HTTP contracts and authorization boundaries.
- Add tenant-isolation and financial invariants to tests when those features are introduced.
- A build passing without relevant tests is not sufficient for behavioral changes.

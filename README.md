# Gymsas

Gymsas is a gym-management SaaS MVP built as a pnpm/Turborepo monorepo.

## Applications

- `apps/web`: Next.js web app for staff, platform administration and member portal.
- `apps/api`: NestJS business API.
- `packages/api-client`: public API client/types generated from OpenAPI.
- `supabase/migrations`: canonical PostgreSQL/RLS migrations.
- `tests/e2e`: cross-application critical-path tests.

## Local development

Requirements: Node.js 22+ and pnpm 10+.

```bash
pnpm install
pnpm dev
```

Web: http://localhost:3000  
API health: http://localhost:3001/v1/health

## Development workflow

Do not work directly on `main`.

1. Create a branch: `feature/<name>`, `fix/<name>`, or `chore/<name>`.
2. Open a pull request targeting `main`.
3. CI must pass.
4. At least one approval is required once the GitHub ruleset is enabled.
5. Merge the PR; do not push directly to `main`.

## Deployment target

The repository maps to two Vercel projects:

- Web root: `apps/web`
- API root: `apps/api`

Production configuration and secrets stay outside Git.

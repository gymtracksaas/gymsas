# Gymtrack web

Next.js app for authentication, organization/site selection, and Gymtrack operator workflows. Read [web rules](AGENTS.md) and [domain context](../../CONTEXT.md).

From the repository root, run `pnpm install --frozen-lockfile`, populate `apps/web/.env.local` with approved DEV values using `apps/web/.env.example` as the name guide, and start `pnpm dev:web`. Open `http://localhost:3000`. Start the API separately with `pnpm dev:api` on port `3001`. Supabase browser/SSR helpers manage the session; business requests go to the NestJS API. `NEXT_PUBLIC_*` values are visible to the browser, so only use intended public URLs/publishable keys. The Vercel API protection bypass secret is server-only.

Use `pnpm check:web` for lint, types, tests and build. A `401` often indicates an invalid/expired session, while a no-access or no-sites state can be legitimate; do not infer access from UI selections. Verify redirects/callback and logout in a browser when changing sessions. See [testing/debugging](../../docs/agents/testing-debugging.md) and [configuration/delivery](../../docs/simple-delivery.md).

The App Router `src/app/dashboard` is the staff entry; `src/app/admin` is the separate platform-admin area. `src/app/login`, `signup`, `invite`, `select-organization`, `no-access` and `no-sites` cover explicit session/access journeys. `src/lib/supabase` manages Auth, while `src/lib/api/server-api.ts` is the server-side authenticated NestJS transport. Protected API Preview calls carry a Gymtrack bearer plus a distinct server-only Vercel bypass; neither bypass nor runtime database URL is a browser variable.

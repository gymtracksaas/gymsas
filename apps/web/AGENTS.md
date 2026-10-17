<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Gymtrack web rules

Read [root guidance](../../AGENTS.md) and [domain context](../../CONTEXT.md). Use Server Components by default and Client Components for interaction/browser APIs. Follow the installed Next.js documentation in the generated block above.

For local app development, use `apps/web/.env.local` with the shared Supabase DEV URL/publishable key and `NEXT_PUBLIC_API_URL=http://localhost:3001`; run `pnpm dev:web` at `http://localhost:3000`. Configure the local origin and `/auth/callback` in the DEV Auth URL allow-list and API `CORS_ALLOWED_ORIGINS`. Do not use local Supabase, Docker or direct browser database access. See [local setup](../../docs/database-migrations.md#local-application-development).

Supabase SSR/client helpers handle authentication. Send business operations through the NestJS API using established session/API helpers; do not make browser database queries or import server-only modules into client bundles. Only publish intended values through `NEXT_PUBLIC_*`; never publish credentials or the API protection bypass secret.

Use `/dashboard` for the current owner/manager staff entry and `/admin` for the separate platform-admin space. The server-side `src/lib/api/server-api.ts` transport sends the verified Supabase bearer to NestJS. For a protected API Preview it also sends a distinct Vercel bypass header using the server-only `GYMTRACK_API_PROTECTION_BYPASS_SECRET`. Do not move that transport to a Client Component or publish the bypass through `NEXT_PUBLIC_*`; do not substitute the bypass for Gymtrack identity/authorization.

Validate selected organization/site against freshly resolved access. Handle signup, login, callback, invitation acceptance, logout, no access, no sites and expired/revoked sessions as explicit journeys. Keep personalized data out of shared caches; clear identity-bound state after account changes or logout and discard late responses from old contexts. Show meaningful loading, empty, denied, error, submitting and success states without fake success.

Customer business requests use `src/lib/api/customer-api.ts` with an explicit organization selection and a feature-owned `ResponseValidator`; the adapter checks the current request's verified context, then calls the canonical server transport with that same identity. Keep the context path at `/v1/me/context`; customer resources use `/members`, `/membership-plans` and `/memberships`. Advance the caller's request generation when identity, organization selection, or login state changes; gate async results with `isCurrentCustomerApiResult` before committing state, so late responses from a prior account or workspace are discarded. Customer failure values are safe UI outcomes; never surface API bodies or provider messages.

Use accessible labels, keyboard/focus behavior, contrast and mobile layout; explain form errors. Reuse formatting helpers and distinguish date-only business values from timestamps. Test routing/session choices and collect browser evidence for changed critical journeys. Run `pnpm check:web` from the root.

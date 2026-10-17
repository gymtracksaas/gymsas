<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Gymtrack web rules

Read [root guidance](../../AGENTS.md) and [domain context](../../CONTEXT.md). Use Server Components by default and Client Components for interaction/browser APIs. Follow the installed Next.js documentation in the generated block above.

For local app development, use `apps/web/.env.local` with the shared Supabase DEV URL/publishable key and `NEXT_PUBLIC_API_URL=http://localhost:3001`; run `pnpm dev:web` at `http://localhost:3000`. Verify the local origin and `/auth/callback` are allowed by DEV Auth and the API `CORS_ALLOWED_ORIGINS`; if hosted allow-list entries are missing, ask the environment owner instead of changing shared settings during routine feature work. Do not use local Supabase, Docker or direct browser database access. See [local setup](../../docs/database-migrations.md#local-application-development).

Supabase SSR/client helpers handle authentication. Send business operations through the NestJS API using established session/API helpers; do not make browser database queries or import server-only modules into client bundles. Only publish intended values through `NEXT_PUBLIC_*`; never publish credentials or the API protection bypass secret.

Use `/dashboard` for the current owner/manager staff entry and `/admin` for the separate platform-admin space. The server-side `src/lib/api/server-api.ts` transport sends the verified Supabase bearer to NestJS. For a protected API Preview it also sends a distinct Vercel bypass header using the server-only `GYMTRACK_API_PROTECTION_BYPASS_SECRET`. Do not move that transport to a Client Component or publish the bypass through `NEXT_PUBLIC_*`; do not substitute the bypass for Gymtrack identity/authorization.

Validate selected organization/site against freshly resolved access. Handle signup, login, callback, invitation acceptance, logout, no access, no sites and expired/revoked sessions as explicit journeys. Keep personalized data out of shared caches; clear identity-bound state after account changes or logout and discard late responses from old contexts. Show meaningful loading, empty, denied, error, submitting and success states without fake success.

Customer business requests use `src/lib/api/customer-api.ts` with an explicit organization selection and a feature-owned `ResponseValidator`; the adapter checks the current request's verified context, then calls the canonical server transport with that same identity. Keep the context path at `/v1/me/context`; customer resources use `/members`, `/membership-plans` and `/memberships`. Advance the caller's request generation when identity, organization selection, or login state changes; gate async results with `isCurrentCustomerApiResult` before committing state, so late responses from a prior account or workspace are discarded. Customer failure values are safe UI outcomes; never surface API bodies or provider messages. An `uncertain-mutation` is not a confirmed failure: reconcile existing server state before another write. For commands that support idempotency, preserve the same key/body on an uncertain retry as required by the feature contract; do not assume the current customer adapter supports financial headers without inspecting/extending it and its tests.

Use accessible labels, keyboard/focus behavior, contrast and mobile layout; explain form errors. Reuse formatting helpers and distinguish date-only business values from timestamps. Test routing/session choices and collect browser evidence for changed critical journeys. Run `pnpm check:web` from the root.

## Implementation and verification

- Keep `use client` at the smallest interactive boundary. Pass minimal serializable view data across it, never whole database records, bearer tokens or server credentials. Server-rendered UI still needs API authorization for every operation.
- Reuse the current server transport and response validators. Do not add a Next.js database layer or duplicate NestJS business rules in Route Handlers/Server Actions. If an action or handler is needed as an adapter, validate its inputs and call the established API boundary.
- Choose caching intentionally using installed-version docs. Never share identity/tenant-sensitive results across users; test account/workspace switches and revocation. Do not introduce cache directives or memoization merely because a latest-doc example uses them.
- Fetch independent data concurrently only after identity/access prerequisites are resolved. Keep loading/error boundaries near the affected UI; preserve expected redirect/not-found behavior rather than catching every framework exception as a generic error.
- Test the changed behavior and negative outcomes with the existing runner. For critical journeys, verify browser navigation, keyboard/focus, loading/empty/denied/error states and stale-response protection. A successful production build alone is not journey evidence.

Read the relevant [official Next.js references](../../docs/agents/official-documentation.md#nextjs-direct-official-urls) and follow the [task workflow](../../docs/agents/task-workflow.md) through current-head CI and independent review.

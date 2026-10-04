<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Gymtrack web rules

Read [root guidance](../../AGENTS.md) and [domain context](../../CONTEXT.md). Use Server Components by default and Client Components for interaction/browser APIs. Follow the installed Next.js documentation in the generated block above.

Supabase SSR/client helpers handle authentication. Send business operations through the NestJS API using established session/API helpers; do not make browser database queries or import server-only modules into client bundles. Only publish intended values through `NEXT_PUBLIC_*`; never publish credentials or the API protection bypass secret.

Validate selected organization/site against freshly resolved access. Handle signup, login, callback, invitation acceptance, logout, no access, no sites and expired/revoked sessions as explicit journeys. Keep personalized data out of shared caches; clear identity-bound state after account changes or logout and discard late responses from old contexts. Show meaningful loading, empty, denied, error, submitting and success states without fake success.

Use accessible labels, keyboard/focus behavior, contrast and mobile layout; explain form errors. Reuse formatting helpers and distinguish date-only business values from timestamps. Test routing/session choices and collect browser evidence for changed critical journeys. Run `pnpm check:web` from the root.

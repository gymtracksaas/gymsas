<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Gymsas web instructions

These rules extend the repository-root `AGENTS.md` for work under `apps/web`.

## Commands

Run from the repository root:

```bash
pnpm --filter web dev
pnpm --filter web lint
pnpm --filter web exec tsc --noEmit
pnpm --filter web build
```

There is no web test suite configured yet. Do not invent a passing test command.

## Current stack

- Next.js 16
- React 19
- TypeScript
- Tailwind CSS 4
- App Router

Before using a Next.js API, follow the generated rule block above and inspect the installed Next.js documentation when behavior may have changed.

## Boundaries

- The web app owns routes, rendering, interaction, and authenticated session UX.
- The NestJS API owns tenant authorization, business rules, transactions, payment logic, and business-data access.
- Do not import code from `apps/api`.
- Do not query Supabase business tables directly from browser code.
- When the generated API client exists, use `packages/api-client` rather than handwritten duplicate DTOs or backend imports.
- Keep privileged credentials and service-role keys out of the browser bundle.
- Treat client-side role checks as UX only. The API must enforce authorization.

## UI direction

- Build mobile-first. The member experience is intended to work as a PWA rather than a separate React Native application.
- Keep organization owner, site manager, platform admin, and member experiences explicit. Do not collapse distinct permissions into one generic admin flag.
- Do not infer payment status from a member record. Render the state returned by the API.
- Keep business-state derivation out of React components when it belongs to the backend contract.

## Change discipline

- Do not replace the generated Next.js agent block.
- Avoid broad design-system or dependency changes unless requested.
- For UI work, verify lint, TypeScript, and production build before declaring completion.

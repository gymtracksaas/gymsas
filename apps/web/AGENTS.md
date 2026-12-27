<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Gymtrack web rules

Read [root guidance](../../AGENTS.md), [code standards](../../CODE-STANDARDS.md) and the matching part of the [web reference](../../docs/agents/architecture.md#web-implementation-reference). For UI, read the [UI/UX guide](../../docs/UI-UX.md). Read this whole file, even if a loaded copy was truncated.

### Critical rules

- **Authorization:** Proxy, layouts, hidden controls and `getSession()` alone never authorize. Every page, action and handler verifies identity and reaches API authorization. Never query business tables from web.
- **Server only:** keep `import "server-only"` in `src/lib/api/server-api.ts` and out of client imports. Never put tokens or the Vercel bypass in props or `NEXT_PUBLIC_*`.
- **Tenant data:** protected fetches stay `no-store`. Never use `"use cache"` or `unstable_cache`; `React.cache()` is per request. Reuse selector data only through `useViewData()`, never storage or module state.
- **Identity changes:** clear bound state on logout, account or scope change and ignore stale results. Keep protected content masked until `sessionRevision` is checked. After 60 s hidden, run one `GET /access-check` before revealing.
- **Sessions:** renew only after trusted key, pointer or wheel input, never from timers, page loads, Realtime or access checks. `/logout` ends this device only. [Session rules](../../docs/agents/architecture.md#session-expiry).
- **Writes:** revalidate narrowly, only after a confirmed write. Reconcile an `uncertain-mutation`, never resubmit it automatically. Retry idempotent commands with the same key and body. Never persist PINs or personal form fields; clear the cash code on every attempt.
- **Calls:** no dashboard `setInterval`, request waterfall, redundant `getContext()`, `revalidatePath("/", "layout")` or `router.refresh()` after a revalidating action. Keep `prefetch={false}` on dynamic rows, filters, pagination and primary navigation.

### Build

- Use `customer-api.ts`, explicit organization selection and feature `ResponseValidator`s. Take the organization from the primary read.
- Default to Server Components, with small `use client` boundaries and minimal props. Reuse `src/components/ui/`.
- Keep `redirect()` outside generic catches. Show loading, empty, error, denied and submitting states; never fake success.
- Use `src/lib/format.ts`, the owning site's time zone and exact MAD minor units. Validity and settlement differ.

### Verify

1. Name the visible result and request budget first. Run [code checks only](../../CODE-STANDARDS.md#local-checks-code-only-by-default): `pnpm lint:web:changed`, `pnpm typecheck:web` and focused pure unit tests.
2. Dashboard, Register, Staff or Caisse reads: count requests in the code and keep the `screen-requests.spec.ts` budgets current. CI runs that spec.
3. UI: review desktop/mobile, keyboard, role/site, stale and denied states in code. A UI edit never permits a dev server, browser, `pnpm qa:journeys` or screenshots; run one only when the owner explicitly requests it. Otherwise report the visual result as unverified.
4. Leave `pnpm check:web` and full suites to CI. Hosted checks stay with the owner unless requested and [authorized](../../AGENTS.md#standing-authorization).

[Verification details](../../docs/agents/architecture.md#web-verification)

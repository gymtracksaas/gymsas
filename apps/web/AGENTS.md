<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


## Gymtrack web rules

Read [root guidance](../../AGENTS.md), [code standards](../../CODE-STANDARDS.md), relevant [domain context](../../CONTEXT.md), and installed-version Next.js docs from the managed block above. Use [official references](../../docs/agents/architecture.md#stack-ownership-and-official-docs) for discovery; current online examples may be newer than this app.

## Follow the existing request path

- `src/proxy.ts` refreshes Supabase cookies and makes optimistic routing decisions. `src/lib/supabase/server.ts` verifies claims; `src/lib/api/auth.ts` adapts verified request identity. Do not trust `getSession()` alone or treat Proxy/layout rendering as authorization for an operation.
- `src/lib/api/server-api.ts` owns outbound bearer headers, API URL and server-only Vercel bypass. Preserve its native `import "server-only"` marker and keep it out of Client Component imports, including through wrappers/re-exports. The bypass grants deployment access, not Gymtrack authorization. Never publish it via `NEXT_PUBLIC_*` or pass server tokens into rendered props.
- Business callers use `src/lib/api/customer-api.ts`, explicit organization selection and feature-owned `ResponseValidator`s. Preserve `/v1/me/context`; customer resources are `/members`, `/membership-plans` and `/memberships`. Inspect adapter support before adding financial routes or headers; [financial contracts](../../docs/payment-periods-api.yaml) are separate.
- Keep business operations in NestJS. Server Actions/Route Handlers validate their untrusted input and relay through the existing API path; they do not query business tables or replicate API authorization. Every operation must reach server-side authorization, even when UI controls are hidden or a layout previously allowed access.

## Render and mutate deliberately

- For UI work, read the [UI/UX guide](../../docs/UI-UX.md). Use the installed shadcn/ui components and CLI configuration in this app; keep feature behavior and API contracts intact when migrating existing screens.
- Reuse the controls, feedback and table primitives in `src/components/ui/`, including Dialog, Sheet and AsyncCombobox. Keep feature-specific data and permission checks outside shared UI.
- Resolve dashboard organization selection through `src/app/dashboard/_lib/selected-organization.ts`. Share one request-local customer API requester through selection and that invocation’s API calls. Apply feature permissions using verified context. Customer `GET`s request the selected-workspace projection by default, so `result.organization` comes from the read's own transaction. Take the page's organization from its primary read (`selectedOwnerRead` for Owner screens, including the revenue ledger, which sends `view=ledger` so the API itself refuses non-Owners before reading payments) rather than calling `getContext()` again. Fall back to context only to phrase a refusal. When the API enforces the write's full scope, site predicate and co-grants in one transaction, use `requester.mutate()` to skip the pre-write context read.
- Use `src/lib/format.ts` for site-zone timestamps, calendar dates and exact MAD minor-unit display. Take the time zone from the site that owns the record.
- Use Server Components for noninteractive work and place `use client` at the smallest interactive boundary. Send minimal serializable view data to clients. Browser APIs belong in client code; server credentials/modules do not.
- Keep protected fetches private and uncached across identities. The canonical transport uses `cache: "no-store"`; do not replace it with a shared cache or enable Cache Components during an unrelated feature. Request-local identity memoization is different from a cross-request cache.
- Reuse feature contracts, action patterns, formatting helpers and UI components. See `src/app/dashboard/members/actions.ts` for mutation result handling. Keep `redirect()` outside generic catches; model expected validation/access/service failures as safe outcomes and preserve loading/empty/error/denied states.
- Revalidate the affected views only after a confirmed write. An `uncertain-mutation` needs reconciliation, not automatic resubmission. Preserve the Member action-state guard before dispatch, retained controlled draft, disabled fields/submit and accessible recovery link outside the disabled fieldset. A create result without a known ID recovers through the scoped list; an update may recover through the known record. Form state is not durable deduplication across remounts, reloads or tabs. For commands supporting idempotency, follow the feature's same-key/same-body retry contract; the existing adapter does not accept arbitrary caller headers.
- Keep selected organization/site tied to fresh context. Advance request generation when identity, selection or login changes; use `isCurrentCustomerApiResult` before committing async results. Clear identity-bound state on logout/account changes. An outage is unavailable, not proof of logout or denied access.
- Preserve site-local date versus timestamp semantics. Membership validity and period settlement are different concepts. Handle signup/login/callback/invitation/logout, no-access/no-site and expired/revoked sessions explicitly where affected.
- Use labels, keyboard/focus behavior, contrast and responsive layouts. Show real submitting/success/error states; avoid fake success and unnecessary client effects when event handling or server rendering suffices.

## Local work and verification

Choose your verification path from the [verification decision table](../../docs/agents/testing.md#choose-your-verification-path). While shared Supabase DEV auth remains blocked, use the disposable local browser stack (`pnpm qa:journeys`) for end-to-end local acceptance. Use `pnpm qa:prove` with the [required arguments](../../tests/e2e/README.md#prove-an-application-regression) for base-vs-head regression proof. When shared DEV is unblocked and needed, use approved `apps/web/.env.local` with `NEXT_PUBLIC_API_URL=http://localhost:3001`, run `pnpm dev:web` on port 3000 and API on 3001 per [local setup](../../docs/database-migrations.md#local-application-development), and do not start a local Supabase stack to work around configuration.

The web unit tests are `*.test.mjs` using Node's test runner and type stripping; root Playwright journey tests are separate. Pure modules use explicit `.ts` imports where required by Node; app aliases follow `tsconfig.json`. Use [focused checks](../../docs/agents/testing.md#changed-test-runner-and-focused-checks), `pnpm lint:web`, `pnpm typecheck:web` and the changed browser journey during editing and before handoff. Do not run `pnpm check:web` or full local suites by default; the complete web unit/build pipeline remains in required CI. Both application-validation workflows also require the bounded `member-browser-validation` Playwright job described in the testing guide; this is not full browser coverage. Broaden locally only for an explicit request or a documented diagnostic/change-impact reason. Follow [agent execution](../../docs/agents/workflow.md) for opt-in delegation, per-machine heavy-job coordination and Windows/Linux shell handling. Do not edit `.next`/generated route types to fix source errors.

For changed user-visible UI or critical journeys, run an integrated browser pass checking direct navigation and refresh, desktop and mobile layout, keyboard/focus behavior, Owner/Manager/Custom-role (`RBAC_CUSTOM_ROLE_ACTIONS`)/site states, stale responses and denied/error paths. Record whether evidence came from unit checks, disposable browser runs or shared DEV; none establishes hosted acceptance. The owner controls provider deployment and hosted endpoint checks by default. Agents may execute reviewed PROD steps only under [standing authorization](../../AGENTS.md#standing-authorization) for an explicitly authorized production release. Hosted DEV and preview checks stay with the owner. Report what remains unverified and follow the [task workflow](../../docs/agents/workflow.md) for CI/review.

For module boundaries, new patterns or a performance task, use [architecture and design](../../docs/agents/architecture.md); record the actual constraint before adding abstractions or scaling infrastructure.

# Gymsas agent instructions

## Commands

Run commands from the repository root unless a task explicitly requires otherwise.

```bash
pnpm install --frozen-lockfile
pnpm list -r --depth -1
pnpm peers check

pnpm --filter web lint
pnpm --filter web exec tsc --noEmit
pnpm --filter web build

pnpm --filter api lint
pnpm --filter api test
pnpm --filter api test:e2e
pnpm --filter api build
```

Development:

```bash
pnpm --filter web dev
pnpm --filter api start:dev
```

Do not report a check as passing unless you actually ran it successfully.

## Repository scope

Gymsas is a pnpm monorepo.

Current applications:

- `apps/web`: Next.js web application.
- `apps/api`: NestJS API.

Planned repository areas are documented in `docs/ARCHITECTURE.md`. Do not create planned packages or infrastructure unless the task requires them.

Before structural, database, authorization, payment, notification, or deployment work, read:

- `docs/ARCHITECTURE.md`
- the relevant records under `docs/adr/`
- the nearest nested `AGENTS.md`

## Global rules

- Use pnpm. Do not add npm, Yarn, or Bun lockfiles.
- Keep one canonical root `pnpm-lock.yaml` and `pnpm-workspace.yaml`.
- Do not edit `pnpm-lock.yaml` manually.
- Keep web and API independently deployable.
- Do not import NestJS services, repositories, or other API internals into the web app.
- Browser authentication does not grant direct access to business tables. Business data access and authorization belong behind the API boundary.
- Do not put payment, membership, tenant authorization, or entitlement rules in UI components.
- Preserve tenant context. Never query or mutate tenant-owned records without an explicit organization/site scope.
- Do not add a second database migration system.
- Do not introduce Redis, a generic message bus, a separate worker service, Spring Boot, or a separate mobile app without an explicit architecture decision.
- Do not add `CLAUDE.md`. Shared agent guidance belongs in `AGENTS.md`.
- Prefer the smallest change that satisfies the task. Avoid unrelated refactors and dependency upgrades.
- Never commit secrets, local environment files, certificates, build output, or `node_modules`.

## Product invariants

These are architecture constraints, not UI suggestions:

- One codebase serves multiple organizations and sites.
- Tenant isolation uses organization/site identity plus API authorization and database controls.
- Membership validity, monthly payment state, and member-portal access are separate concepts.
- Do not model payment state as a boolean such as `members.paid`.
- Cash is the MVP member-payment method. Do not add an online payment gateway unless the product decision changes.
- Payment corrections must preserve history rather than silently overwriting prior financial records.
- Retriable financial mutations require idempotency and transactional writes.

## Git and review

- Work on the requested branch only.
- Keep commits focused on one logical change.
- Do not merge, rebase, squash, amend, reset, force-push, or retarget a PR unless explicitly asked.
- Do not change unrelated files just to make a diff look cleaner.
- If a pre-existing check fails and the branch did not cause it, report that fact instead of weakening the gate.
- Review the final diff before committing.

## Definition of done

For code changes:

1. The implementation respects `docs/ARCHITECTURE.md` and applicable ADRs.
2. The nearest `AGENTS.md` rules are satisfied.
3. Relevant lint, type, test, and build checks pass.
4. No unexpected generated files or alternate lockfiles are present.
5. `git diff --check` is clean.
6. The final diff contains only intended changes.
7. Documentation is updated when an architectural invariant or developer workflow changes.

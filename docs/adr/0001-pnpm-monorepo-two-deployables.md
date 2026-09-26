# ADR-0001: pnpm monorepo with two deployables

Status: Accepted  
Date: 2026-09-25

## Context

Gymsas has one product team and needs fast coordinated changes across web and backend while preserving independent deployment of each runtime.

Splitting the product into separate repositories would add cross-repository coordination before the team has a demonstrated need for that overhead.

## Decision

Use one pnpm monorepo.

Primary applications:

- `apps/web`: Next.js
- `apps/api`: NestJS

Keep one root `pnpm-lock.yaml` and `pnpm-workspace.yaml`.

Web and API remain independently buildable and deployable. Initial production deployment uses separate Vercel projects sourced from the same repository.

Shared packages may be added only when there is real shared code or generated API contract value.

## Consequences

- Atomic frontend/backend changes are possible in one repository.
- Dependency installation and lockfile ownership are centralized.
- Deployment boundaries remain explicit.
- Agents must not create nested pnpm workspaces or lockfiles.
- A future repository split remains possible, but requires a new decision based on scale or organizational need.

## Alternatives considered

### Separate frontend and backend repositories

Rejected for the MVP because it increases coordination cost for one team.

### NestJS-managed monorepo mode

Rejected because pnpm already owns repository-level workspace composition and there is only one Nest application.

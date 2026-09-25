# Architecture decision records

This directory records architectural decisions that future contributors and coding agents should not silently reverse.

## Status values

- Proposed
- Accepted
- Superseded
- Rejected

## Rules

- Keep one decision per file.
- Use numbered filenames: `NNNN-short-title.md`.
- Record the problem, decision, consequences, and alternatives.
- Do not rewrite an accepted ADR to hide history. Add a new ADR that supersedes it.
- Implementation details may evolve without an ADR when they do not change an architectural boundary.

## Template

```md
# ADR-NNNN: Title

Status: Proposed
Date: YYYY-MM-DD

## Context

What problem requires a durable decision?

## Decision

What are we choosing?

## Consequences

What becomes easier, harder, required, or prohibited?

## Alternatives considered

What meaningful alternatives were rejected and why?
```

## Accepted decisions

- [ADR-0001](0001-pnpm-monorepo-two-deployables.md): pnpm monorepo with web and API as separate deployables.
- [ADR-0002](0002-nestjs-modular-monolith.md): NestJS modular monolith.
- [ADR-0003](0003-shared-postgresql-multitenancy.md): shared PostgreSQL multi-tenancy.
- [ADR-0004](0004-api-owns-business-authorization.md): API owns business authorization and writes.

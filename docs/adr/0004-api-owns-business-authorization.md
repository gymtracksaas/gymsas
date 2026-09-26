# ADR-0004: API owns business authorization and writes

Status: Accepted  
Date: 2026-09-25

## Context

The web application uses authenticated sessions, but identity alone is insufficient to decide whether a user may read or change a specific organization's business data.

Payments, membership state, staff assignments, tenant isolation, and entitlements require trusted server-side enforcement.

## Decision

The NestJS API is the trusted business boundary.

The API owns:

- organization/site authorization
- business-table reads and writes
- payment and membership rules
- transactional mutations
- idempotency
- audit behavior
- privileged database credentials

The Next.js application owns presentation, interaction, routes, and session UX.

Browser code must not use privileged credentials or directly access business tables as a substitute for API authorization.

The target web/API contract is REST/OpenAPI with a generated client package when introduced.

## Consequences

- Authorization decisions are centralized and testable.
- UI role checks remain convenience/UX checks, not security controls.
- Business logic cannot be duplicated into React components as an alternative source of truth.
- API endpoints must verify tenant membership/assignment even when authentication is valid.

## Alternatives considered

### Direct browser access to business tables

Rejected because it spreads business authorization across browser policies and makes server-side invariants harder to enforce consistently.

### Sharing backend services directly with the web runtime

Rejected because it couples deployables and bypasses the public API boundary.

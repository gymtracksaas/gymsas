# ADR-0002: NestJS modular monolith

Status: Accepted  
Date: 2026-09-25

## Context

The backend contains distinct business capabilities such as organizations, memberships, payments, notifications, entitlements, and audit. The MVP needs clear ownership without the operational cost of distributed services.

## Decision

Implement the backend as one NestJS modular monolith.

Target business modules:

- access
- organizations
- members
- memberships
- payments
- notifications
- entitlements
- reporting
- audit

A module owns its writes. Cross-module workflows use explicit interfaces/orchestration rather than reaching directly into another module's persistence.

Do not create a microservice, standalone worker, or package for every module unless measured requirements justify it.

## Consequences

- Transactions can span related operations without distributed coordination.
- Module boundaries remain reviewable inside one deployable.
- The team can extract a service later if workload or ownership justifies it.
- Hidden cross-module writes are prohibited because they erode module ownership.

## Alternatives considered

### Microservices

Rejected for the MVP because there is no demonstrated scaling or organizational requirement that offsets operational complexity.

### Unstructured single service layer

Rejected because payments, tenancy, membership, and authorization need explicit ownership boundaries.

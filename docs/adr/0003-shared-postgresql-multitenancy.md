# ADR-0003: Shared PostgreSQL multi-tenancy

Status: Accepted  
Date: 2026-09-25

## Context

Gymsas must support many organizations and gym sites while keeping deployment and database operations simple for the MVP.

A database or schema per tenant would increase provisioning, migration, backup, and operational complexity before that isolation model is required.

## Decision

Use one shared PostgreSQL database on Supabase.

Tenant-owned data carries explicit organization/site identity such as `org_id` and `site_id`.

Isolation is enforced through multiple layers:

- API authorization
- tenant-scoped database access
- relational constraints, including tenant-aware foreign keys where needed
- PostgreSQL RLS where applicable
- restricted runtime database roles
- isolation tests

Supabase Auth provides identity. It does not replace organization/site authorization.

## Consequences

- One migration stream can evolve all tenants consistently.
- Operational cost is lower than per-tenant schemas/databases.
- Every query and mutation must preserve tenant scope.
- RLS is defense in depth and cannot compensate for a compromised trusted backend.
- Resource isolation between tenants is not absolute in a shared database.

## Alternatives considered

### Schema per tenant

Rejected for the MVP because provisioning and migrations become operationally expensive as tenant count grows.

### Database per tenant

Rejected for the MVP because it adds even greater operational and connection-management complexity.

# Gymsas architecture

Status: target architecture with an early implementation baseline.

As of 2026-09-25, only the pnpm workspace, `apps/web`, and `apps/api` framework bootstraps exist. Sections describing database, auth, generated API clients, notifications, jobs, and business modules are design constraints for upcoming work, not claims that those features are already implemented.

## 1. Product boundary

Gymsas is a multi-tenant gym-management SaaS focused first on Moroccan gyms.

The MVP tracks:

- organizations and gym sites
- staff access
- members
- membership plans and monthly membership periods
- cash payments and corrections
- paid/unpaid monthly state
- member-facing status and announcements
- manual WhatsApp reminder workflows
- optional PWA push/inbox capabilities

Primary roles:

- platform administrator
- organization owner
- site manager
- member

A member record can exist without a digital login. Activating the member portal must not be required for the gym to operate.

## 2. Repository and deployables

The repository is a pnpm monorepo.

Current:

```text
gymsas/
├── apps/
│   ├── web/
│   └── api/
├── docs/
├── pnpm-lock.yaml
└── pnpm-workspace.yaml
```

Target additions as needed:

```text
packages/api-client/
packages/config/
supabase/migrations/
supabase/tests/
tests/e2e/
docs/adr/
docs/runbooks/
.github/workflows/
```

Do not create target directories just to match this diagram. Add them when an implementation requires them.

Deployables:

1. `apps/web`: Next.js web application, mobile-first and PWA-capable.
2. `apps/api`: NestJS business API.

They are deployed independently, initially as two Vercel projects with separate environment configuration. The NestJS API must remain portable to a container/VPS if deployment requirements change.

## 3. Runtime boundary

```text
Browser / PWA
     |
     | HTTPS REST
     v
Next.js web
     |
     | typed API contract
     v
NestJS API
     |
     +---- Supabase Auth identity verification
     |
     +---- PostgreSQL business data
     |
     +---- jobs / notifications when introduced
```

Responsibilities:

### Web

- routes and layouts
- user interaction
- session UX
- presentation
- API consumption
- PWA behavior

### API

- authentication integration
- tenant authorization
- business rules
- payment and membership invariants
- transactional writes
- idempotency
- audit behavior
- business-data access
- job entry points

The web app must not import NestJS repositories/services or directly use privileged business-table access.

Supabase Auth proves identity. It does not by itself grant permission to an organization's business data.

## 4. API contract

The target API style is REST with OpenAPI.

When introduced, `packages/api-client` is generated from the public API contract and is the preferred boundary between web and API.

The web app must not duplicate backend internals to bypass the public contract.

## 5. Backend structure

NestJS remains a modular monolith.

Target business modules:

```text
access
organizations
members
memberships
payments
notifications
entitlements
reporting
audit
```

Cross-cutting orchestration:

```text
administration/  platform-level operations
workflows/       commands spanning modules
jobs/            scheduled/background entry points
platform/        infrastructure and configuration
```

Module rule: one module owns its writes. Cross-module reads may be allowed when explicit and reviewed. Do not create hidden write paths between modules.

A separate worker or microservice is justified only when measured workload or execution limits require one.

## 6. Tenancy and authorization

The database target is shared PostgreSQL.

Tenant identity is carried with organization/site identifiers such as `org_id` and `site_id`.

Isolation uses multiple controls:

- API authorization
- tenant-scoped queries
- database foreign-key/constraint design
- PostgreSQL RLS where applicable
- restricted runtime database roles
- tests using real runtime roles

RLS is defense in depth. It does not make a compromised trusted backend harmless.

An account can be associated with records in multiple organizations without making those organizations visible to each other.

## 7. Data model direction

Core target tables include:

```text
organizations
sites
staff_memberships
site_assignments
members
membership_plans
memberships
membership_periods
payments
period_settlements
payment_reversals
idempotency_requests
audit_events
```

Later administration/communication areas may add platform admins, invitations, organization feature configuration, announcements, preferences, devices, jobs, inbox records, and WhatsApp action records.

The database specification/migrations remain the source of truth for columns and constraints once implemented. This document defines boundaries and invariants, not executable schema.

## 8. Membership and payment invariants

A monthly membership period can exist before money is collected.

Do not use a `members.paid` boolean.

Keep these concepts separate:

1. membership/contract validity
2. monthly period payment state
3. member-portal access

Payment history is append-oriented:

- `payments` records captured payment entries
- `period_settlements` represents the effective settlement for a period
- `payment_reversals` records motivated corrections/reversals

Related financial writes must be transactional. Retriable commands require idempotency so retries do not create duplicate payment effects.

MVP member payments are cash only. Online payment gateways are out of scope until explicitly approved.

## 9. Notifications and communication

Manual WhatsApp links are the baseline for direct communication. Private unpaid-member reminders must not be posted to a public/community channel.

The complete target may include PWA inbox and FCM push.

When automated notifications are introduced:

- persist notification intent after/with the business transaction
- process bounded batches
- re-check organization, authorization, period state, user preferences, and device validity before delivery
- preserve history when notification features are disabled
- design for at-least-once effects and possible duplicate external delivery

PGMQ/Supabase Queues is a candidate to prove, not an already implemented dependency.

## 10. Deployment

Initial deployment:

```text
Vercel project: web  -> apps/web
Vercel project: api  -> apps/api
Supabase             -> PostgreSQL + Auth
```

Web and API use separate environment variables.

Do not assume Vercel is a permanent architectural requirement. Keep the API portable.

## 11. Non-goals without a new decision

Do not introduce these by default:

- separate frontend/backend repositories
- separate native mobile application
- Spring Boot backend
- schema-per-tenant databases
- Redis
- generic event bus
- standalone worker service
- online payment gateway
- direct browser access to privileged business tables
- a second SQL migration system

If one becomes necessary, record the reason in an ADR before changing the architecture.

## 12. Decision records

Architecture decisions live in `docs/adr/`.

Current records:

- ADR-0001: pnpm monorepo with independently deployable web and API
- ADR-0002: NestJS modular monolith
- ADR-0003: shared PostgreSQL multi-tenancy
- ADR-0004: API owns business authorization and writes

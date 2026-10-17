# Architecture, coding and optimization decisions

Read this when changing a module boundary, introducing an abstraction, optimizing a hot path or extending shipping behavior. These are defaults for Gymtrack's current code, not a mandate to introduce every named pattern.

## Current architecture and ownership

The application has two deployable apps: Next.js web and a NestJS API organized into domain modules, backed by Supabase Auth/PostgreSQL. Keep the API modular; a new domain feature normally belongs in a Nest module, not a separately deployed microservice.

| Boundary | Responsibility and existing example |
|---|---|
| Web feature | Pages/components and feature actions/contracts, e.g. `apps/web/src/app/dashboard/members/` |
| Web transport adapter | Verified identity, outbound HTTP and safe results in `apps/web/src/lib/api/server-api.ts` / `customer-api.ts` |
| API HTTP adapter | Decode/validate input, call a service, map responses; e.g. `apps/api/src/members/members.controller.ts` |
| Domain operation | Permission-aware reads/writes in feature services; pure rules such as `apps/api/src/payments/calendar.ts` |
| Database unit of work | Identity transaction, live scope and locking in `apps/api/src/database/database.service.ts` and `src/customer-domain/scope/customer-scope.ts` |
| Durable integrity | Versioned SQL, grants, constraints, RLS and idempotency records; Drizzle represents the runtime schema |
| Environment/release | Encrypted values in the config repo; application/config runbooks own target and release procedures |

Imports follow these responsibilities: the API never imports web code, and browser code never imports database/server transports. Within the API, use explicit module exports and cohesive services; do not call a sibling controller or add circular `forwardRef` wiring to hide a dependency problem. A small pure rule may be a function rather than an injectable class. Add shared code only when there is a real shared meaning and a safe dependency direction.

## Principles applied to real changes

| Principle | Gymtrack rule | Misuse to avoid |
|---|---|---|
| YAGNI | Implement today's accepted behavior; add extensibility when a real caller requires it | Generic CRUD engines, speculative billing variants or infrastructure for imagined scale |
| KISS | Prefer the smallest explicit flow that handles required success, denial and failure states | Compressing readable domain logic into clever expressions or deleting safety checks |
| DRY | Give a stable business fact one owner; extract repeated behavior when it changes for the same reason | Merging all validators/mappers because fields look alike; request, persistence-grant and response allowlists serve different boundaries |
| Single responsibility / cohesion | Separate HTTP mapping, domain calculation and I/O where they change independently | A controller doing SQL and pricing, or a generic service controlled by many feature flags |
| Composition and dependency inversion | Reuse Nest DI for genuine collaborators; inject external behavior where replacement/testing needs it | A base class, interface and factory for every single implementation |
| Explicit contracts | Validate untrusted input and map intentional output; preserve omitted versus null PATCH semantics | Passing database models or arbitrary request objects directly across trust boundaries |
| Incremental change | Refactor a tested seam or deliver a small complete slice with compatible callers | Mixing a feature, framework upgrade and repository reorganization in one diff |

A useful comment explains a non-obvious invariant, external quirk or tradeoff. Put a local reason near its code, cross-module reasoning in the owning guide, and task history/evidence in the issue/MR. Do not document every method, repeat types or turn comments into a second implementation.

## Patterns we already have, and when to add more

- **Adapter and explicit mapping:** preserve the canonical web/API transport and feature validators/mappers. Keep provider-specific details at boundaries. Shared TypeScript types alone are not runtime validation.
- **Pure domain functions:** calendar/validity calculations take explicit inputs; I/O and identity resolution remain in their services. Test edge cases without a live service.
- **Transactional unit of work:** pass the existing identity `tx` through related work; do not open a second independent transaction to simulate atomicity.
- **Idempotent command:** `apps/api/src/payments/idempotency.ts` and `period-command.ts` record the request identity/hash and resource reference with the mutation and audit; replay reads the resource through the authorized scope. Preserve live authorization on replay. This is not a guarantee for every POST/PATCH in the app.
- **Separate read/write services:** existing domain modules use this for clarity. It does not require CQRS/event sourcing, a message bus, or separate read databases.

Use a Strategy only when real interchangeable policies exist; plain branching over a small fixed domain can be clearer. Add a queue/outbox only for an accepted asynchronous operation that needs durable delivery/retry; define its idempotency, failure/recovery and deployment owner. Add caching only with a specified key, tenant scope, invalidation and freshness contract. None of these mechanisms is activated merely by appearing in this guide.

## Optimize from evidence

For a performance task, record the endpoint/journey, data size, environment/region, revisions, cold versus warm conditions, request/query count, relevant timings and target. Use repeated comparable observations; report median/tail latency when sample size supports it. Do not call a single preview request or a development build a production benchmark.

1. Locate the bottleneck: browser rendering/bundle, auth/network round trips, API processing, query plan/lock wait or pool saturation.
2. Choose the smallest change and preserve correctness. Bound list sizes, retain deterministic ordering/pagination and remove unnecessary sequential calls or N+1 queries without widening tenant scope. Select only needed data when changing a query; do not mechanically rewrite reviewed mappings.
3. For SQL, use representative isolated fixtures and inspect the query plan. `EXPLAIN ANALYZE` executes the statement; never run write statements or load tests against hosted data as routine diagnosis. Indexes are versioned migrations with write/storage costs, not automatic fixes.
4. Retest the same scenario and affected denial/consistency paths. Report before/after and limitations; if the evidence does not improve, do not claim optimization.

For web, preserve small Client Component boundaries and parallelize only independent work after auth prerequisites. Measure bundle/render cost before adding memoization, lazy loading or new libraries. For API/database, keep transactions short and remote I/O outside them. Preserve reviewed connection limits and organization locks: raising per-instance concurrency can exhaust the shared pool, and a per-instance setting is not a global connection budget. Caching authorization or removing locks/grants for speed is not an acceptable optimization.

## Scaling and shipping decisions

Prefer improving module boundaries, bounded queries, query plans and the existing deployment before adding distributed components. A service split, new datastore, worker or adapter needs a concrete constraint: what is measured, why the current design cannot meet it, alternatives, consistency/authorization effects, cost/operational ownership and verification/recovery. Keep that decision in the issue/MR; write durable rationale in the owning guide when it changes repository architecture.

Ship compatible slices. Breaking API changes coordinate callers; schema changes preserve the deployed API and follow the migration runbook. Do not run destructive old-schema removal while old callers still require it. Keep refactoring separate where doing so preserves a useful review/rollback boundary. Read [task workflow](task-workflow.md), [Git/CI](git-ci-shipping.md) and [delivery](../simple-delivery.md) for actual merge/release gates. No generic design principle waives final-SHA CI, independent review, SQL authorization or hosted acceptance.

## Primary references

- YAGNI, including its limits: https://martinfowler.com/bliki/Yagni.html
- Costs and tradeoffs of starting with microservices: https://martinfowler.com/bliki/MonolithFirst.html
- Avoiding the wrong abstraction: https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction
- Nest providers and DI: https://docs.nestjs.com/providers
- Next.js production optimization: https://nextjs.org/docs/app/guides/production-checklist
- Next.js bundle analysis (check installed-version support): https://nextjs.org/docs/app/guides/package-bundling
- PostgreSQL query plans: https://www.postgresql.org/docs/17/using-explain.html (use the matching server version when diagnosing hosted queries)

These sources inform the choices above; they do not establish Gymtrack load/capacity targets or prove an unmeasured performance improvement.

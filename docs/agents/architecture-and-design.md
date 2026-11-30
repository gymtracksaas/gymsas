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

### Balancing YAGNI, KISS and DRY

These three principles keep the codebase small, readable and cheap to change:

| Principle | Guards against | Risk if overdone | In code review |
|---|---|---|---|
| **YAGNI** | Over-engineering, unused features and speculative abstractions | Ignoring obvious, imminent needs | If a piece of code exists only because "we might need this later," ask to remove it |
| **KISS** | Complexity, cleverness and unnecessary class hierarchies | Oversimplifying real domain complexity | If you have to pause to understand it, ask for a simpler, more direct version |
| **DRY** | Duplicated business logic and inconsistent changes | Premature abstraction that couples unrelated code | Extract only when duplicated blocks represent the same business concept; keep look-alike code that changes for different reasons separate |

DRY often pulls against KISS and YAGNI: abstracting too early creates speculative, tightly coupled code. Apply the **rule of three**: tolerate duplication twice and refactor on the third real occurrence, once the shared pattern is clear.

**Day-to-day rules:**

- Do not add configuration, parameters, flags or extension points without a current use case (**YAGNI**).
- Prefer plain functions and straightforward control flow over clever expressions or class hierarchies; a teammate should understand a function in one read (**KISS**).
- Keep each business rule, validation threshold and shared constant in one place and reuse it rather than copying (**DRY**).
- Duplicate until the third real occurrence, then abstract.

## Extend a feature without adding another path

1. Find the existing entry points, callers, public contract, implementation and tests before editing. Name the owner of the behavior. A web action relays a domain operation; the API service and restricted transaction enforce it.
2. Extend the feature's existing validators, response mappers, services and UI components. Keep request validation, persistence fields and public response keys explicit at their own boundaries. A new database column must not become a new writable or response field automatically. Keep unknown-label error fallbacks safe.
3. Update affected callers, contracts and behavior tests together. When replacing an internal prop, helper or presentation path, migrate its actual consumers and remove the superseded implementation in the same bounded change. Search imports, re-exports, dynamic references and tests before calling code unused. Preserve external API compatibility; add a compatibility path only for a real supported caller.
4. Keep types honest: parse untrusted values at entry boundaries, narrow them before use and model required states explicitly. Do not use `any`, unchecked assertions or suppression directives to hide a contract mismatch. Use descriptive domain names and cohesive functions; there is no arbitrary file-size or abstraction quota.
5. Verify the affected success, denial and failure/recovery paths with the [testing guide](testing-debugging.md#choose-tests-that-prove-behavior). Remove obsolete branches and arguments within the accepted scope, update the owning guide when its rule changes and report verification gaps. Keep unrelated cleanup out of the diff.

## Code without explanatory comments

- Do not add explanatory inline/block comments, JSDoc, commented-out code, TODO/FIXME notes or ticket-history headers to handwritten application, test or script code. Express behavior through domain names, types, explicit control flow and focused functions. Test names state the scenario and expected result.
- Keep durable constraints and external quirks in the owning Markdown guide, linked to the relevant path/symbol. Keep task history, temporary workarounds and verification evidence in the issue/MR. Preserve a necessary reason before removing its existing comment; do not discard a security or compatibility constraint just to remove prose.
- Remove explanatory comments from code being changed within the task's scope. A repository-wide removal is a separate bounded change; do not strip unrelated files during feature work or mechanically delete comment-like text inside strings, URLs or regular expressions.
- Preserve machine-required syntax and notices, including shebangs, compiler/linter/coverage/bundler directives and license notices. Preserve generated/framework-managed content and applied SQL migration history. These exceptions do not authorize new suppressions, test exclusions or security bypasses; any such change needs its own evidence and review.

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

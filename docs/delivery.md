# Delivery and coordination

This guide owns active vs. disabled delivery routes, the supervised DEV
coordination sequence, and the offline delivery internals (`scripts/delivery/`).
For PROD releases, use [production/rollout.md](production/rollout.md).

## Active delivery state

- **Application repository:** GitHub `gymtracksaas/gymsas` (development targets
  `develop`; reviewed production releases target `main`).
- **Configuration repository:** GitHub [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config)
  (`main`), owning SOPS-encrypted values, `variables.json`, and target
  definitions ([workflow guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md),
  [environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md)).
- **CI and deployment** GitHub Actions validates PRs and both branches. Vercel builds DEV from develop. A merge into `main` can start the [automated release](production/rollout.md#automated-release). GitHub Actions owns config-only
  DEV sync gated by `CONFIG_DEV_DELIVERY_ENABLED=true`.
- **SQL migrations:** The guarded manual premerge DEV procedure in
  [database-migrations.md](database-migrations.md) remains authoritative.
- **Target registry:** [environments.json](environments.json) maps the verified
  DEV and PROD Supabase project refs. Always verify live targets before any
  write or release.

| Change | Repository & target | Delivery consequence |
| --- | --- | --- |
| Web/API or SQL | App MR into `develop` | GitHub Actions (`validation-gate`) + exact-SHA review; local acceptance by agent, hosted verification by owner |
| DEV config/vars | `pnpm config:edit dev web\|api` → config `main` | Config-only DEV sync when enabled; does not migrate SQL or prove app deployment |
| PROD config/vars | `pnpm config:edit prod web\|api` → config `main` | Config change only; PROD app deployment stays owner-controlled |
| PROD release | Reviewed `develop` → `main` | The merge can deploy PROD on its own. Follow the [automated release](production/rollout.md#automated-release) and [standing authorization](../AGENTS.md#standing-authorization) |

`DATABASE_URL` is API-only runtime config (`gymtrack_runtime`).
`MIGRATION_DATABASE_URL`, SOPS keys, and provider tokens stay out of runtime
config. Browser `NEXT_PUBLIC_*` variables are public.

## Supervised DEV sequence

1. **Identify scope & authority:** Record issue, branch/SHA, target, and any
   paired config SHA. Classify as app-only, SQL, config-only, or coordinated.
   Check [standing authorization](../AGENTS.md#standing-authorization); code or
   MR permission does not authorize a release.
2. **Prepare & validate:** Start from updated `develop`, run focused checks
   ([agents/testing.md](agents/testing.md)), push, fill the
   [MR template](../.github/pull_request_template.md), and verify
   exact-SHA CI ([ci-cd.md](ci-cd.md#full-github-validation)).
3. **Apply DEV SQL (only if schema changed):** Follow
   [database-migrations.md](database-migrations.md#author-and-apply) before
   merging (`pnpm env:run MIGRATION_DATABASE_URL pnpm db:plan:dev` → `pnpm env:run MIGRATION_DATABASE_URL pnpm db:apply:dev` with interactive
   `APPLY DEV`), keeping one applied-but-unmerged candidate. Preserve the
   receipt and verify restricted-runtime behavior.
4. **Merge:** Recheck source SHA, target, conflicts, required CI, and review or
   authorized exception ([ci-cd.md](ci-cd.md#record-review-or-an-owner-exception)).
   Record the actual merge SHA and applied-SQL mapping.
5. **Post-merge & handoff:** Verify `validation-gate` on the merged `develop`
   SHA, or `release-gate` on `main`. Hand the owner
   the exact app/config/SQL tuple, CI links, receipt, and compatibility notes
   for hosted verification. After the DEV deployment, run the
   [clock data checks](production/rollout.md#clock-data-checks) with the DEV
   API's `DATABASE_URL`.

## Stop and recover from partial results

| Observed result | Next action |
| --- | --- |
| SQL fails, times out, or crashes mid-apply | Stop further mutation. Inspect live history/catalog and receipt before any forward correction; never blind-replay or rewrite applied SQL |
| Merge/provider request loses response | Inspect actual refs, operation IDs, and deployment state before retrying |
| API succeeds but web/config fails | Record actual versions; choose a compatible forward fix or rollback (note: Vercel rollback never undoes SQL) |
| Approval, SHA, or target changes | Stop the affected phase and renew CI/review for the new identity |

## Delivery internals (MR03–MR06)

Historical integration details follow. The legacy collectors are offline and must not be used to authorize releases.

Offline modules under `scripts/delivery/` implement contracts, read-only
evidence collection, trusted execution isolation, and durable state for
authorized rehearsals. **Live delivery remains disabled** — these modules hold
no live credentials and are not wired to unattended merging, migrations, or
publishing. Verify with `pnpm test:delivery`.

### Contracts

`scripts/delivery/evidence-contract.mjs`, `release-contract.mjs`,
`lifecycle-contract.mjs`, and `helper-input-contract.mjs` (fixtures in
`scripts/delivery/fixtures/`, release schema in
`scripts/delivery/fixtures/release-contract/SCHEMA.md`):

- Separates immutable reviewed policy, candidate bytes, authenticated service
  observations, and trusted persisted state (never candidate-supplied booleans).
- Binds exact SHAs, executed CI config, canonical job sets
  (`scripts/ci/circleci-evidence.mjs`), non-author reviews, approvals,
  revocations, sealed release payload digests, lifecycle holds, and the four
  helper roots (`policyRoot`, `candidateAppRoot`, `candidateConfigRoot`,
  `privateOutputRoot`).

### Evidence collection (historical rehearsal)

`scripts/delivery/evidence-http.mjs`, `circleci-collector.mjs`,
`gitlab-collector.mjs`, and `evidence-collector.mjs` (`collectEvidence`) model
the retired CircleCI/GitLab evidence path. **Do not use them for live GitHub
shipping** — use `gh`, GitHub Actions checks, and [ci-cd.md](ci-cd.md) instead.

- GET-only bounded transport; rehearsal collectors still read recorded CircleCI
  config/job fixtures and GitLab MR fixtures (**8 feature / 4 `develop` / 7 `main`**
  canonical job sets, each including `validation-gate`) for offline contract tests.
- Requires all requested kinds to succeed; on denial still returns
  `observationUpdate` with `authority: 'none'` so callers can persist history
  without treating collector output as committed state.

### Execution isolation

`scripts/ci/trusted-process.mjs`, `scripts/delivery/privileged-entry.mjs`, and
`scripts/delivery/policy-installation.manifest.json` (activation disabled):

- Enforces pinned policy inputs, fixed executable paths, capability-scoped
  environments (no `HOME`), and Git config boundaries.
- Reserved policy/state branches (`ops/delivery-policy`, `ops/delivery-state`)
  are excluded from CI validation workflows.

#### Credential-stripped legacy git paths

- Migration helpers (`scripts/db/assert-current-develop.mjs`,
  `scripts/db/check-history.mjs`, `scripts/db/regenerate-candidate-catalogs.mjs`)
  run via `runTrustedProcess` (`default` capability: no token, no `HOME`, forced
  Git config) against the candidate repo; credentialed fetches never use them.
- Unprivileged Git helpers (`scripts/ci/assert-current-head.mjs`,
  `scripts/delivery/assert-current-main.mjs`, direct CI Git steps) hold no
  privileged capability.
- The retained legacy coordinator (`scripts/delivery/coordinator.mjs`) still
  clones the legacy GitLab config project while keeping the parent environment;
  it remains disabled and is an activation blocker, not isolated execution.

### Durable state

`scripts/delivery/state-store.mjs` and `scripts/delivery/state-store-cli.mjs`
for authorized rehearsals on `ops/delivery-state`:

- Exact-parent fast-forward commits confirmed only by remote read-back, storing
  immutable receipts, evidence history, and persistent holds.
- Rehearsal CLI commands: `read`, `bootstrap`, `apply-transition`
  (`reconcile` and `transfer-hotfix` require `--verification-file` with
  `workersStoppedEvidence` and `providerInspection`), `apply-history`, and
  read-back-only `resolve-uncertain`. Outputs one JSON object per call and
  never echoes payloads.
- Confirmed claims return `authority: 'state-only'` (provenance only — callers
  must independently re-verify current evidence and provider state).

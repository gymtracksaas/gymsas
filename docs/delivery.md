# Delivery and coordination

This guide owns active vs. disabled delivery routes, the supervised DEV
coordination sequence, and the offline delivery internals (`scripts/delivery/`).
For PROD releases, use [production/rollout.md](production/rollout.md).

## Active delivery state

- **Application repository:** GitLab `trackgym101/gymsas` (development targets
  `develop`; reviewed production releases target `main`).
- **Configuration repository:** GitHub [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config)
  (`main`), owning SOPS-encrypted values, `variables.json`, and target
  definitions ([workflow guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md),
  [environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md)).
- **CI vs. deployment:** GitHub Actions + managed runners (`pnpm ci:run`,
  `EGA-BUILDS/gymtrack-ci-cd`) runs validation only — no CI job applies hosted
  SQL or deploys the app. Native GitLab runner jobs are disabled and CircleCI
  triggers are paused. Vercel Git integration builds DEV previews from `develop`
  independently; feature branches do not deploy. GitHub Actions owns config-only
  DEV sync gated by `CONFIG_DEV_DELIVERY_ENABLED=true`.
- **SQL migrations:** The guarded manual premerge DEV procedure in
  [database-migrations.md](database-migrations.md) remains authoritative.
- **Target registry:** [environments.json](environments.json) maps the verified
  DEV and PROD Supabase project refs. Always verify live targets before any
  write or release.

| Change | Repository & target | Delivery consequence |
| --- | --- | --- |
| Web/API or SQL | App MR into `develop` | GitHub Actions + managed runners (`pnpm ci:run`) + exact-SHA review; local acceptance by agent, hosted verification by owner |
| DEV config/vars | `pnpm config:edit dev web\|api` → config `main` | Config-only DEV sync when enabled; does not migrate SQL or prove app deployment |
| PROD config/vars | `pnpm config:edit prod web\|api` → config `main` | Config change only; PROD app deployment stays owner-controlled |
| PROD release | Reviewed `develop` → `main` | Follow [production/rollout.md](production/rollout.md) and [standing authorization](../AGENTS.md#standing-authorization) |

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
   [MR template](../.gitlab/merge_request_templates/Default.md), and verify
   exact-SHA CI ([ci-cd.md](ci-cd.md#full-github-validation)).
3. **Apply DEV SQL (only if schema changed):** Follow
   [database-migrations.md](database-migrations.md#author-and-apply) before
   merging (`pnpm db:plan:dev` → `pnpm db:apply:dev` with interactive
   `APPLY DEV`), keeping one applied-but-unmerged candidate. Preserve the
   receipt and verify restricted-runtime behavior.
4. **Merge:** Recheck source SHA, target, conflicts, required CI, and review or
   authorized exception ([ci-cd.md](ci-cd.md#record-review-or-an-owner-exception)).
   Record the actual merge SHA and applied-SQL mapping.
5. **Post-merge & handoff:** Verify full unskipped `pnpm ci:run --watch` on the
   merged `develop` SHA (or `main`). Hand the owner
   the exact app/config/SQL tuple, CI links, receipt, and compatibility notes
   for hosted verification.

## Stop and recover from partial results

| Observed result | Next action |
| --- | --- |
| SQL fails, times out, or crashes mid-apply | Stop further mutation. Inspect live history/catalog and receipt before any forward correction; never blind-replay or rewrite applied SQL |
| Merge/provider request loses response | Inspect actual refs, operation IDs, and deployment state before retrying |
| API succeeds but web/config fails | Record actual versions; choose a compatible forward fix or rollback (note: Vercel rollback never undoes SQL) |
| Approval, SHA, or target changes | Stop the affected phase and renew CI/review for the new identity |

## Delivery internals (MR03–MR06)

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

### Evidence collection

`scripts/delivery/evidence-http.mjs`, `circleci-collector.mjs`,
`gitlab-collector.mjs`, and `evidence-collector.mjs` (`collectEvidence`):

- GET-only bounded transport; reads CircleCI executed config and canonical job
  sets (**8 feature / 4 `develop` / 7 `main`**, each including
  `validation-gate`) plus GitLab MR head, approvals, and note history.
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

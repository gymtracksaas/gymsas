# Superseded Wave 0 checklist (historical baseline, not current backlog)

> Preserved from `docs/wave-0/implementation-checklist.md` at the reviewed develop baseline. Its observations and statuses are dated; use [current guidance](../../../AGENTS.md) and [delivery](../../simple-delivery.md) for present operations.

# Wave 0 implementation checklist

## Baseline recorded 2026-09-28

- Application source of truth: `trackgym101/gymsas` on GitLab. `main` was fetched from `git@gitlab-gymsas:trackgym101/gymsas.git` at `59951ee3915949a8c3833688d69b56e441f8831c`. Work is isolated in `feat/wave-0-delivery-foundation`, based on that exact commit.
- The existing `/home/ubuntu/gymsas` checkout is a clean historical GitHub mirror on `feat/api-nestjs-bootstrap`; it was left untouched.
- Config source: `trackgym101/gymsas-config` on GitLab, clean at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. Bootstrap MR !1 is already merged; this work does not repeat it.
- App main pipeline #10 (`2885669616`, SHA `59951ee3915949a8c3833688d69b56e441f8831c`) passed as an external/import pipeline. The checked-in app CI was approval-only and read `GITLAB_API_TOKEN` in MR jobs.
- Config main pipeline #2 (`2889613337`, SHA `24a20ed5c810ba7be6cde04520aade1fb18748ae`) passed its bootstrap guard. SOPS and secret synchronization are not active.
- Main is protected; the observed GitLab project settings require a successful pipeline and resolved discussions. Developers cannot push or merge directly. Three unrelated MRs were open at baseline: !7, !8, and !9.
- The connected Supabase account did not identify a Gymtrack project. Its visible project is named `EGA SKILLS` and is unrelated, so it is not a DEV target. The connected Vercel team likewise did not identify Gymtrack web/API projects. No project IDs, URLs, regions, or credentials are inferred from them.

## Execution order and status

| Task | Dependencies | Status | Evidence / remaining work |
| --- | --- | --- | --- |
| W0-01 Toolchain and reproducible checks | — | Implemented; local checks pass | Pinned Node/pnpm, root commands, README and ports. `pnpm install --frozen-lockfile` and `pnpm check` pass locally; web has lint/typecheck/build but no behavioral suite. Deployment runtime remains unverified. |
| W0-02 Environment register and safe defaults | —; app wiring follows W0-01 | Partially implemented; externally blocked | Nonsecret registers, safe local API/CORS defaults and fail-closed DEV migration host guard are committed. Gymtrack Supabase/Vercel identities and credentials are unavailable. |
| W0-03 MR application validation | W0-01 | Application validation implemented and demonstrated; GitLab settings review remains | MR/main CI uses frozen install and same-project source/head validation around all app checks; job definitions request no deployment secrets or DB writes. Pipeline #21 passed; deliberate TypeScript failure failed as expected in #23; repaired head passed in #25. The restored `check_approval` job on current MR head `493dc463` failed as expected without a teammate approval in pipeline #33, while application validation passed. GitLab blocked merge with `ci_must_pass`. After a teammate approves the current head, retry the failed job and require a passing current-head pipeline. Admin must inspect token scope/exposure and other project/group variable protection; no native required-approval rule exists on GitLab Free. |
| W0-04 SQL migration workflow | W0-01, W0-02 | Partially implemented; remote proof blocked | Pin CLI, SQL history location, read-only list/dry-run and main-only apply guard. No baseline app schema exists. Wrong-target/local guard tests; no remote apply or no-op reapply proof without verified DEV. |
| W0-05 Serialized DEV delivery | W0-02, W0-03, W0-04 | Blocked on identities, credentials and runtime mapping | Main SHA guard and latch invariant tests exist; there is no active shared migration/deploy/smoke resource-group job or persistent failure/recovery control yet. |
| W0-06 Local, MR Preview and stable DEV wiring | W0-02, W0-05 | Blocked on external mappings | Local API port/CORS defaults documented; apps are not connected to a Gymtrack Supabase or paired hosted web/API because targets are unverified. |
| W0-07 Context and synthetic fixtures | W0-01 | Implemented as contract | Define domain vocabulary, Wave 1 context/no-access contract, Atlas/Rif synthetic test-world and ownership; no tables or fixtures created. |
| W0-08 Controlled PROD release | W0-05, W0-06 | Partially implemented; release blocked | Release pin/agreement/order validator is tested. No PROD identity, release deployment job, Vercel bypass control, real empty-PROD rehearsal, or actual three agreements. GitLab Free cannot technically enforce the three-person agreement. |
| W0-09 Agent and workflow docs | W0-01, W0-02, W0-07; finalize after W0-05, W0-08 | Partially implemented | Root/API guidance and supporting links added; docs explicitly say shared delivery is not active. Final deployment procedure and verified identity register await W0-05/08 activation. |
| W0-10 Onboarding and evidence | W0-03 through W0-09 | Partially implemented; rehearsal blocked | Evidence index records observed checks only. No second developer or verified hosted target was available for fresh-clone/hosted rehearsal. |

## Evidence rules

Record tester, UTC time, commit SHA, environment, command or scenario, expected result, actual result, outcome, and a link to logs or an MR. A deployment badge is not application evidence. Never include secret values, credential-bearing URLs, private SSH keys, or private age identities.

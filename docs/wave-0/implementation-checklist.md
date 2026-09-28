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
| W0-01 Toolchain and reproducible checks | — | In progress | Pin Node/pnpm, add root commands, document ports, run every existing app check. Vercel runtime still needs a verified Gymtrack project. |
| W0-02 Environment register and safe defaults | —; app wiring follows W0-01 | Blocked on external identities | Register verified refs and Vercel mappings when supplied; add fail-closed DEV defaults and target checks. |
| W0-03 MR application validation | W0-01 | Pending | Current-head frozen install and all existing web/API checks; remove token-based approval job; demonstrate failed and repaired MR heads if project settings allow. |
| W0-04 SQL migration workflow | W0-01, W0-02 | Pending / target blocked | Pin CLI, add ordered migration workflow and wrong-target guard. Do not reset or mutate an unverified remote project. |
| W0-05 Serialized DEV delivery | W0-02, W0-03, W0-04 | Blocked on external identities and credentials | One resource-group job for migrations, compatible app deployment, smoke and SHA/history recording; stale-head check, latch and explicit recovery. |
| W0-06 Local, MR Preview and stable DEV wiring | W0-02, W0-05 | Blocked on external mappings | Safe local origins and exact preview pairing; no PROD secrets or preview migrations. |
| W0-07 Context and synthetic fixtures | W0-01 | Pending | Define domain vocabulary, Wave 1 context/no-access contract, Atlas/Rif fixtures and ownership; no payment/date rules. |
| W0-08 Controlled PROD release | W0-05, W0-06 | Blocked on PROD project and three recorded agreements | Fail-closed exact app/config SHAs and migration range; prevent Vercel main-to-PROD bypass; rehearse only against verified empty PROD. |
| W0-09 Agent and workflow docs | W0-01, W0-02, W0-07; finalize after W0-05, W0-08 | Pending | Root/API guidance and links to verified register, migrations, release runbook, both specs and separate config repo. |
| W0-10 Onboarding and evidence | W0-03 through W0-09 | Blocked on another developer and external environments | Record only runs actually observed; keep unavailable acceptance criteria explicitly unrun. |

## Evidence rules

Record tester, UTC time, commit SHA, environment, command or scenario, expected result, actual result, outcome, and a link to logs or an MR. A deployment badge is not application evidence. Never include secret values, credential-bearing URLs, private SSH keys, or private age identities.

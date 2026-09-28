# Wave 0 evidence index

Each entry records an observed run. Missing entries and unrun acceptance criteria remain unrun; a green hosting deployment is not application evidence.

| Tester | UTC time | Commit SHA | Environment | Command/scenario | Expected | Actual | Outcome | Log/MR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Codex on VM as ubuntu | 2026-09-28, exact time not captured | `59951ee3915949a8c3833688d69b56e441f8831c` | GitLab app baseline | Inspect project/branch/pipelines/open MRs and `git ls-remote` current main | Record current GitLab main and baseline gates | Main protected at observed SHA; main pipeline #10 passed as external/import; existing CI approval-only; MRs !7/!8/!9 open | Complete, read-only; timestamp gap disclosed | [Main pipeline #10](https://gitlab.com/trackgym101/gymsas/-/pipelines/2885669616) |
| Codex on VM as ubuntu | 2026-09-28, exact time not captured | `24a20ed5c810ba7be6cde04520aade1fb18748ae` | Config repo baseline | Inspect merged bootstrap README/workflow/CI/ignore and main pipeline | Confirm bootstrap status; do not repeat it | Bootstrap guard passed; no active SOPS, secrets, sync, or production release | Complete, read-only; timestamp gap disclosed | [Config pipeline #2](https://gitlab.com/trackgym101/gymsas-config/-/pipelines/2889613337) |
| Codex on VM as ubuntu | 2026-09-28, exact time not captured | `59951ee3915949a8c3833688d69b56e441f8831c` | Connected Supabase and Vercel accounts | Inventory Gymtrack target projects | Verify DEV and separate PROD identities | No Gymtrack targets identified; unrelated visible projects excluded | Blocked / no target | [Environment register](../environments.md) |
| — | — | — | Another developer's machine | Fresh-clone onboarding and hosted DEV start | Install, run both apps and checks without Docker | Not run; another developer and verified DEV configuration unavailable | Unrun | — |

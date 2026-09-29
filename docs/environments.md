# Environment identity register

This file contains non-secret identifiers only. A CLI account project listing verifies the account can identify a project, not the authority or identity of database credentials or runtime roles. A target marked **BLOCKED** must not be guessed or used.

| Environment | Supabase identity reported by team | Vercel web/API project IDs and stable URLs | Status |
| --- | --- | --- | --- |
| DEV (also preproduction acceptance) | CLI identity: `gym track DB DEV-TEST`; ref: `hlycqcypnlycidpgkkyb`; API: `https://hlycqcypnlycidpgkkyb.supabase.co`; region: Ireland (`eu-west-1`); [dashboard](https://supabase.com/dashboard/project/hlycqcypnlycidpgkkyb). | BLOCKED — no Gymtrack web/API projects or mappings verified. | Project identity and existing migration history were checked read-only via CLI. Runtime role and migration credential are unverified; no shared-DEV write was made. |
| PROD | Docs ref: `jxidgoleefgdalfpjsji`; API: `https://jxidgoleefgdalfpjsji.supabase.co`; [docs dashboard link](https://supabase.com/dashboard/project/jxidgoleefgdalfpjsji). CLI account separately lists `gym track DB PROD` as ref `jxjdgoleefgdqlfpjsji`. | BLOCKED — identity mismatch unresolved; no Production projects/domains or bypass control verified. | The CLI PROD ref differs from docs. PROD was not linked, inspected, or targeted. Never choose either ref until an administrator resolves the mismatch. |

These refs are public identifiers, not credentials. The machine-readable register keeps DEV `verified: false`: CLI identity and migration-list checks do not verify a deployable API runtime role or authorize writes. An administrator must independently verify the dedicated DEV migration credential and approve the serialized integration workflow before enabling any migration write. The `migrate_dev` job remains closed until that evidence is recorded; runtime-role provisioning is a separate later milestone. PROD authorization remains a separate release step.

## Credential ownership and storage

- Real values belong in ignored developer-local env files, protected GitLab CI/CD variables, or the matching Vercel project's environment settings. The values themselves never belong in this repository.
- The separate `trackgym101/gymsas-config` repository is bootstrap-only on main at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. Its separate Draft MR !2 records the reported identities, but is not active SOPS secret synchronization. No age recipients, encrypted environment files, decryption job, Vercel sync, or release-time PROD selection are active on main.
- Secret owners and storage paths remain BLOCKED until the authorized developers and project administrators identify them. Keep migration credentials separate from API runtime credentials; Auth administration credentials are outside Wave 0.

## Safe local defaults

`GYMTRACK_TARGET_ENV` defaults to `dev`; API listens on `3001`, web on `3000`, and API CORS permits only `http://localhost:3000` unless an explicit exact-origin list is configured. The DEV migration guard refuses to proceed while `verified` is false. The CLI-reported PROD ref conflicts with the documented PROD ref; neither is authorized for use until resolved. There is no PROD fallback.

Browser variables such as `NEXT_PUBLIC_*` are public. API-only database credentials must never be copied to web settings. Preview API CORS must list explicit verified preview origins; do not allow `*`. Feature branches and previews have no migration credential or schema-write job. The current scaffold has not yet been wired to the reported Gymtrack DEV API.

## Verification to complete

For each project, confirm display name, ref, dashboard URL, region, API URL, existing schema/migration history, and authorized credential owner against the actual service dashboard/API. Record GitLab variable names/owners and secret-store locations; Vercel team, web/API project IDs, root directories, stable URLs, runtime family and Preview/Production mappings; current application SHA and last applied migration. A Vercel deployment badge does not verify app behavior.

See [DEV migrations](database-migrations.md), [the production release runbook](releases/production.md), and the separate [config repository](https://gitlab.com/trackgym101/gymsas-config).

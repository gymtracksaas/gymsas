> Current workflow: [simple delivery](simple-delivery.md). Earlier setup/status notes below are historical; machine-readable target verification remains authoritative.

# Environment identity register

This file contains non-secret identifiers only. A CLI account project listing verifies the account can identify a project, not the authority or identity of database credentials or runtime roles. A target marked **BLOCKED** must not be guessed or used.

| Environment | Supabase identity reported by team | Vercel web/API project IDs and stable URLs | Status |
| --- | --- | --- | --- |
| DEV (also preproduction acceptance) | CLI identity: `gym track DB DEV-TEST`; ref: `hlycqcypnlycidpgkkyb`; API: `https://hlycqcypnlycidpgkkyb.supabase.co`; region: Ireland (`eu-west-1`); [dashboard](https://supabase.com/dashboard/project/hlycqcypnlycidpgkkyb). | BLOCKED — no Gymtrack web/API projects or mappings verified. | DEV project identity was independently verified through read-only CLI inspection. The repository owner confirmed `MIGRATION_DATABASE_URL` is now configured in GitLab. Migration execution is pending independent approval of the follow-up MR and merge into protected develop; no shared-DEV write was made. Runtime-role verification remains a separate milestone. |
| PROD | Docs ref: `jxjdgoleefgdqlfpjsji`; API: `https://jxjdgoleefgdqlfpjsji.supabase.co`; [docs dashboard link](https://supabase.com/dashboard/project/jxjdgoleefgdqlfpjsji). CLI account separately lists `gym track DB PROD` as ref `jxjdgoleefgdqlfpjsji`. | BLOCKED — identity mismatch unresolved; no Production projects/domains or bypass control verified. | The CLI PROD ref differs from docs. PROD was not linked, inspected, or targeted. Never choose either ref until an administrator resolves the mismatch. |

These refs are public identifiers, not credentials. The machine-readable register records DEV `verified: true` following independent verification of its project identity. The repository owner confirmed that `MIGRATION_DATABASE_URL` is now configured in GitLab; its value is not requested or recorded here. Migration execution remains pending independent approval of the follow-up MR and merge into protected develop. Protected `develop` is the authorized DEV integration branch; main promotion is not required and Production remains out of scope. The serialized manual `migrate_dev` job will still check the credential's direct DEV host and live migration preconditions before any write. Runtime-role provisioning and PROD authorization remain separate steps.

## Credential ownership and storage

- Real values belong in ignored developer-local env files, protected GitLab CI/CD variables, or the matching Vercel project's environment settings. The values themselves never belong in this repository.
- The separate `trackgym101/gymsas-config` repository is bootstrap-only on main at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. Its separate Draft MR !2 records the reported identities, but is not active SOPS secret synchronization. No age recipients, encrypted environment files, decryption job, Vercel sync, or release-time PROD selection are active on main.
- `MIGRATION_DATABASE_URL` is configured in GitLab for DEV migrations, as confirmed by the repository owner. Required controls remain protected, masked, hidden where supported, expansion disabled, and environment scope `dev-migrations`. Keep migration credentials separate from API runtime credentials; Auth administration credentials are outside Wave 0.

## Safe local defaults

`GYMTRACK_TARGET_ENV` defaults to `dev`; API listens on `3001`, web on `3000`, and API CORS permits only `http://localhost:3000` unless an explicit exact-origin list is configured. The DEV migration guard refuses to proceed while `verified` is false. The CLI-reported PROD ref conflicts with the documented PROD ref; neither is authorized for use until resolved. There is no PROD fallback.

Browser variables such as `NEXT_PUBLIC_*` are public. API-only database credentials must never be copied to web settings. Preview API CORS must list explicit verified preview origins; do not allow `*`. Feature branches and previews have no migration credential or schema-write job. The current scaffold has not yet been wired to the reported Gymtrack DEV API.

## Verification to complete

For each project, confirm display name, ref, dashboard URL, region, API URL, existing schema/migration history, and authorized credential owner against the actual service dashboard/API. Record GitLab variable names/owners and secret-store locations; Vercel team, web/API project IDs, root directories, stable URLs, runtime family and Preview/Production mappings; current application SHA and last applied migration. A Vercel deployment badge does not verify app behavior.

See [DEV migrations](database-migrations.md), [the production release runbook](releases/production.md), and the separate [config repository](https://gitlab.com/trackgym101/gymsas-config).

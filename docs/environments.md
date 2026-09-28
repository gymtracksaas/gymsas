# Environment identity register

This file contains non-secret identifiers only. **Reported** identities come from the project dashboard screenshots supplied by the team; they still need an administrator's independent dashboard/API check before any migration or deployment. A target marked **BLOCKED** must not be guessed or used.

| Environment | Supabase identity reported by team | Vercel web/API project IDs and stable URLs | Status |
| --- | --- | --- | --- |
| DEV (also preproduction acceptance) | Name: `gym track DB DEV-TEST`; ref: `hlycqcypnlycidpgkkyb`; API: `https://hlycqcypnlycidpgkkyb.supabase.co`; region reported: Ireland (`eu-west-1`); [dashboard](https://supabase.com/dashboard/project/hlycqcypnlycidpgkkyb). | BLOCKED — no Gymtrack web/API projects or mappings verified. | Reported, not independently verified. Migration guard remains closed. |
| PROD | Name: `gym track DB PROD`; ref: `jxidgoleefgdalfpjsji`; API: `https://jxidgoleefgdalfpjsji.supabase.co`; region reported: Frankfurt (`eu-central-1`); [dashboard](https://supabase.com/dashboard/project/jxidgoleefgdalfpjsji). | BLOCKED — no Gymtrack Production projects/domains or bypass control verified. | Reported, not independently verified. Never targeted by DEV script. |

These refs are public identifiers, not credentials. The machine-readable register at `docs/environments.json` records the reported refs and API URLs with `verified: false`. The direct DB hostname alone does not prove that a credential is authorized. An administrator must inspect both projects and their existing schema/migration history, verify project separation, and explicitly authorize the migration credential before setting DEV `verified: true`. PROD authorization remains a separate release step. The connected Supabase account previously exposed only an unrelated `EGA SKILLS` project, so these dashboard identities have not been independently checked from this environment.

## Credential ownership and storage

- Real values belong in ignored developer-local env files, protected GitLab CI/CD variables, or the matching Vercel project's environment settings. The values themselves never belong in this repository.
- The separate `trackgym101/gymsas-config` repository is bootstrap-only on main at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. Its separate Draft MR !2 records the reported identities, but is not active SOPS secret synchronization. No age recipients, encrypted environment files, decryption job, Vercel sync, or release-time PROD selection are active on main.
- Secret owners and storage paths remain BLOCKED until the authorized developers and project administrators identify them. Keep migration credentials separate from API runtime credentials; Auth administration credentials are outside Wave 0.

## Safe local defaults

`GYMTRACK_TARGET_ENV` defaults to `dev`; API listens on `3001`, web on `3000`, and API CORS permits only `http://localhost:3000` unless an explicit exact-origin list is configured. The DEV migration guard refuses to proceed while `verified` is false. It currently accepts only the direct migration database hostname matching the registered DEV ref; verify IPv6 connectivity on the runner or extend the guard to a separately verified session pooler hostname and username before activating remote migrations. The DEV-only script rejects PROD selection; there is no PROD fallback.

Browser variables such as `NEXT_PUBLIC_*` are public. API-only database credentials must never be copied to web settings. Preview API CORS must list explicit verified preview origins; do not allow `*`. Feature branches and previews have no migration credential or schema-write job. The current scaffold has not yet been wired to the reported Gymtrack DEV API.

## Verification to complete

For each project, confirm display name, ref, dashboard URL, region, API URL, existing schema/migration history, and authorized credential owner against the actual service dashboard/API. Record GitLab variable names/owners and secret-store locations; Vercel team, web/API project IDs, root directories, stable URLs, runtime family and Preview/Production mappings; current application SHA and last applied migration. A Vercel deployment badge does not verify app behavior.

See [DEV migrations](database-migrations.md), [the production release runbook](releases/production.md), and the separate [config repository](https://gitlab.com/trackgym101/gymsas-config).

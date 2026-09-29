# Environment identity register

This file contains non-secret identifiers only. A CLI account project listing verifies the account can identify a project, not the authority or identity of database credentials or runtime roles. A target marked **BLOCKED** must not be guessed or used.

| Environment | Supabase identity reported by team | Vercel web/API project IDs and stable URLs | Status |
| --- | --- | --- | --- |
| DEV (also preproduction acceptance) | Ref: `hlycqcypnlycidpgkkyb`; API: `https://hlycqcypnlycidpgkkyb.supabase.co`; region: Ireland (`eu-west-1`); [dashboard](https://supabase.com/dashboard/project/hlycqcypnlycidpgkkyb). | Vercel team `gym-track3`; web project `prj_TNOfaKUfdMwUVF2AxwxOePpWoihQ`, stable develop alias `https://gymsas-web-git-develop-gym-track3.vercel.app`; API project `prj_qxhY8dIMV3PpfRP2kUR3MshWkzDH`, stable develop alias `https://gymsas-api-git-develop-gym-track3.vercel.app`. | DEV identity and migration list were previously checked read-only. Migration `20260928225500` is applied and `20260929120000` is pending. Migration/runtime roles, Vercel project settings and variable scopes remain unverified; no shared-DEV write was made. |
| PROD | Ref: `jxjdgoleefgdqlfpjsji`; API: `https://jxjdgoleefgdqlfpjsji.supabase.co`; [dashboard](https://supabase.com/dashboard/project/jxjdgoleefgdqlfpjsji). | BLOCKED — production project settings, domains, variable scopes and bypass controls are not verified. | Ref corrected to the supplied PROD identity. PROD was not linked, inspected, or targeted. |

These refs are public identifiers, not credentials. DEV `verified: true` records project identity only. It does not verify a deployable API runtime role or authorize writes by itself. An administrator must provision and review the dedicated migration credential and protected serialized integration workflow before enabling a migration write. PROD authorization remains a separate release step.

## Credential ownership and storage

- Real values belong in ignored developer-local env files, protected GitLab CI/CD variables, or the matching Vercel project's environment settings. The values themselves never belong in this repository.
- The separate `trackgym101/gymsas-config` repository is bootstrap-only on main at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. Its separate Draft MR !2 records the reported identities, but is not active SOPS secret synchronization. No age recipients, encrypted environment files, decryption job, Vercel sync, or release-time PROD selection are active on main.
- Secret owners and storage paths remain BLOCKED until the authorized developers and project administrators identify them. Keep migration credentials separate from API runtime credentials; Auth administration credentials are outside Wave 0.

## Safe local defaults

`GYMTRACK_TARGET_ENV` defaults to `dev`; API listens on `3001`, web on `3000`, and API CORS permits only `http://localhost:3000` unless an explicit exact-origin list is configured. The DEV migration guard checks the registered identity. It does not provision or validate the migration role. There is no PROD fallback.

Browser variables such as `NEXT_PUBLIC_*` are public. API-only database credentials must never be copied to web settings. Preview API CORS must list explicit verified preview origins; do not allow `*`. Feature branches and previews have no migration credential or schema-write job. The current scaffold has not yet been wired to the reported Gymtrack DEV API.

## Verification to complete

For each project, confirm display name, ref, dashboard URL, region, API URL, existing schema/migration history, and authorized credential owner against the actual service dashboard/API. Record GitLab variable names/owners and secret-store locations; Vercel team, web/API project IDs, root directories, stable URLs, runtime family and Preview/Production mappings; current application SHA and last applied migration. A Vercel deployment badge does not verify app behavior. Vercel project settings and environment scopes were not accessible during this audit.

See [DEV migrations](database-migrations.md), [the production release runbook](releases/production.md), and the separate [config repository](https://gitlab.com/trackgym101/gymsas-config).

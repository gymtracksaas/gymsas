# Environment identity register

This file contains non-secret identifiers only. A value marked **BLOCKED** must not be guessed or used as a deployment target.

| Environment | Supabase project/name/ref/dashboard/region/API URL | Vercel web/API project IDs and stable URLs | Status |
| --- | --- | --- | --- |
| DEV (also preproduction acceptance) | BLOCKED — the connected Supabase account did not expose a Gymtrack project. The visible `EGA SKILLS` project is unrelated and is not an allowed target. | BLOCKED — the connected Vercel account exposed no Gymtrack web or API project. | No deploy or migration target verified |
| PROD | BLOCKED — no separate Gymtrack production project was visible or verified. | BLOCKED — no Gymtrack Production projects or domains were visible or verified. | Do not create, label, or target a project by inference |

## Credential ownership and storage

- Real values belong in ignored developer-local env files, protected GitLab CI/CD variables, or the matching Vercel project's environment settings. The values themselves never belong in this repository.
- The separate `trackgym101/gymsas-config` repository is bootstrap-only at `24a20ed5c810ba7be6cde04520aade1fb18748ae`. It has no active SOPS recipients, encrypted environment files, decryption job, Vercel sync, or release-time PROD selection. Its `secrets/` ignore and bootstrap CI guard must stay in place until encryption and trusted validation are activated together.
- Secret owners and storage paths are BLOCKED until the three authorized developers and the actual project administrators identify them. Keep migration credentials separate from API runtime credentials; Auth administration credentials are not part of Wave 0.

## Safe local defaults

`GYMTRACK_TARGET_ENV` defaults to `dev`; the API listens on `3001`, web on `3000`, and API CORS allows only `http://localhost:3000` unless an explicit exact-origin allowlist is provided. The machine-readable register at `docs/environments.json` deliberately has null identities. The DEV migration guard refuses to proceed until the project is verified and the direct migration database hostname exactly matches the registered DEV ref. The DEV-only script rejects PROD selection; there is no PROD fallback.

Browser variables such as `NEXT_PUBLIC_*` are public. API-only database credentials must never be copied to web settings. Preview API CORS must list explicit verified preview origins; do not allow `*`. Feature branches and previews have no migration credential or schema-write job. The current scaffold has not yet been wired to a hosted Supabase API because the Gymtrack DEV identity is not available.

## Values to fill after verification

For each environment, record the Supabase display name, project ref, dashboard URL, region and public API URL; GitLab variable names/owners and secret-store locations; Vercel team, web/API project IDs, root directories, stable URLs, runtime family and Preview/Production environment mapping; current application SHA and last applied migration. Verify all values against the actual service dashboard/API. A Vercel deployment badge does not verify app behavior.

See [DEV migrations](database-migrations.md), [the production release runbook](releases/production.md), and the separate [config repository](https://gitlab.com/trackgym101/gymsas-config).

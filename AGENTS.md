# Gymtrack repository guidance

- Canonical source: GitLab `trackgym101/gymsas`. Do not treat the historical GitHub mirror as an active source. Feature branches use merge requests targeting `develop`. Keep `develop` synchronized with the reviewed `main` baseline; production release controls remain separate.
- This is a pnpm monorepo: Next.js web in `apps/web`, NestJS API in `apps/api`. Use Node `24.18.0`, pnpm `11.15.0`, frozen installs, and the root scripts in `package.json`.
- Local development uses the hosted shared DEV project when its identity and credentials have been verified. Do not require Docker/local Supabase. DEV is verified in docs/environments.json. PROD remains blocked until its connection and creator evidence are verified; never guess target details.
- Keep real secrets, credential-bearing URLs, private SSH keys, and private age identities out of Git, logs, and examples. The distinct `gymsas-config` repository owns configuration. DEV SOPS synchronization is operational. The coordinated DEV/PROD path is opt-in; follow docs/simple-delivery.md for paired activation.
- `supabase/migrations/` is the sole schema history. Do not use an ORM-generated migration history or dashboard schema edits. Developers may apply registered migrations interactively to shared DEV using `pnpm db:apply:dev`, after coordinating with the team. Local and CI application share a database advisory lock. Feature/MR pipelines and Vercel previews must not mutate schema. The existing protected DEV migration job remains available. New production delivery remains disabled until its explicit activation checks pass.
- Shared DEV is also preproduction acceptance: it is not isolated by developer, branch, app preview, schema, Auth settings, or data ownership. Use synthetic fixtures and coordinate destructive acceptance work.
- A merge to `develop` integrates DEV only; it does not authorize a production release. PROD requires exact app/config SHAs, approved migration range, checked target identity, and three recorded developer agreements. GitLab Free does not technically enforce three-person release approval.
- Do not implement Wave 1 identity/tenancy tables or business features as part of Wave 0. Preserve the context contract and scope in the linked specs.

## Source contracts

- [Domain and context contract](CONTEXT.md)
- [Environment identity register](docs/environments.md) and machine-readable [target registry](docs/environments.json)
- [SQL migration workflow](docs/database-migrations.md)
- [Controlled production release](docs/releases/production.md)
- [Wave 0 spec](https://app.notion.com/p/3e86fb0cea4b8122b417ce3ecb318715)
- [Wave 1 spec](https://app.notion.com/p/3e86fb0cea4b81e89691ea496f578ed3)
- [Separate config repository](https://gitlab.com/trackgym101/gymsas-config)
- [Generated web guidance](apps/web/AGENTS.md)

Run `pnpm check` before requesting review. Keep app validation separate from reviewer approval; do not add agent-specific approval rules. Update supporting docs when a workflow or verified environment changes.

# Stack and dependency ownership

Gymtrack uses a pnpm workspace with a Next.js/React web app, NestJS ESM API, TypeScript, Supabase Auth and PostgreSQL, Drizzle/Postgres.js, CircleCI validation, GitLab source/MRs and Vercel. Read root and app `package.json` files and `pnpm-lock.yaml` for current declarations/resolved versions; the pinned Node/pnpm values and tool scripts are in the repository. Do not copy a version table into enduring rules.

When installation is needed, use `pnpm install --frozen-lockfile`; do not reinstall before every check or subtask. Follow [dependency ownership and execution](agent-execution.md#install-and-validate-only-when-needed): a warm download store does not prove an installed tree is valid, and native Windows and Linux installations must remain separate. For an upgrade, explain the need, read official release/advisory notes, assess client/server boundaries and transitive lockfile changes, review any install-script permissions, and run affected checks plus build/database tests when their boundary changes. Do not routinely upgrade everything to latest during unrelated work. SQL migrations, schema catalog and config values each have their own owners; a package bump must not silently change them.

There is no shared runtime-schema package or Zod dependency in this workspace today. If one is adopted, review browser safety and a single contract source in a separate change. The web and API TypeScript settings differ; `strict` exists, while stronger index/optional flags need a scoped audit before claiming enforcement. Security findings belong in tickets/MRs with date and evidence, not as permanent claims about dependency safety.

Use the [official documentation index](official-documentation.md) for framework guidance and version checks.

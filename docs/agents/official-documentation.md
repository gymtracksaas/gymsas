# Official documentation for agents

## Resolve the installed version first

Load root guidance, the relevant app guidance and the task's owning guide first; follow additional links only when that boundary matters. Search large feature plans for the relevant section rather than reading every Markdown file on every task. Dated reports and archive entries are evidence at their recorded revision, not current policy or proof of current code. These references do not authorize subagents; follow the [explicit opt-in rule](agent-execution.md#subagents-are-opt-in).

Read the app manifests and lockfile; use `pnpm --filter web list next react --depth 0` and `pnpm --filter api list @nestjs/core @nestjs/common --depth 0` after installation when needed. Web and API have different TypeScript configurations. Latest online docs can describe APIs newer than the installed packages. Never upgrade a dependency merely to make an example compile.

For Next.js, read only the relevant pages under `apps/web/node_modules/next/dist/docs/` first. Discover filenames with `rg --files apps/web/node_modules/next/dist/docs`; the bundled docs match the installed release. Preserve the framework-managed block in `apps/web/AGENTS.md`. For NestJS, check the official guide against installed package exports/types and existing implementation before introducing an API. The application uses custom validators, jose and Vitest; tutorial examples using different libraries are optional patterns, not installation instructions.

## Next.js: direct official URLs

| Topic | URL |
|---|---|
| App Router | https://nextjs.org/docs/app |
| Agent documentation discovery | https://nextjs.org/docs/app/guides/ai-agents |
| Plain-text index | https://nextjs.org/docs/llms.txt |
| Server/client boundaries | https://nextjs.org/docs/app/getting-started/server-and-client-components |
| Data fetching | https://nextjs.org/docs/app/getting-started/fetching-data |
| Data security | https://nextjs.org/docs/app/guides/data-security |
| Authentication, Proxy and operation checks | https://nextjs.org/docs/app/guides/authentication |
| Error states | https://nextjs.org/docs/app/getting-started/error-handling |

Next.js documents plain Markdown by appending `.md` to documentation URLs, for example https://nextjs.org/docs/app/guides/ai-agents.md. If that representation is unavailable, use bundled docs or the canonical HTML page. Upstream raw source: https://raw.githubusercontent.com/vercel/next.js/canary/docs/01-app/02-guides/ai-agents.mdx. The `canary` source is moving and can describe unreleased behavior; it is not the installed-version contract. Do not load the full documentation corpus for a small task.

## NestJS: direct official URLs

| Topic | URL |
|---|---|
| Documentation home | https://docs.nestjs.com/ |
| Module boundaries | https://docs.nestjs.com/modules |
| Dependency injection/providers | https://docs.nestjs.com/providers |
| Provider lifetimes | https://docs.nestjs.com/fundamentals/injection-scopes |
| Input validation | https://docs.nestjs.com/techniques/validation |
| Authentication concepts | https://docs.nestjs.com/security/authentication |
| Authorization concepts | https://docs.nestjs.com/security/authorization |
| Exception handling | https://docs.nestjs.com/exception-filters |
| Testing and provider overrides | https://docs.nestjs.com/fundamentals/testing |

Use each page's **Copy markdown** or **Edit on GitHub** link for its current source. The validation page currently points to `content/application/validation.md`; raw source: https://raw.githubusercontent.com/nestjs/docs.nestjs.com/master/content/application/validation.md. The source branch moves; follow the page's edit link if paths change. Do not guess a NestJS `llms.txt` endpoint or a source path from the public URL.

## Instructions and delivery

- AGENTS.md format and nested guidance: https://agents.md/
- CircleCI GitLab triggers: https://circleci.com/docs/guides/orchestrate/gitlab-trigger-options/
- CircleCI caches: https://circleci.com/docs/guides/optimize/caching/
- GitLab external status association: https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/
- Repository workflow and merge evidence: [task workflow](task-workflow.md) and [Git/CI shipping](git-ci-shipping.md).
- Shared DEV SQL procedure: [migration runbook](../database-migrations.md).

The framework sources explain supported mechanics; local app guidance owns Gymtrack architecture and security constraints. Summarize the relevant conclusion in a change's evidence when framework behavior affects the implementation. Keep sources linked instead of copying large documentation excerpts into instructions.

For YAGNI/KISS/DRY, architectural patterns, scaling and measurement, use the [design guide and primary references](architecture-and-design.md#primary-references).

## Windows and process handling

Use the [execution guide](agent-execution.md#match-the-os-and-shell) for the repository policy. Check actual shell/version support against these primary references before adapting wrappers:

- Native command exit status, `$LASTEXITCODE`: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_automatic_variables
- PowerShell 7 pipeline chains versus Windows PowerShell 5.1: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_pipeline_chain_operators
- Bounded process waiting (not termination): https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/wait-process
- Windows `timeout` pauses the command processor: https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/timeout
- Bash pipeline status: https://www.gnu.org/software/bash/manual/html_node/Pipelines.html

## Maintaining the agent instructions

Use these sources to review instruction design, not as instructions to change Gymtrack's stack:

- Claude Code guidance on concise instructions, verification and loading: https://code.claude.com/docs/en/best-practices and https://code.claude.com/docs/en/memory. `CLAUDE.md` files here import adjacent `AGENTS.md` files; confirm loading in the actual provider/version. Links are read on demand; imports load their contents and do not reduce context cost.
- T3 Code's actual rules: https://github.com/pingdotgg/t3code/blob/main/AGENTS.md (raw: https://raw.githubusercontent.com/pingdotgg/t3code/main/AGENTS.md). Its concrete operational traps, coverage checks and durable-doc criteria are useful patterns. Its commands, live-state handling and local-test policy belong to T3; keep Gymtrack's stricter shared-DEV and database requirements.
- Comparable Next.js scheduling monorepo: https://github.com/calcom/cal.diy/blob/main/AGENTS.md (the former calcom/cal.com URL currently redirects here). Useful examples: explicit commands, selective response fields and small reviewable changes. Its Prisma/tRPC/Yarn/Biome setup, file-count limits and page-only permission rule are not Gymtrack requirements.
- Comparable NestJS/PostgreSQL monorepo: https://github.com/twentyhq/twenty/blob/main/AGENTS.md. Useful examples: existing helper reuse, actual test-runner distinctions and documented branch-specific pitfalls. Its Nx/Yarn/TypeORM/GraphQL setup and style choices do not apply here.
- Practitioner guidance from GitHub: https://github.blog/ai-and-ml/github-copilot/how-to-write-a-great-agents-md-lessons-from-over-2500-repositories/. Its commands, testing, structure, style, Git workflow and boundary checklist is useful editorial guidance; repository observations are not proof of performance gains, and custom-agent frontmatter is not required for AGENTS.md.
- 2026 evaluation, revised September: https://arxiv.org/abs/2602.11988v3. Context files did not generally improve success in the evaluated tasks and increased average inference cost. This is evidence to keep requirements selective and evaluate outcomes, not proof that Gymtrack's safety rules should be removed.

When a repeated error appears, identify the smallest instruction or executable check that prevents it. Review subsequent comparable tasks for missed acceptance criteria, repeated corrections, unnecessary full-suite runs, cycle time and available token/CI usage. Keep observations in issues/MRs; do not claim a performance improvement from file length alone. Prune obsolete or ineffective rules.

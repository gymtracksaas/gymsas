# GymTrack documentation

Start with [local setup](../README.md#develop-locally) or [contributing](../CONTRIBUTING.md). Agents should read the [repository instructions](../AGENTS.md) before choosing a task.

## Understand the product

| Question | Read |
| --- | --- |
| What can a gym operator do? | [Product](../PRODUCT.md) |
| What do the business terms mean? | [Domain glossary](../CONTEXT.md) |
| How should a screen look and behave? | [Design system](../DESIGN.md) and [interaction patterns](UI-UX.md) |
| Where does logic belong? | [Architecture](agents/architecture.md) and [code standards](../CODE-STANDARDS.md) |

## Make a change

| Task | Start here |
| --- | --- |
| Choose a workflow and identify affected docs | [Workflow](agents/workflow.md) and [task procedure](../.agents/skills/workflow/SKILL.md) |
| Edit application code | [Web instructions](../apps/web/AGENTS.md) or [API instructions](../apps/api/AGENTS.md) |
| Find endpoint behavior and contracts | [API domain index](api-notes.md) |
| Change the database | [Migration procedure](database-migrations.md) |
| Decide which tests to keep | [Regression coverage policy](TESTING.md) |
| Run checks or write a journey | [Local verification limits for agents](../AGENTS.md#local-verification), [verification guide](agents/testing.md) and [browser tests](../tests/e2e/README.md) |
| Review a change | [Review criteria](../REVIEW.md) and [CI gates](ci-cd.md) |

## Operate GymTrack

| Task | Start here |
| --- | --- |
| Investigate runtime behavior | [Monitoring](observability/runtime-monitoring.md), [Grafana](observability/grafana-agent.md), [Sentry](observability/sentry-agent.md) or [Supabase](observability/supabase-agent.md) |
| Operate automatic member archive | [Activation, checks, monitoring, recovery and rollback](production/member-auto-archive.md) |
| Prepare a member import for a gym | [Team procedure](production/prepared-member-imports.md) |
| Coordinate DEV | [Delivery](delivery.md) and [environment registry](environments.json) |
| Assess a production candidate | [Release gate](production/main-release-gate.md) |
| Start or resume an authorized release | [Rollout](production/rollout.md), [database safeguards](production/database-release.md), [Vercel controls](production/vercel-controls.md) and [release record](production/release-record.md) |
| Recover a stopped release | [Resume table](production/rollout.md#resume-an-interrupted-release) and [emergency recovery](production/emergency-recovery.md) |
| Report a vulnerability | [Private reporting](../SECURITY.md) |

## Check documentation changes

Run `pnpm docs:check` from the repository root. To limit findings to a change, use `pnpm docs:check --changed --base <sha>`. Both modes read the full link graph so a renamed heading can surface a broken link in an unchanged file. Check external URLs and command behavior separately.

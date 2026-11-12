# CircleCI collector fixtures (synthetic)

All files in this directory are **synthetic fixtures**. They are not recorded
live CircleCI responses, they carry no real identities, credentials, or private
data, and their provenance must stay labeled synthetic. They exist so
`circleci-collector.test.mjs` can prove the collector maps raw service
responses into the canonical MR03 CI schema end to end, through the real
`validateCiEvidence` validator, without any network access.

## Format

Each fixture is a JSON object:

- `id`: stable fixture identifier.
- `synthetic`: always `true`.
- `description`: what raw responses were authored and which decision is expected.
- `expected`: protected expectations in the exact MR03 `validateCiEvidence`
  shape (`appSha`, `ref`, `pipelineId`, `projectId`, `workflow`,
  `jobSetVersion`, `configDigest`).
- `selection`: trusted routing (`projectSlug`, `workflowInstanceId`).
- `now`: observation clock.
- `api`: map from `GET <path>[?sorted-query]` (the exact request the collector
  issues) to the ordered raw service responses for that request. A response is
  `{ "status", "body" }` or `{ "error": { "status" } }`.
- `decision`: expected `{ "accepted", "code" }`.

## Fixtures

| File | Scenario |
| --- | --- |
| `accepted-pilot.json` | Complete `pilot-validation` execution: eight canonical jobs (including the bounded Member browser job), one execution, no related runs. |
| `accepted-protected-superseded.json` | Complete `protected-branch-validation` execution plus an older failed run (superseded) and an older success run. |
| `deny-wrong-sha.json` | Pipeline ran a different revision than the candidate SHA. |
| `deny-setup-continuation.json` | Pipeline used setup workflows / dynamic continuation; executed-config provenance unsupported. |
| `deny-config-digest-mismatch.json` | Compiled-config digest differs from the approved policy digest. |
| `deny-job-failed.json` | One required job failed. |
| `deny-pagination-cycle.json` | Job pagination repeats a page token; collection denies instead of looping. |
| `deny-newer-failed-run.json` | A newer failed execution for the same candidate cannot be hidden by the older green run. |
| `deny-api-401.json` | Project lookup is unauthorized; the whole decision denies. |

## Endpoint / field provenance (official CircleCI API v2 documentation)

Read 2026-11-09 from the public CircleCI docs (no live calls were made):

- API v2 Reference: https://circleci.com/docs/api/v2/ (llms index at
  https://circleci.com/docs/api/v2/llms.txt, per-operation files under
  https://circleci.com/docs/api/v2/operations/)
- API v2 Developer's Guide (project slug, pagination, rate limits):
  https://circleci.com/docs/guides/toolkit/api-developers-guide/
- Project slug: for GitLab / GitHub App projects the slug is
  `circleci/<org-id>/<project-id>` and must be treated as opaque. The guide
  documents `vcs-slug/org-name/repo-name` for GitHub OAuth / Bitbucket; the
  collector accepts any three-segment opaque slug and URL-encodes each segment.
- Authentication: `Circle-Token` header or Bearer token (personal tokens only
  on API v2). The transport client (split 1) owns the trusted origin and
  credential header; this collector never sees a token.

| Collector step | Endpoint (official docs) | Fields read | Mapped to |
| --- | --- | --- | --- |
| Project identity | `GET /project/{project-slug}` (getProjectBySlug) | `slug`, `id` | Verified slug equals `selection.projectSlug`; when `expected.projectId` is a UUID, verified service `id` equals it, otherwise the expected identity must equal the observed service slug. Arbitrary local aliases are rejected. |
| Selected workflow | `GET /workflow/{id}` (getWorkflowById) | `id`, `name`, `pipeline_id`, `project_slug`, `status`, `created_at`, `tag` | Single execution under collection; `created_at` becomes `startedAtUtc`; `status` must be `success`. |
| Selected pipeline | `GET /pipeline/{pipeline-id}` (getPipelineById) | `id`, `project_slug`, `state`, `errors`, `vcs.branch`, `vcs.revision`, `vcs.tag` | Source SHA / branch identity; `errors`/`errored` deny; tag pipelines deny. |
| Executed config | `GET /pipeline/{pipeline-id}/config` (getPipelineConfigById) | `compiled`, `source`, `setup-config`, `compiled-setup-config` | `compiled` (effective, orb-expanded config) SHA-256 is the executed-config digest. Non-empty `setup-config` / `compiled-setup-config` denies as unsupported. |
| Complete jobs | `GET /workflow/{id}/job` (listWorkflowJobs, paginated `items` / `next_page_token`) | `id`, `name`, `project_slug`, `status`, `type` | Normalized MR03 jobs; only `success` passes; approval-type jobs deny. |
| Related pipelines | `GET /project/{project-slug}/pipeline?branch=` (listPipelinesForProject, paginated) | `id`, `project_slug`, `vcs.branch`, `vcs.revision`, `vcs.tag` | Pipelines for the expected branch whose `vcs.revision` equals the candidate SHA. |
| Related executions | `GET /pipeline/{pipeline-id}/workflow` (listWorkflowsByPipelineId, paginated) | `id`, `name`, `pipeline_id`, `project_slug`, `status`, `created_at` | Workflows with the expected name in candidate pipelines become `supersededRuns` (service `created_at` order). |

Pagination: CircleCI list endpoints return `{ items, next_page_token }`; the
last page carries `null` (or `""` in some examples). The collector follows
tokens, rejects repeated/cyclic tokens, wrong-typed tokens, non-array `items`,
and page counts above `limits.maxPagesPerList`. Rate limits: the guide
documents 429 + `Retry-After`; the collector denies on 429/Retry-After and
never retries inside one call.

### Status mappings

- Workflow `status` (`success`, `failed`, `error`, `failing`, `canceled`,
  `running`, `not_run`, `on_hold`, `unauthorized`): `success` → `success`;
  `failed`/`error`/`failing`/`canceled` → `failed`; `running`/`not_run`/
  `on_hold`/`unauthorized` → `in-flight`. Anything else denies as unknown.
- Job `status` (`success`, `running`, `not_run`, `failed`, `retried`,
  `queued`, `not_running`, `infrastructure_fail`, `timedout`, `on_hold`,
  `terminated-unknown`, `blocked`, `canceled`, `unauthorized`): only
  `success` satisfies the canonical job set; other known values are passed
  through so the MR03 validator denies, and unlisted values deny at the
  collector as unknown.

### Executed-config rule

The executed configuration is the pipeline's `compiled` string (after orb
expansion), hashed as SHA-256 over its UTF-8 bytes. The approved
`expected.configDigest` must be computed with this exact rule. The `source`
config is never accepted as evidence of the executed config. Setup workflows
and dynamic continuation are unsupported: when `setup-config` or
`compiled-setup-config` is non-empty, or the selected workflow carries tag
`setup`, the executed config spans multiple phases and collection denies
(`executed-config-unsupported`). See the module header for the full rule.

## Unsupported capabilities (capability gaps, all fail closed)

- Setup workflows / dynamic continuation executed-config provenance: denied.
- Tag and non-`refs/heads/*` expected refs: denied (`invalid-arguments`).
- Approval-type jobs and tag-pipelines: denied.
- Pipelines beyond `limits.maxRelatedPipelines` / `maxRelatedWorkflows` /
  `maxJobs` / `maxPagesPerList`: denied, never truncated.
- A project whose branch pipeline volume exceeds the limits must be collected
  with explicitly raised limits by the caller; the collector does not silently
  narrow the enumeration.
- Live authenticated rehearsal was not performed (no credentials, no live
  calls); fixture acceptance is not live proof.
- CircleCI API v3 and Insights aggregation endpoints are not used; related-run
  enumeration is via the v2 pipeline/workflow listings above.

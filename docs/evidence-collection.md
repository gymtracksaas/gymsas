# Read-only evidence collection (MR04)

MR04 replaces reliance on candidate-supplied evidence JSON with read-only
collection from CircleCI and GitLab, normalized through the [MR03 evidence
contracts](delivery-contracts.md). This guide covers the HTTP client, service collectors and composition entrypoint.
Each service's fixture README records its API fields and unsupported capabilities.

## What this module does and does not do

`scripts/delivery/evidence-collector.mjs` exports a single read-only
entrypoint, `collectEvidence`. It composes the CircleCI and GitLab collectors
without executing candidate code, constructing HTTP clients, reading
credentials, or performing any network access itself. Importing the module
performs no network operation; sibling collector modules load lazily, only when
the caller did not inject them.

This module does not merge, migrate, deploy, trigger CI, change service
settings, persist state, or grant authority. An accepted composition envelope
is an observation, not permission to act. Operational use remains blocked on
MR05 (isolated trusted execution) and MR06 (atomic durable history), and no
credentialed collector is connected to CI or candidate code in this package.

## Shared interfaces (authoritative MR04 contract)

The three service-facing pieces interact only through these shapes. Decision
envelopes use `{accepted, evidence, reason, provenance}`; the GitLab envelope
adds `observationUpdate`. `evidence` holds validated normalized evidence on
acceptance and is `null` on denial. `reason` is `{code, message}` with a
bounded stable code derived from a small set — raw exceptions and response
bodies are never propagated.

| Piece | File | Export |
| --- | --- | --- |
| HTTP transport | `scripts/delivery/evidence-http.mjs` | `createReadOnlyClient({baseUrl, token, tokenHeader, fetchImpl, timeoutMs, maxResponseBytes})` returns `{get}`; `get(path, query = {})` returns `{body, headers, url}` with lowercase header keys |
| CircleCI collector | `scripts/delivery/circleci-collector.mjs` | `collectCiEvidence({client, expected, selection, now, limits})` |
| GitLab collector | `scripts/delivery/gitlab-collector.mjs` | `collectGitLabEvidence({client, projectId, mrIid, kind, expected, policy, priorObserved, now, limits})` with `kind` = `review` or `release` |
| Composition (this guide) | `scripts/delivery/evidence-collector.mjs` | `collectEvidence({...})` (see below) |

Transport rules (split 1): only relative service paths, bounded GET requests,
no redirects, no credential forwarding to unapproved origins, and sanitized
errors. Tokens never appear in returned provenance.

`selection` (CircleCI) supplies the trusted CircleCI project slug and selected
workflow instance. It selects which execution to read; it never substitutes
for missing API responses. Service facts (SHA, ref, project, workflow, job
identity, executed-config identity) must be backed by observations, not
filled from `expected` to satisfy equality checks.

## `collectEvidence` arguments and return value

```js
collectEvidence({
  ciClient, ciExpected, ciSelection,
  gitlabClient, gitlabProjectId, gitlabMrIid, gitlabKind, // 'review' | 'release'
  gitlabExpected, gitlabPolicy, gitlabPriorObserved,
  now, limits, collectors,
})
```

- **Request detection:** a kind is *requested* when any of its fields is
  supplied (`ciClient`/`ciExpected`/`ciSelection` for CircleCI;
  `gitlabClient`/`gitlabProjectId`/`gitlabMrIid`/`gitlabExpected`/
  `gitlabPolicy` for GitLab). Requesting a kind while omitting a required
  part (notably the client, expected identities, or CircleCI selection)
  denies the whole request with `INVALID_ARGUMENT` before any collector runs.
  A request with no kind denies. A partial request (only one kind) is decided
  on that kind alone, and provenance records which kinds were requested.
- **`now`** is a UTC timestamp string or clock function forwarded to both
  collectors and stamped into provenance as the observation time.
- **`limits`** is `{ci: {...}, gitlab: {...}}`. Each service receives only its
  own limits. Collector READMEs list pagination bounds. HTTP timeout and
  response-size bounds are set when constructing each client.
- **`collectors`** optionally injects `{collectCiEvidence, collectGitLabEvidence}`.
  Tests use this to run orchestration while sibling modules are absent. When
  a collector is not injected it is lazy-loaded from the sibling module; if
  loading fails, the whole request denies with `COLLECTOR_UNAVAILABLE`.
  Injected collectors receive exactly the sibling argument shapes above:
  CI gets `{client, expected, selection, now, limits}`; GitLab gets
  `{client, projectId, mrIid, kind, expected, policy, priorObserved, now, limits}`.

Return value:

| Field | Meaning |
| --- | --- |
| `accepted` | True only when every requested sub-decision accepted and (for GitLab) an `observationUpdate` with `complete: true` is present. Otherwise false; never partial. |
| `evidence` | `{ci, gitlab}` with each side's validated evidence only on overall acceptance; `null` on denial. |
| `reason` | `{code, message}`; `OK` on acceptance, otherwise one of the codes below, with generic sanitized descriptions. Service-specific codes remain available when calling each collector directly. |
| `decisions` | `{ci, gitlab}` holding each producer envelope (sanitized), or `null` for unrequested kinds. Kept separate so per-kind results stay inspectable. |
| `observationUpdate` | The GitLab producer's update, surfaced at the top level on acceptance *and* denial so revoke/edit/delete observations are never discarded by a denial. `null` when GitLab was not requested or the producer returned none. |
| `history` | `{handoffRequired: true, committed: false, observationUpdateAvailable}` — always explicit; see "History handoff". |
| `provenance` | Composition version, requested kinds, supplied observation timestamp (`startedAtUtc` and `observedAtUtc`, not a measured duration), collector source (`injected-or-lazy-sibling-modules`), history note, and `authority: 'none'`. Clients and tokens are never included. |

Reason codes: `OK`, `INVALID_ARGUMENT`, `COLLECTOR_UNAVAILABLE`,
`COLLECTOR_ERROR` (collector threw or returned a malformed envelope; the raw
error is sanitized away), `SUBDECISION_DENIED` (a requested producer denied),
`HISTORY_HANDOFF_REQUIRED` (accepted GitLab evidence with no complete observation
update). Sanitization also enforces the envelope contract: acceptance with
null evidence is quarantined as `COLLECTOR_ERROR`, and denial-carried
evidence is nulled so unverified payloads cannot surface.

## Endpoint and field mapping (delegated)

This layer has no direct endpoints. For reference, the collectors it composes
own the service reads below; field semantics are defined by the sibling
modules and verified against current official CircleCI and GitLab API
documentation plus synthetic raw-response fixtures. These fixtures are not live observations. The composition layer never
maps raw fields itself and must not be extended to do so.

| Direction | Operation (owner) | Trusted inputs | Observed facts | Normalized through |
| --- | --- | --- | --- | --- |
| CI | Fetch pipeline/source/ref/project identity, one selected workflow execution, complete jobs, related executions for the same candidate (split 2) | `expected` identities, `selection` (project slug, selected workflow instance) | Service job IDs, timestamps, source refs, executed-config provenance | `validateCiEvidence` in [evidence-contract.mjs](delivery-contracts.md) with the canonical `requiredJobsForWorkflow` job sets (7 pilot / 6 protected) |
| GitLab | Fetch MR identity/current head/author, active native approvals, full notes and discussions; re-read head after collection (split 3) | `projectId`, `mrIid`, `kind`, `expected`, `policy`, `priorObserved` | Server note IDs, numeric authors, exact bodies, creation/edit data, native approval | `validateReviewEvidence` (`kind: review`) or `validateReleaseAgreements` (`kind: release`), with `evidenceNoteContentHash` history updates |

Native approval and explicit exact-SHA notes are separate requirements;
observing today's MR head is never treated as proof of a historical approval
SHA. The collector requires resets-on-push for native review approvals and rechecks
head after reading native approvals. It cannot prove atomicity or the completion
of an asynchronous approval reset. Head changes during collection are denied by the GitLab collector and
surfaced here as sub-decision denials (see fixtures).

## History handoff (MR06 boundary)

Composition never persists state. Every returned envelope carries
`history: {handoffRequired: true, committed: false}` and duplicates the
requirement in provenance. The caller's contract:

1. Take `observationUpdate` from the envelope — including when the overall
   decision denies — and hand it to the trusted observation store.
2. **Do not act** on an accepted decision until that update is durably
   committed through the MR06 atomic history protocol.
3. Recheck current evidence immediately before any privileged operation; successive
   API reads leave a residual race that this read-only collector
   cannot close, and the collector provides no atomic merge guarantee.

Missing or failed history access denies authority; an unavailable or partial
GitLab fetch never advertises complete history. A missing prior record produces
an incomplete update. Retrying with that update does not make it complete.
Corrupt prior records are quarantined without an update. Only an explicit trusted
first-use record can establish an empty complete history; current API pages
cannot prove that no approval was deleted before collection began.

The MR06 durable store implementing this handoff is
[delivery-state.md](delivery-state.md)
(`scripts/delivery/state-store.mjs`, `applyHistoryUpdate`): it persists the
complete update — on acceptance and denial alike — keyed by
service/project/MR/kind/subject, requires audited first-use initialization,
and confirms the commit by remote read-back before any caller may act on it.

## Credentials and endpoint access before activation

MR04 does not provision or load credentials. MR05 must isolate them from
candidate execution before any authenticated invocation.

- GitLab needs read access to the MR, notes, discussions, native approvals and
  project approval configuration listed above. Start with `read_api` and the
  minimum project role that can read every required endpoint. Verify this on
  the actual GitLab plan before activation; role and endpoint availability
  are not proven by these fixtures. A denied endpoint or unavailable approval
  configuration blocks collection. See [GitLab token scopes](https://docs.gitlab.com/user/profile/personal_access_tokens/).
- CircleCI needs access to pipeline details, executed configuration, project
  pipeline enumeration, workflows and jobs. Its v2 API documents `Circle-Token`
  authentication. Do not assume the token itself is read-only merely because
  this client sends only GET requests. Verify the chosen token's permissions
  and keep any broader rights inside MR05 trusted execution. See the
  [CircleCI v2 API](https://circleci.com/docs/api/v2/).

Use separate service credentials, an approved origin and header for each
client, expiration and rotation owned by the operator. No write permission is
needed by these collectors. Actual token scope, role and endpoint support
remain unverified until an authorized read-only rehearsal.

## Unsupported capabilities and capability gaps

The following are *not* provided here and must not be assumed:

- No direct HTTP: endpoint paths, pagination tokens, header handling, and
  timeouts are owned by split 1; executed-config provenance, run ordering,
  and supersession enumeration by split 2; note/native-approval mapping by
  split 3. If a service cannot supply a required field, the collector denies
  rather than guessing (fail closed) — see the sibling docs for per-service
  limitations (for example, CircleCI executed-config identity under
  setup/continuation processing, and GitLab account/API limits).
- No credentials are read, stored, or forwarded; `baseUrl`, token, and token
  header are supplied by the trusted caller to split 1 only. Where a service
  cannot scope a token narrowly, credentialed invocation stays unavailable
  to candidate-controlled execution pending MR05 isolation.
- No live rehearsal: no authenticated live observations are recorded in this
  package. Fixture success — including the composition fixtures in
  `scripts/delivery/fixtures/evidence-collection/composition/` — is
  synthetic and must never be labeled live proof. A future owner-authorized
  live read-only rehearsal, if access permits, should be recorded separately
  with the same provenance discipline.
- No merge/migration/deployment/CI-trigger authority, no remote state store,
  no operational consumer. MR07 owns merging, MR08 migration/publishing.

## Tests and fixtures

`scripts/delivery/evidence-collector.test.mjs` exercises composition with
injected collectors and synthetic fixtures in
`scripts/delivery/fixtures/evidence-collection/composition/` (labeled
synthetic in each file and its README). Coverage includes overall acceptance,
CI denial / GitLab denial / head-change denial with history survival,
collector-throw sanitization, acceptance-without-history denial,
malformed-envelope quarantine, exact pass-through argument shapes, partial
requests, invalid arguments, lazy-loader failure, no-network verification
(global fetch is never called), provenance/token hygiene, and end-to-end flow
through the real MR03 validators on synthetic normalized payloads.

`scripts/delivery/evidence-collection-integration.test.mjs` feeds synthetic raw
API responses through real HTTP clients, both collectors and composition. It
checks acceptance, wrong project identity, revocation survival during a CI
outage, duplicate JSON rejection, and invalid inputs before requests. HTTP
parsing rejects duplicate keys including escaped equivalents, unsafe integer
literals, invalid UTF-8 and excessive nesting.

Run focused tests first, then the MR03 regressions:

```bash
node --test scripts/delivery/evidence-http.test.mjs scripts/delivery/circleci-collector.test.mjs scripts/delivery/gitlab-collector.test.mjs scripts/delivery/evidence-collector.test.mjs scripts/delivery/evidence-collection-integration.test.mjs
node --test scripts/delivery/evidence-contract.test.mjs scripts/ci/circleci-evidence.test.mjs
```

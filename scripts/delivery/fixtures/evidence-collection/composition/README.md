# Composition fixtures (SYNTHETIC)

All identities, SHAs, digests, user IDs, job IDs, and decisions in this
directory are synthetic test data. They do not represent verified owner
identities, real CircleCI/GitLab observations, verified human accounts, or
live service responses. A passing composition test proves orchestration
consistency only; it does not authenticate any input.

Each fixture describes one `collectEvidence` scenario:

| File | Scenario |
| --- | --- |
| `valid-ci-and-review.json` | Injected CI and GitLab reviewers both accept; overall accepts with an observation update for MR06 handoff. |
| `deny-ci-survives-history.json` | CI denies, GitLab denies but returns an observation update (a revoke observation); the update survives at the top level. |
| `deny-gitlab-head-changed.json` | GitLab denies with a head-identity mismatch; CI acceptance does not mask it. |
| `deny-collector-throws.json` | A collector throws a raw error carrying sensitive-looking text; the envelope sanitizes it and denies. |
| `invalid-arguments.json` | A request missing its trusted client/expected/selection denies before any collector runs. |

Fixture shape: `{ id, kind: "composition", synthetic: true, description,
input: { collectors: { ci, gitlab }, collectEvidence: {...} },
expected: { accepted, reasonCode, observationUpdateAvailable } }`.

`input.collectEvidence.ciClient` / `gitlabClient` are inert sentinels: the
composition layer only checks that a client object exposes `get`. Injected
collector functions ignore them and return the canned envelopes in
`input.collectors`. The GitLab collector envelope always carries
`observationUpdate` (accepted or denied) to model split 3's contract.

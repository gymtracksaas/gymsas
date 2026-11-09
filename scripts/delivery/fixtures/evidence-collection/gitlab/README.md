# GitLab collector fixtures (synthetic)

All files in this directory are **synthetic** test data. They are not
live GitLab observations, do not represent verified owner identities, and
contain no tokens, credentials, or private response data. Raw API
shapes mirror the official GitLab REST API documentation (URLs under
`https://docs.gitlab.com/api/`), trimmed to the fields the collector
reads; extra service fields are ignored by the collector and omitted
here for reviewability.

## Endpoint / field provenance

| Collector fetch | GitLab endpoint (GET) | Fields read | Mapped to |
| --- | --- | --- | --- |
| MR identity (before + recheck) | `projects/:id/merge_requests/:merge_request_iid` | `id`, `iid`, `project_id`, `sha`, `state`, `author.id`, `author.bot` | Trusted identity/head/author comparison; `sha` becomes `observedHeadSha` (review) |
| Project approval config | `projects/:id/approvals` | `reset_approvals_on_push` | Gates native-approval SHA provenance (must be `true`) |
| Native approvals | `projects/:id/merge_requests/:merge_request_iid/approvals` | `approved_by[].user.id`, `approved_by[].approved_at`, `project_id`, `approved` | `nativeApproval.reviewerId` candidates; `active: true` is derived from presence in `approved_by`, not from the edition-dependent `approved` aggregate |
| Notes | `projects/:id/merge_requests/:iid/notes` (+ `activity_filter=all_notes`) | `id`, `body`, `author.id`, `author.bot`, `created_at`, `updated_at`, `system`, `noteable_type`, `noteable_iid`, `project_id` | Normalized note (`edited` := `updated_at ≠ created_at`; `bot` := `system` \|\| policy `botIds` \|\| `author.bot`) |
| Discussions | `projects/:id/merge_requests/:iid/discussions` | `id`, `notes[].type`, `notes[].id/.body/.author/...`, `notes[].resolvable/.resolved` | Resolvable-thread blocking + `DiscussionNote`/`DiffNote` bodies (absent from the Notes API) merged into notes |

Pagination uses `page`/`per_page` query parameters and `x-page` /
`x-next-page` / `x-total-pages` response headers (GitLab offset-based
pagination). A `Link` header `rel="next"` is a fallback for the page
number. Repeated pages and non-advancing next values deny as cycles;
exceeding `limits.maxPages` or running out of pages early denies as
incomplete.

Body normalization note: GitLab normalizes note bodies before saving
(strips `\r`, removes trailing whitespace, runs quick actions). The
collector compares the **returned** body byte-for-byte against
`review-approve <sha>` / `review-revoke <sha>` (or `release-* <digest>`)
without trimming, per the MR03 exact-body contract.

## Capability gaps (fail closed)

- Native approvals have no approved-SHA field; `observedHeadSha` is the
  head observed in this collection. Collection requires
  `reset_approvals_on_push: true`; otherwise it denies. The API does not
  prove atomicity or completion of an asynchronous reset.
- `DiscussionNote`/`DiffNote` thread replies are not returned by the
  Notes API; thread bodies are recovered from Discussions. Draft notes
  (`/draft_notes`) are not collected and never count.
- `author.bot` is only documented from GitLab 19.5; when absent, bot
  detection relies on `system` and owner policy `botIds`.
- No atomic guarantee: MR identity is read before notes, after notes and again
  after native approvals. A push after the final read remains a race
  for the caller. Release evidence also collects discussion replies.

## Scenario files

Each `*.json` scenario carries `inputs` (trusted caller values),
`responses` (raw service payloads plus pagination headers), and
`expect`. Tests rebuild an injected `client.get` from `responses` and
run `collectGitLabEvidence` end to end through the MR03 validators.

History must come from a trusted complete record or explicit trusted first-use
initialization. Missing or incomplete history never becomes complete on retry.
Malformed history is quarantined; no observation update is returned for it.

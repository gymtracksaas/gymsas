# HTTP transport fixtures (synthetic)

All files in this directory are **synthetic fixtures**. They are not recorded
live service responses, they carry no real identities, credentials, or private
data, and their provenance must stay labeled synthetic. They exist so
`evidence-http.test.mjs` can prove the transport against controlled raw
service-response shapes without any network access.

## Format

Each fixture is a JSON object:

- `id`: stable fixture identifier.
- `synthetic`: always `true`.
- `provenance`: origin statement for this fixture (synthetic, hand-authored).
- `request`: the relative service path and query the test passes to `get`.
- `response`: `status`, lowercase `headers`, and raw `body` text exactly as
  the injected `fetchImpl` returns it (the test feeds it through a real
  `Response` object so streaming, header casing, and size-limit behavior
  match the runtime).

## Fixtures

- `valid-gitlab-notes-page.json`: synthetic GitLab-style paginated notes page
  (200, `x-next-page` present) returned as a JSON array body.
- `valid-circleci-jobs-page.json`: synthetic CircleCI-style jobs page (200)
  returned as a JSON object body with a `next_page_token`.
- `deny-redirect.json`: synthetic 302 response with a cross-origin `location`;
  the transport must deny it without following it.
- `deny-unauthorized.json`: synthetic 401 response whose body contains a
  fake token value; the transport must surface only a sanitized error and
  never echo the body or token.
- `deny-not-json.json`: synthetic 200 response with a non-JSON body; the
  transport must fail closed as invalid JSON.

Inline tests cover larger
bodies (size limit is exercised with a small configured cap), and timeouts
during body streaming (exercised with a hanging injected stream).

Raw JSON parsing rejects duplicate decoded keys, unsafe integer literals and
nesting beyond 128 levels. Focused tests include escaped and nested duplicates.

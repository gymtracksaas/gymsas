# Observe DEV acceptance

This extends the existing integration. It does not install another SDK or change database pooling, RLS or authentication. A working connection and a handful of traces do not establish privacy or loss-free delivery. The historical eight member-creation 400s remain unexplained because request bodies were not captured.

## Environment setup

Follow [API setup](../apps/api/README.md#observe-dev-trial). Provision distinct local and hosted DEV Observe applications with separate credentials. Scope the hosted credentials to the develop Preview branch. Routine previews, CI and production must remain uninstrumented. Local E2E runs against disposable infrastructure without Observe credentials and proves application behavior, not hosted telemetry delivery.

## Disposable application proof

Run the existing Owner journey with synthetic contacts. It must reject an invalid phone and an invalid email without inserting a member, retain the draft, focus the safe error summary, accept corrected contacts, and show normalized phone/email after reload. It then creates a membership and verifies its stored member/plan links. Run the existing permission-denial coverage on the same disposable stack. Member contact failures return fixed `INVALID_MEMBER_PHONE` or `INVALID_MEMBER_EMAIL` codes; other validation failures retain the generic fallback. Neither error response nor UI guidance includes the submitted value.

## Hosted trial evidence

Use approved synthetic identities and the owner-authorized hosted trial. Freeze a deployed revision and UTC observation window before comparing data. Do not use shared DEV credentials in the automated disposable journey.

| Evidence | Record |
| --- | --- |
| Target | Observe application, local/hosted origin, API host, deployed SHA, region, UTC start/end |
| Traffic | Route templates, synthetic scenario, request count and status counts from Vercel; allowed, missing-auth 401, denied-role 403, expected 400/404 |
| Trace usefulness | Actual controller/service waterfall and matching release revision; note missing Postgres.js spans without changing the database client |
| Privacy | Inspect exported paths, headers, errors, stack traces and attributes for tokens, emails, phones and identifiers; record findings without copying sensitive values |
| Delivery | Isolated requests, bounded warm batches, idle/resume and post-deployment traffic; compare Vercel evidence with Observe aggregate counts and retained traces separately |
| Latency | Server-side duration versus end-to-end duration, cold/warm distinction, data size, sample count, repeated comparable observations |
| Budget | Measured events before/after and observation period; request count alone does not measure span/event consumption |
| Disablement | Observe off, API behavior and auth unchanged; verify no SDK initialization locally and no further telemetry from the disabled deployment |

Keep the 10% detailed trace sample. Inspect the installed SDK's sampling and flush behavior before choosing a delivery denominator: a retained trace count is not automatically the total request count. Quantify a loss rate only when exporter behavior and the compared population justify it. Record missing evidence explicitly. Five-second batching or shutdown hooks alone do not prove delivery during Vercel suspension. Avoid p95 or regression claims from tiny or mixed-environment samples.

Do not enable extra profiling, outbound tracing, custom identifiers or spans until a demonstrated gap justifies a reviewed change. Keep production blocked. This checklist must be completed with actual hosted evidence before declaring the trial accepted.

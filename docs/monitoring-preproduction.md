# Web monitoring

PostHog measures explicit product interactions; Sentry diagnoses Next.js errors.
NestJS Observe remains the backend diagnostic tool. This change does not enable
PostHog replay, autocapture, feature flags, surveys or errors, or Sentry replay,
tracing, logs or metrics. It does not change Observe or the database client.

## Activation boundary

Both integrations default to disabled. The build allows local development, Vercel
Preview from `develop`, and approved Vercel Production builds with
`GYMTRACK_WEB_TELEMETRY_PRODUCTION=true`. Other preview branches and ordinary CI
cannot enable delivery. Hosted builds require Vercel system environment variables
and a full release SHA.

Set the following on the **web project**, scoped to Preview / `develop` or
Production as appropriate. Use the intended PostHog and Sentry projects for the
target environment. Leave the production switch off until the approved rollout.

| Variable | Source / purpose |
| --- | --- |
| `GYMTRACK_WEB_TELEMETRY_PRODUCTION` | Private build switch set to `true` only in Production |
| `NEXT_PUBLIC_POSTHOG_ENABLED` | Set `true` only after the analytics checks below |
| `NEXT_PUBLIC_POSTHOG_KEY` | PostHog EU project token; public SDK credential |
| `NEXT_PUBLIC_POSTHOG_HOST` | `https://eu.i.posthog.com` |
| `NEXT_PUBLIC_SENTRY_ENABLED` | Set `true` only after the Sentry checks below |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry project client key, EU ingest DSN |
| `SENTRY_AUTH_TOKEN` | Private build credential with source-map upload permissions |
| `SENTRY_ORG`, `SENTRY_PROJECT` | Sentry organization and project slugs |

Do not add a permanent release SHA to Vercel. The build uses
`VERCEL_GIT_COMMIT_SHA` and labels hosted data `preproduction` or `production`.
If the CLI alone cannot supply Vercel's Git metadata, pass
`NEXT_PUBLIC_TELEMETRY_RELEASE` on the individual exact-SHA build.
`NEXT_PUBLIC_TELEMETRY_ALLOWED` is computed by the build, never manually enabled.
Browser variables are embedded at build time; flag changes require a rebuild.
Source-map uploads run only for an allowed Sentry-enabled build with the private
auth token. Source maps are deleted after upload; release creation/finalization
requires both a valid SHA and the upload credential.

Locally, the ignored root `.env.dev` supplies the existing app env symlinks.
Use a current full `git rev-parse HEAD` for `NEXT_PUBLIC_TELEMETRY_RELEASE` when
explicitly testing local telemetry. Keep the enable switches false otherwise.
Do not commit env values or expose `SENTRY_AUTH_TOKEN` through browser variables.
The historical replay enable variable has no effect: replay is hard-disabled.

## Analytics contract

The SDK loads only after opt-in on an approved, successfully loaded screen.
Allow and Disable controls remain available there. Consent is a browser/device
choice; Do Not Track and Global Privacy Control override it. No consent means
no analytics initialization or delivery. Blocked storage or SDK failure cannot
block a business action.

| Event | Approved fields / trigger |
| --- | --- |
| `screen_viewed` | `screen`: dashboard, members_list, memberships_list, plans_list or first_site |
| `first_site_submit_attempted` | First-site form submission |
| `first_site_completion_observed` | Existing action returns completed, including recovered existing setup |
| `first_site_submit_failed` | `reason`: invalid, denied, blocked or uncertain |

Every event is reconstructed with only its approved fields, schema version,
environment, release, public project token, a random in-memory distinct ID,
and flags disabling person profiles and geolocation. No raw URLs, query strings,
referrers, names, email, tenant IDs, member data, payments or form values are sent.
HTTP addresses necessarily reach the provider; geolocation processing is disabled.
A no-referrer policy also protects outgoing monitoring requests.

Consent keys are the only analytics browser storage. IDs reset on verified
workspace/account changes, route/query selection changes, screen unmount, hiding
the page, and withdrawal.
Unrelated storage and SDK consent writes leave the verified scope intact.
Each grant stores a fresh random consent revision. Dispatch checks it directly,
and every queued consent transition invalidates pending outcomes, including a
rapid revoke/regrant whose final permission matches its initial permission.
Cross-tab permission changes start a fresh consent period. Auth removal, account
replacement, storage clearing and Supabase sign-in/sign-out broadcasts invalidate
the scope until a successful screen establishes it again; token-refresh broadcasts
do not. Successful auth callbacks and both logout handlers rotate a shared, browser-readable session
revision cookie. It contains only a random invalidation marker, no account or
session credential, and is never exported. Before every capture/dispatch,
analytics compares it with the verified screen's revision and invalidates stale
scope. Eligible server-rendered screens pass their request's revision explicitly;
cached screens cannot adopt a changed cookie on remount. A new verified screen
must establish scope again. This detects cookie-only logout and callback session
replacement in other tabs without storage events, polling or extra requests.
The auth listener is passive and sends no requests. Hiding a tab resets
transport/identity without recounting its unchanged visit. Pending setup outcomes
are discarded after scope, consent or visibility resets.
Consequently v1 supports aggregate screen usage and within-screen setup outcomes;
it does **not** establish cross-screen funnels, persistent retention or unique
owner counts. There is no identify/group call or person profile.

Batching and beacons are disabled. Each active consent period uses an isolated
SDK instance and abortable transport. Withdrawal aborts transport before SDK
shutdown; failed events from an earlier consent period cannot resume after a new
opt-in. Events interrupted by navigation or hiding can be lost: delivery is best
effort, and business mutations never wait for analytics.

## Error contract

Sentry covers browser handlers, React error boundaries and Next.js request-error
hooks. Default integrations are disabled; only explicit browser error integrations
are installed. Node/edge request failures use Next.js instrumentation, not NestJS.
The browser's final SDK filter drops digest-bearing Next.js server error copies;
the original remains captured by the server hook. Client-originated errors without
a nonempty server digest remain eligible. This filter also covers automatic
browser integrations, not only React boundaries.

The outgoing event is reconstructed from exception type and safe source locations,
release/environment and source-map debug IDs. Exception messages become a generic
placeholder. Requests, users, cookies, headers, breadcrumbs, tags, contexts, extras,
frame variables and function names are excluded. This intentionally sacrifices
message detail for tenant privacy; diagnoses depend on source locations/maps.
Raw frame paths are never exported. Frames with a matching source-map Debug ID
use an `app:///sentry/<debug-id>.js` alias, also applied to the debug image so
Debug-ID lookup can match uploaded artifacts. Frames without a matching Debug ID
keep only numeric positions. Filename-based source-map fallback is unavailable;
validate Debug-ID injection, upload and hosted resolution before activation.
Handled business failures are not automatically exceptions. There is no test-error
route or UI control in the application.

## Owner pre-production acceptance

1. Keep both flags false for the first preview. Confirm navigation and first-site
   setup work without monitoring requests, consent UI or SDK delivery.
2. Enable PostHog on a `develop` preview. With owned synthetic fixtures, inspect
   the network before opt-in, after Allow, after Disable, during account/org
   changes and on direct detail/auth/invitation routes. Exercise keyboard controls
   and narrow/wide layouts. Verify planted private values do not appear in bodies,
   headers, browser storage or the PostHog event inspector. Confirm DNT/GPC blocks
   delivery and SDK blocking does not affect setup. Confirm events in the EU project.
3. Enable Sentry separately. In an isolated preview, trigger controlled browser
   and Next.js server failures with planted private fields. Confirm redaction in
   Sentry and resolve an original source line for the exact deployed SHA. Check
   browser, Node and edge paths actually used by the app. Confirm no traces,
   replays or backend duplicates. Do not ship permanent throw routes.
4. In each vendor console, set available usage alerts/limits before sustained
   traffic. Check actual free allowances, overage behavior and account trial status;
   code does not impose a provider billing cap. Create an aggregate screen-usage
   dashboard and Sentry error alert after delivery is proven. Do not claim an
   onboarding conversion funnel from these anonymous v1 events.
5. Optional agent tools: connect PostHog MCP and Sentry MCP through the coding
   tool's OAuth flow with the narrowest available project/read permissions.
   Review scopes and any AI charges. MCP credentials do not belong in app env.
   These tools are not configured by this application change.

To roll back, set the affected enable switch false and rebuild the deployment. Do not
rotate public SDK credentials as a substitute for disabling the integration.
Hosted delivery, real source-map resolution, account limits and authenticated
browser acceptance remain required before treating the rollout as verified.

## Focused local checks

From the repository root, under the VM heavy-command wrapper when applicable:

```sh
pnpm checks:changed --test apps/web/src/lib/telemetry/policy.test.mjs --test apps/web/src/lib/telemetry/sentry.test.mjs
node --test apps/web/test-support/telemetry-browser.mjs
TEST_TELEMETRY_ENVIRONMENT=production node --test apps/web/test-support/telemetry-browser.mjs
pnpm --filter web typecheck
```

The browser check uses real Chromium and the installed PostHog SDK with intercepted
synthetic requests. It does not contact provider projects or prove hosted delivery.
The browser fixture is separate from the web unit suite and requires Playwright's
Chromium installation. Full required CI and independent revision review remain
merge gates.

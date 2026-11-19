# Team-only production smoke

Run this checklist on the exact protected staged Production pair before either production domain moves. Use the web deployment's intended release routing. Repeat the checklist after both production domains point to the approved deployments. Use the [release record](release-record.md) for both runs. The team performs hosted checks after the [database preflight](database-release.md) passes.

## Confirm the targets and access

1. Record the two Vercel project IDs, deployment IDs, app SHA, config revision, PROD Supabase identity and verified migration state. Confirm the web requests actually reach the intended API deployment. Correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
2. In a fresh browser without a Vercel session, open the candidate web and API URLs directly. Verify the protection boundary denies access. Repeat for both production domains when they serve the candidate. Record the protection result separately from the app's login behavior.
3. As an authorized team operator, check the API's `GET /health` and `GET /health/database`. Then make a read-only request to `GET /v1/me/context` with provider access and without an app bearer. Expect an application `401`. In a provider-authorized browser signed out of Gymtrack, open `/dashboard/members`. Expect a redirect to `/login`. Keep provider credentials and app tokens out of the evidence.

## Complete one synthetic workflow

1. Sign in as the pre-provisioned team Owner of the active test gym. Verify the page shows the expected organization and site. Use a unique synthetic member label per run, with no real personal or financial data.
2. Open Members, create one synthetic member, and confirm the detail page matches the entry. Reload and confirm it still exists. Return to the list and find it again. Use a separate synthetic record when repeating the create on the production address.
3. If the release changes membership or payment recording, exercise the affected path only with owned fixtures and no real settlement or outbound customer communication. Record fixture IDs and results in restricted release evidence.
4. Check web and API errors during the smoke. After promotion, verify both served deployment IDs again and confirm the live browser journey reaches the intended API. Repeat the anonymous protection checks on both real domains.

Stop on an unexpected target, access failure, missing or duplicate write, wrong organization, or unexplained service error. Keep customer access closed. If only one domain moved, follow the [containment procedure](release-record.md#7-containment) before retrying. Use the observed deployment IDs, request references, fixture IDs and pass/fail results as evidence.

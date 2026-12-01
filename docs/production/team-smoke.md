# Production smoke checklist

Run this checklist on the exact protected staged Production pair before either production domain moves, then repeat the live public and authenticated checks on `www.gymtrack.space` and `api.gymtrack.space` after promotion. Record both runs in the GitLab Release description using [release-record.md](release-record.md). Follow [rollout.md](rollout.md) for the full release sequence.

## Confirm targets and access

1. Record the two Vercel project IDs, deployment IDs, app SHA, config revision, PROD Supabase identity, and verified migration state. Confirm the staged web requests actually reach the intended staged API deployment. Correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
2. **Staged candidate URLs (before promotion):** In a fresh browser without a Vercel session, open the staged candidate web and API URLs directly. Verify Vercel protection denies unauthenticated access.
3. **Official production domains (after promotion):** `www.gymtrack.space` and `api.gymtrack.space` are public. Verify:
   - `GET https://www.gymtrack.space/` → `200`
   - `GET https://www.gymtrack.space/dashboard/members` (signed out of Gymtrack) → `307` redirect to `/login`
   - `GET https://api.gymtrack.space/health` → `200`
   - `GET https://api.gymtrack.space/health/database` → `200`
   - `GET https://api.gymtrack.space/v1/me/context` (without an app bearer) → `401`
   Keep provider credentials and app tokens out of the evidence.

## Complete one synthetic authenticated workflow

1. Sign in as the pre-provisioned team Owner of the active test gym. Verify the page shows the expected organization and site. Use a unique synthetic member label per run, with no real personal or financial data.
2. Open Members, create one synthetic member, and confirm the detail page matches the entry. Reload and confirm it still exists. Return to the list and find it again. Use a separate synthetic record when repeating the create on `https://www.gymtrack.space/`.
3. If the release changes membership or payment recording, exercise the affected path only with owned fixtures and no real settlement or outbound customer communication. Record fixture IDs and results in the release evidence.
4. Inspect web and API runtime logs for unexpected errors during both runs. After promotion, verify both served deployment IDs again on `www.gymtrack.space` and `api.gymtrack.space`.

Stop on an unexpected target, access failure, missing or duplicate write, wrong organization, or unexplained service error. If only one domain moved, follow the [containment procedure](release-record.md#7-containment) before retrying. Record observed deployment IDs, fixture IDs, and pass/fail results in the GitLab Release description.

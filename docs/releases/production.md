> Current workflow: [simple delivery](../simple-delivery.md). Earlier setup/status notes below are historical; machine-readable target verification remains authoritative.

# Controlled production release

Merges to application `develop` coordinate DEV delivery; application `main`
is the production release boundary. Production deployment is a separately
started, serialized release for one immutable application SHA, one exact
config-repository SHA, and an explicitly reviewed migration list/range.

## Entry conditions

Do not start a release unless the machine-readable target register marks the Gymtrack PROD Supabase and Vercel targets verified, encrypted PROD config is reviewed, and app `main` cannot publish independently through Vercel Git integration. PROD remains independently gated while target verification is incomplete. DEV delivery or a merge to `develop` does not authorize a production write.

The release manifest records the app SHA, config SHA, exact migration filenames, candidate test evidence, target project refs, Vercel project IDs, recovery notes, and three distinct developers' agreement against those same SHAs. GitLab Free does not technically enforce three-person deployment approval; this is a recorded team agreement plus restricted manual execution. Do not imply a protected manual job proves three approvals.

## Release sequence

1. Freeze DEV deployments for the acceptance window. Recheck app/config SHAs, manifest migrations, test evidence and all target IDs.
2. Start the protected manual release against the exact app commit. Acquire the PROD resource-group lock and verify `CI_COMMIT_SHA == RELEASE_APP_SHA`.
3. Fetch the exact config SHA. Verify the separate PROD project ref, migration history and the pending SQL set against the manifest. Stop on unexpected ahead/missing migrations or target mismatch.
4. Apply candidate migrations only with the separate migration credential. Recheck history.
5. Select only PROD encrypted config at the pinned config SHA; build web/API from the same app SHA with PROD values, then deploy each to the verified Production project. Rebuild after environment changes.
6. Run API health and web smoke checks; record tester/operator, UTC time, both SHAs, environment, migration versions, commands, expected/actual result and linked logs.
7. Keep the DEV latch closed through acceptance and reopen only after evidence is recorded.

If any step fails, stop. The next release remains blocked pending an explicit recovery/forward-fix record. Do not claim database rollback; recovery is normally a forward migration. No real client data or DEV Auth users are copied into PROD.

## Current gate

The machine-readable target register is authoritative for current verification state. Keep PROD blocked while it reports `verified: false`; do not infer readiness from public project identifiers or successful DEV delivery. Before release, verify the target and creator identity with authorized read-only evidence, use distinct PROD SOPS recipients and encrypted values, provision the restricted runtime credential separately, and complete the exact-SHA release agreement and smoke evidence. Historical setup observations are retained in dated evidence documents and are not a substitute for current verification.

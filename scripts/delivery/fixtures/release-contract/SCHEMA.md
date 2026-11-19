# Sealed release payload — schemaVersion 1

Pure contract fixture set for issue #3 / MR03. Synthetic identities carry
no live authority. This documents the exact executable schema enforced by
`scripts/delivery/release-contract.mjs`.

## Exports

- `parseReleasePayload(raw)` — `raw` is a JSON string or UTF-8 bytes
  (`Uint8Array`). Rejects duplicate keys (including escaped equivalent
  keys), malformed JSON, trailing content, floating-point and unsafe-
  integer number tokens before `JSON.parse` runs; then validates. Returns
  the validated plain object.
- `validateReleasePayload(value)` — throws on any mismatch; returns `value`.
- `canonicalReleasePayload(value)` — validates, then returns the canonical
  UTF-8 JSON string: object keys sorted recursively, arrays kept in
  their defined order, no insignificant whitespace, safe integers only.
- `releasePayloadDigest(value)` — validates, canonicalizes, returns the
  SHA-256 hex digest of those bytes.

## Top-level fields (exactly these, no more, no less)

| Field | Type | Notes |
| --- | --- | --- |
| `schemaVersion` | safe integer `1` | anything else rejects |
| `operationKind` | string | `dev-integration`, `config-only`, `prod-release`, `app-only-hotfix`, `dev-reconciliation` |
| `targetIdentity` | object | exactly `environment` (`dev` or `prod`) and `targetId` (non-empty string) |
| `appSha` | string | 40 lowercase hex |
| `configSha` | string | 40 lowercase hex |
| `policySha` | string | 40 lowercase hex |
| `toolDigest` | string | 64 lowercase hex |
| `dependencyDigest` | string | 64 lowercase hex |
| `configurationDigest` | string | 64 lowercase hex |
| `observedSchemaPrefix` | string | non-empty (observed prefix identity) |
| `catalogDigest` | string | 64 lowercase hex (catalog identity) |
| `sqlMigrations` | array | ordered entries, each exactly `checksum` (64 hex) and `filename` (`^\d{14}_[a-z0-9_]+\.sql$`); strictly ascending by `filename`, unique; empty allowed (hotfix range) |
| `preparedArtifactId` | string | non-empty |
| `deploymentId` | string or `null` | nullable; explicit `null` is allowed, omitting the key rejects |
| `targetBuildInputDigest` | string | 64 lowercase hex |
| `targetBuildConfigDigest` | string | 64 lowercase hex |
| `secretVersionRef` | string | non-empty opaque reference (never a secret value) |
| `devAcceptanceRef` | evidence or `null` | nullable |
| `hotfixEvidenceRef` | evidence or `null` | nullable |
| `ciEvidenceRef` | evidence | required |
| `reviewEvidenceRef` | evidence | required |
| `compatibilityEvidenceRef` | evidence | required |
| `recoveryEvidenceRef` | evidence or `null` | nullable |
| `ownerId` | positive safe integer | numeric owner identity |

Evidence object: exactly `digest` (64 lowercase hex) and `serviceId`
(non-empty string). URLs alone, missing digests, identifiers without
digests, and unknown keys all reject.

## Explicitly outside the payload

Release agreements, changing attempt phases, and timestamps of subsequent
checks must not appear here; the validator rejects them as unknown keys.
Changing any sealed field changes the digest and requires fresh
agreements.

## Canonical form

UTF-8 JSON, keys sorted recursively, array order preserved, no
insignificant whitespace, finite safe integers only (no floats,
exponents, `NaN`, `Infinity`, `undefined`, functions, symbols, `BigInt`,
or class instances). Optional/nullable fields are always present with
explicit `null` when absent.

## Golden files

- `release-payload-v1.valid.json` — human-readable valid payload.
- `release-payload-v1.valid.canonical.json` — exact canonical bytes
  (UTF-8, no trailing newline).
- `release-payload-v1.valid.sha256.txt` — expected SHA-256 (hex + newline).

Operation targets must match their DEV/PROD kind. Config-only may target either. SQL migration versions are unique even when filenames differ. App-only hotfix requires empty SQL and non-null hotfix evidence. Operational evidence prerequisites are checked separately by the lifecycle contract.

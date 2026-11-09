import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  canonicalReleasePayload,
  parseReleasePayload,
  releasePayloadDigest,
  validateReleasePayload,
} from './release-contract.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures', 'release-contract');
const validRaw = readFileSync(join(fixtures, 'release-payload-v1.valid.json'), 'utf8');
const goldenCanonical = readFileSync(join(fixtures, 'release-payload-v1.valid.canonical.json'), 'utf8');
const goldenDigest = readFileSync(join(fixtures, 'release-payload-v1.valid.sha256.txt'), 'utf8').trim();

const valid = parseReleasePayload(validRaw);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('bundled golden fixture parses, canonicalizes and digests exactly', () => {
  const parsed = parseReleasePayload(validRaw);
  assert.equal(canonicalReleasePayload(parsed), goldenCanonical);
  assert.equal(releasePayloadDigest(parsed), goldenDigest);
  assert.match(goldenDigest, /^[0-9a-f]{64}$/);
  assert.equal(goldenCanonical.endsWith('\n'), false);
  // Canonical bytes re-parse to the same payload and digest.
  assert.equal(releasePayloadDigest(parseReleasePayload(goldenCanonical)), goldenDigest);
});

test('equivalent key order gives identical canonical bytes and digests', () => {
  const reversed = {};
  for (const key of Object.keys(valid).reverse()) reversed[key] = valid[key];
  assert.equal(canonicalReleasePayload(reversed), goldenCanonical);
  assert.equal(releasePayloadDigest(reversed), goldenDigest);

  const nestedReversed = clone(valid);
  const ref = nestedReversed.ciEvidenceRef;
  nestedReversed.ciEvidenceRef = { serviceId: ref.serviceId, digest: ref.digest };
  const target = nestedReversed.targetIdentity;
  nestedReversed.targetIdentity = { targetId: target.targetId, environment: target.environment };
  const mig = nestedReversed.sqlMigrations.map((m) => ({ filename: m.filename, checksum: m.checksum }));
  nestedReversed.sqlMigrations = mig;
  assert.equal(canonicalReleasePayload(nestedReversed), goldenCanonical);

  // Whitespace and raw key order do not affect the digest either.
  const pretty = JSON.stringify(reversed, null, 2);
  const spaced = parseReleasePayload(pretty);
  assert.equal(canonicalReleasePayload(spaced), goldenCanonical);
  assert.equal(releasePayloadDigest(spaced), goldenDigest);
});

test('each sealed field mutation changes the digest or is rejected', () => {
  const mutations = [
    ['schemaVersion', (v) => { v.schemaVersion = 2; }],
    ['operationKind', (v) => { v.operationKind = 'config-only'; }],
    ['targetIdentity.targetId', (v) => { v.targetIdentity.targetId = 'target-fixture-prod-002'; }],
    ['targetIdentity.environment', (v) => { v.targetIdentity.environment = 'dev'; }],
    ['appSha', (v) => { v.appSha = 'd'.repeat(40); }],
    ['configSha', (v) => { v.configSha = 'd'.repeat(40); }],
    ['policySha', (v) => { v.policySha = 'd'.repeat(40); }],
    ['toolDigest', (v) => { v.toolDigest = '9'.repeat(64); }],
    ['dependencyDigest', (v) => { v.dependencyDigest = '9'.repeat(64); }],
    ['configurationDigest', (v) => { v.configurationDigest = '9'.repeat(64); }],
    ['observedSchemaPrefix', (v) => { v.observedSchemaPrefix = '20261002000000'; }],
    ['catalogDigest', (v) => { v.catalogDigest = '9'.repeat(64); }],
    ['sqlMigrations[0].checksum', (v) => { v.sqlMigrations[0].checksum = '9'.repeat(64); }],
    ['preparedArtifactId', (v) => { v.preparedArtifactId = 'artifact-fixture-002'; }],
    ['deploymentId', (v) => { v.deploymentId = 'deploy-fixture-002'; }],
    ['deploymentId to null', (v) => { v.deploymentId = null; }],
    ['targetBuildInputDigest', (v) => { v.targetBuildInputDigest = '9'.repeat(64); }],
    ['targetBuildConfigDigest', (v) => { v.targetBuildConfigDigest = '9'.repeat(64); }],
    ['secretVersionRef', (v) => { v.secretVersionRef = 'secret-version-fixture-002'; }],
    ['devAcceptanceRef.digest', (v) => { v.devAcceptanceRef.digest = 'a'.repeat(64); }],
    ['ciEvidenceRef.digest', (v) => { v.ciEvidenceRef.digest = 'd'.repeat(64); }],
    ['reviewEvidenceRef.digest', (v) => { v.reviewEvidenceRef.digest = 'd'.repeat(64); }],
    ['compatibilityEvidenceRef.digest', (v) => { v.compatibilityEvidenceRef.digest = 'd'.repeat(64); }],
    ['ownerId', (v) => { v.ownerId = 43; }],
  ];
  for (const [name, mutate] of mutations) {
    const changed = clone(valid);
    mutate(changed);
    let digest;
    try {
      validateReleasePayload(changed);
      digest = releasePayloadDigest(changed);
    } catch {
      continue; // rejection also satisfies "changes or is rejected"
    }
    assert.notEqual(digest, goldenDigest, `${name} must change the digest`);
  }
});

test('array order is meaningful and preserved in canonical output', () => {
  const canonical = canonicalReleasePayload(valid);
  const first = canonical.indexOf('20261001000000_create_fixture.sql');
  const second = canonical.indexOf('20261002000000_add_fixture.sql');
  assert.ok(first !== -1 && second !== -1 && first < second, 'canonical keeps SQL order');
  const reversedPayload = clone(valid);
  reversedPayload.sqlMigrations = [...reversedPayload.sqlMigrations].reverse();
  // Reversed SQL order is either rejected by the ordering guard or digests differently.
  assert.throws(() => validateReleasePayload(reversedPayload), /ascending/);
});

test('unsigned decimal integer fields are rejected, nulls are explicit', () => {
  for (const [bad, pattern] of [
    [NaN, /safe integer/],
    [Infinity, /safe integer/],
    [1.5, /safe integer/],
    [Number.MAX_SAFE_INTEGER + 1, /safe integer/],
    [0, /positive safe integer/],
    [-1, /positive safe integer/],
    ['42', /positive safe integer/],
    [undefined, /positive safe integer/],
    [null, /positive safe integer/],
  ]) {
    const v = clone(valid);
    v.ownerId = bad;
    assert.throws(() => validateReleasePayload(v), pattern, String(bad));
    assert.throws(() => canonicalReleasePayload(v), pattern, String(bad));
  }
  const noVersion = clone(valid);
  noVersion.schemaVersion = 1.0;
  assert.equal(noVersion.schemaVersion, 1); // JS cannot distinguish 1.0 from 1 in-memory
  assert.doesNotThrow(() => validateReleasePayload(noVersion));

  const floatVersion = clone(valid);
  floatVersion.schemaVersion = 1.5;
  assert.throws(() => validateReleasePayload(floatVersion), /safe integer/);

  // Nullable fields: missing key rejects (no implicit defaults), null accepts.
  for (const key of ['deploymentId', 'devAcceptanceRef', 'hotfixEvidenceRef', 'recoveryEvidenceRef']) {
    const missing = clone(valid);
    delete missing[key];
    assert.throws(() => validateReleasePayload(missing), /exactly/, key);
    const explicit = clone(valid);
    explicit[key] = null;
    assert.doesNotThrow(() => validateReleasePayload(explicit), key);
    if (valid[key] === null) {
      assert.equal(canonicalReleasePayload(explicit), goldenCanonical, key);
    } else {
      assert.notEqual(canonicalReleasePayload(explicit), goldenCanonical, key);
    }
  }
  // Required fields cannot be null.
  for (const key of ['appSha', 'ciEvidenceRef', 'reviewEvidenceRef', 'compatibilityEvidenceRef', 'preparedArtifactId']) {
    const nulled = clone(valid);
    nulled[key] = null;
    assert.throws(() => validateReleasePayload(nulled), undefined, key);
  }
});

test('unknown fields and unknown versions are rejected', () => {
  for (const field of ['agreements', 'attemptPhase', 'phase', 'recordedAtUtc', 'url', 'notes', 'undefined']) {
    const v = clone(valid);
    v[field] = 'x';
    assert.throws(() => validateReleasePayload(v), new RegExp(field), field);
  }
  const nested = clone(valid);
  nested.targetIdentity.extra = 'x';
  assert.throws(() => validateReleasePayload(nested), /extra/);
  const migBad = clone(valid);
  migBad.sqlMigrations[0].extra = 'x';
  assert.throws(() => validateReleasePayload(migBad), /extra/);
  const evidenceBad = clone(valid);
  evidenceBad.ciEvidenceRef.url = 'https://example.invalid/evidence';
  assert.throws(() => validateReleasePayload(evidenceBad), /url/);

  for (const version of [0, 2, '1', null, true]) {
    const v = clone(valid);
    v.schemaVersion = version;
    assert.throws(() => validateReleasePayload(v), undefined, String(version));
  }
  for (const kind of ['unknown-kind', 'prod_release', '', null, 1]) {
    const v = clone(valid);
    v.operationKind = kind;
    assert.throws(() => validateReleasePayload(v), undefined, String(kind));
  }
  for (const env of ['staging', 'DEV', '', null]) {
    const v = clone(valid);
    v.targetIdentity.environment = env;
    assert.throws(() => validateReleasePayload(v), undefined, String(env));
  }
});

test('malformed inputs are rejected by the validator', () => {
  for (const bad of [null, undefined, [], 'payload', 1, true, () => {}, new Date()]) {
    assert.throws(() => validateReleasePayload(bad), undefined, String(bad));
  }
  const cases = [
    ['appSha', (v) => { v.appSha = 'A'.repeat(40); }],
    ['appSha short', (v) => { v.appSha = 'a'.repeat(39); }],
    ['catalogDigest', (v) => { v.catalogDigest = 'g'.repeat(64); }],
    ['catalogDigest short', (v) => { v.catalogDigest = '4'.repeat(63); }],
    ['secretVersionRef empty', (v) => { v.secretVersionRef = ''; }],
    ['evidence url-only', (v) => { v.ciEvidenceRef = { url: 'https://example.invalid/x' }; }],
    ['evidence missing digest', (v) => { v.reviewEvidenceRef = { serviceId: 'svc' }; }],
    ['evidence empty serviceId', (v) => { v.compatibilityEvidenceRef.serviceId = ''; }],
    ['sql filename', (v) => { v.sqlMigrations[0].filename = 'create_fixture.sql'; }],
    ['sql filename uppercase', (v) => { v.sqlMigrations[0].filename = '20261001000000_Create.sql'; }],
    ['sql duplicate', (v) => { v.sqlMigrations[1].filename = v.sqlMigrations[0].filename; }],
    ['sql unordered', (v) => { v.sqlMigrations.reverse(); }],
    ['sql not array', (v) => { v.sqlMigrations = '20261001000000_create_fixture.sql'; }],
  ];
  for (const [name, mutate] of cases) {
    const v = clone(valid);
    mutate(v);
    assert.throws(() => validateReleasePayload(v), undefined, name);
  }
  // Empty SQL range is allowed (e.g. app-only hotfix with no migrations).
  const emptySql = clone(valid);
  emptySql.sqlMigrations = [];
  emptySql.operationKind = 'app-only-hotfix';
  emptySql.hotfixEvidenceRef = { digest: 'd'.repeat(64), serviceId: 'service-fixture-005' };
  emptySql.devAcceptanceRef = null;
  assert.doesNotThrow(() => validateReleasePayload(emptySql));
  assert.notEqual(releasePayloadDigest(emptySql), goldenDigest);
});

test('raw parser rejects duplicate keys including escaped equivalents', () => {
  const raw = '{"schemaVersion":1,"schemaVersion":1}';
  assert.throws(() => parseReleasePayload(raw), /duplicate key/);
  assert.throws(
    () => parseReleasePayload('{"schemaVersion":1,"\\u0073chemaVersion":1}'),
    /duplicate key/,
  );
  assert.throws(
    () => parseReleasePayload('{"schemaVersion":1,"schema\\u0056ersion":1}'),
    /duplicate key/,
  );
  const nested = JSON.stringify({ ...valid, targetIdentity: { environment: 'prod', environment: 'prod', targetId: 'x' } });
  // '{"environment":"prod","environment":...}' inside a JSON string body is already valid syntax except duplicates.
  assert.throws(() => parseReleasePayload('{"targetIdentity":{"environment":"prod","environment":"prod","targetId":"x"}}'), /duplicate key/);
  assert.ok(nested.length > 0);
});

test('raw parser rejects malformed JSON, float literals and unsafe integers', () => {
  const malformed = [
    '',
    '   ',
    '{',
    '{"schemaVersion":1,',
    '{"schemaVersion":1} trailing',
    '{"schemaVersion":1}\n{}',
    '[1,2',
    '{"a":01}',
    '{"a":1,}',
    '{"a":}',
    '{"a":tru}',
    '{"a":NaN}',
    '{"a":Infinity}',
    '{"a":"unterminated}',
    '{"a":"bad\\q"}',
    '{"a":"bad\\u00g0"}',
    'tru',
    'null null',
  ];
  for (const raw of malformed) {
    assert.throws(() => parseReleasePayload(raw), /release payload/, JSON.stringify(raw));
  }
  // Float literals must reject even where JSON.parse would round them away.
  assert.throws(() => parseReleasePayload(validRaw.replace('"schemaVersion": 1', '"schemaVersion": 1.0')), /safe integer/);
  assert.throws(() => parseReleasePayload(validRaw.replace('"ownerId": 42', '"ownerId": 4.2e1')), /safe integer/);
  assert.throws(() => parseReleasePayload(validRaw.replace('"ownerId": 42', '"ownerId": 9007199254740993')), /safe integer/);
  assert.throws(() => parseReleasePayload(validRaw.replace('"ownerId": 42', '"ownerId": 42.5')), /safe integer/);
});

test('raw parser enforces the same schema after parsing', () => {
  assert.throws(() => parseReleasePayload('null'), /plain object/);
  assert.throws(() => parseReleasePayload('[1,2,3]'), /plain object/);
  assert.throws(() => parseReleasePayload('{}'), /exactly/);
  assert.throws(() => parseReleasePayload('{"schemaVersion":2} orphan'), /trailing|exactly|plain/);
  assert.throws(() => parseReleasePayload(123), /string or UTF-8/);
  assert.throws(() => parseReleasePayload(null), /string or UTF-8/);
  // UTF-8 bytes round-trip.
  const bytes = new TextEncoder().encode(validRaw);
  assert.deepEqual(parseReleasePayload(bytes), valid);
  const badBytes = new Uint8Array([0xff, 0xfe, 0x7b]);
  assert.throws(() => parseReleasePayload(badBytes), /UTF-8/);
});

test('changed input changes hash; agreements and phases stay outside the payload', () => {
  const before = releasePayloadDigest(valid);
  const changed = clone(valid);
  changed.catalogDigest = '5'.repeat(64);
  assert.notEqual(releasePayloadDigest(changed), before);
  // Recording an agreement or phase would be a different payload shape and rejects.
  const withAgreement = { ...valid, agreements: [] };
  assert.throws(() => validateReleasePayload(withAgreement), /agreements/);
  const withPhase = { ...valid, attemptPhase: 'prepared' };
  assert.throws(() => validateReleasePayload(withPhase), /attemptPhase/);
  const withTimestamp = { ...valid, observedAtUtc: '2026-11-09T00:00:00Z' };
  assert.throws(() => validateReleasePayload(withTimestamp), /observedAtUtc/);
});

 test('operation target and hotfix range cannot contradict sealed intent', () => {
  for (const kind of ['dev-integration', 'dev-reconciliation']) {
    const v = clone(valid); v.operationKind = kind;
    assert.throws(() => validateReleasePayload(v), /DEV target/);
    v.targetIdentity.environment = 'dev'; assert.doesNotThrow(() => validateReleasePayload(v));
  }
  const hotfix = clone(valid); hotfix.operationKind = 'app-only-hotfix';
  assert.throws(() => validateReleasePayload(hotfix), /empty SQL/);
  hotfix.sqlMigrations = []; assert.throws(() => validateReleasePayload(hotfix), /hotfix evidence/);
  hotfix.hotfixEvidenceRef = clone(valid.ciEvidenceRef);
  assert.doesNotThrow(() => validateReleasePayload(hotfix));
  hotfix.targetIdentity.environment = 'dev'; assert.throws(() => validateReleasePayload(hotfix), /PROD target/);
  const duplicate = clone(valid);
  duplicate.sqlMigrations[1].filename = '20261001000000_other.sql';
  assert.throws(() => validateReleasePayload(duplicate), /duplicate migration version/);
});

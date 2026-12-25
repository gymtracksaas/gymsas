// Version 1 sealed release payload contract (issue #3 / MR03).
// Pure contract only: no network, no storage, no lifecycle or authority
// decisions. A later adapter validates supplied data against this schema,
// canonicalizes it, and hashes those bytes. Mutable state such as
// agreements, attempt phases and observation timestamps is outside the
// payload by design and is rejected here if present.
import { createHash } from 'node:crypto';

const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const SQL_NAME_RE = /^\d{14}_[a-z0-9_]+\.sql$/;

const OPERATION_KINDS = new Set([
  'dev-integration',
  'config-only',
  'prod-release',
  'app-only-hotfix',
  'dev-reconciliation',
]);

const TOP_KEYS = [
  'schemaVersion',
  'operationKind',
  'targetIdentity',
  'appSha',
  'configSha',
  'policySha',
  'toolDigest',
  'dependencyDigest',
  'configurationDigest',
  'observedSchemaPrefix',
  'catalogDigest',
  'sqlMigrations',
  'preparedArtifactId',
  'deploymentId',
  'targetBuildInputDigest',
  'targetBuildConfigDigest',
  'secretVersionRef',
  'devAcceptanceRef',
  'hotfixEvidenceRef',
  'ciEvidenceRef',
  'reviewEvidenceRef',
  'compatibilityEvidenceRef',
  'recoveryEvidenceRef',
  'ownerId',
];

function fail(message) {
  throw new Error(`release payload: ${message}`);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.length === 0) fail(`${field} must be a non-empty string`);
}

function requireSha(value, field) {
  if (typeof value !== 'string' || !SHA_RE.test(value)) fail(`${field} must be a 40-hex lowercase SHA`);
}

function requireDigest(value, field) {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) fail(`${field} must be a 64-hex lowercase digest`);
}

function checkExactKeys(value, expected, field) {
  const actual = Object.keys(value);
  const expectedSet = new Set(expected);
  if (actual.length !== expected.length) {
    const missing = expected.filter((k) => !Object.hasOwn(value, k));
    const extra = actual.filter((k) => !expectedSet.has(k));
    fail(`${field} must have exactly these keys: ${expected.join(', ')}${missing.length ? `; missing: ${missing.join(', ')}` : ''}${extra.length ? `; unknown: ${extra.join(', ')}` : ''}`);
  }
  for (const key of actual) {
    if (!expectedSet.has(key)) fail(`${field} has unknown key "${key}"`);
  }
}

function validateEvidenceRef(value, field, nullable) {
  if (value === null) {
    if (nullable) return;
    fail(`${field} must be an evidence object`);
  }
  if (!isPlainObject(value)) fail(`${field} must be an evidence object`);
  checkExactKeys(value, ['digest', 'serviceId'], field);
  requireNonEmptyString(value.serviceId, `${field}.serviceId`);
  requireDigest(value.digest, `${field}.digest`);
}

export function validateReleasePayload(value) {
  if (!isPlainObject(value)) fail('payload must be a plain object');
  checkExactKeys(value, TOP_KEYS, 'payload');

  if (value.schemaVersion !== 1) {
    if (!Number.isSafeInteger(value.schemaVersion)) fail('schemaVersion must be a safe integer');
    fail('schemaVersion must be 1');
  }
  if (!OPERATION_KINDS.has(value.operationKind)) {
    fail(`operationKind must be one of: ${[...OPERATION_KINDS].join(', ')}`);
  }

  if (!isPlainObject(value.targetIdentity)) fail('targetIdentity must be an object');
  checkExactKeys(value.targetIdentity, ['environment', 'targetId'], 'targetIdentity');
  if (value.targetIdentity.environment !== 'dev' && value.targetIdentity.environment !== 'prod') {
    fail('targetIdentity.environment must be "dev" or "prod"');
  }
  requireNonEmptyString(value.targetIdentity.targetId, 'targetIdentity.targetId');
  if (['prod-release', 'app-only-hotfix'].includes(value.operationKind) && value.targetIdentity.environment !== 'prod') fail('PROD operation requires PROD target');
  if (['dev-integration', 'dev-reconciliation'].includes(value.operationKind) && value.targetIdentity.environment !== 'dev') fail('DEV operation requires DEV target');

  requireSha(value.appSha, 'appSha');
  requireSha(value.configSha, 'configSha');
  requireSha(value.policySha, 'policySha');
  requireDigest(value.toolDigest, 'toolDigest');
  requireDigest(value.dependencyDigest, 'dependencyDigest');
  requireDigest(value.configurationDigest, 'configurationDigest');
  requireNonEmptyString(value.observedSchemaPrefix, 'observedSchemaPrefix');
  requireDigest(value.catalogDigest, 'catalogDigest');

  if (!Array.isArray(value.sqlMigrations)) fail('sqlMigrations must be an array');
  let previousFilename = null;
  const seenNames = new Set();
  const seenVersions = new Set();
  for (let i = 0; i < value.sqlMigrations.length; i += 1) {
    const entry = value.sqlMigrations[i];
    const field = `sqlMigrations[${i}]`;
    if (!isPlainObject(entry)) fail(`${field} must be an object`);
    checkExactKeys(entry, ['checksum', 'filename'], field);
    if (typeof entry.filename !== 'string' || !SQL_NAME_RE.test(entry.filename)) {
      fail(`${field}.filename must be a 14-digit prefixed SQL filename`);
    }
    requireDigest(entry.checksum, `${field}.checksum`);
    if (seenNames.has(entry.filename)) fail(`${field}.filename is duplicated`);
    seenNames.add(entry.filename);
    const version = entry.filename.slice(0, 14);
    if (seenVersions.has(version)) fail(`${field}.filename has a duplicate migration version`);
    seenVersions.add(version);
    if (previousFilename !== null && !(previousFilename < entry.filename)) {
      fail('sqlMigrations must be in strictly ascending filename order');
    }
    previousFilename = entry.filename;
  }

  requireNonEmptyString(value.preparedArtifactId, 'preparedArtifactId');
  if (value.deploymentId !== null) requireNonEmptyString(value.deploymentId, 'deploymentId');
  requireDigest(value.targetBuildInputDigest, 'targetBuildInputDigest');
  requireDigest(value.targetBuildConfigDigest, 'targetBuildConfigDigest');
  requireNonEmptyString(value.secretVersionRef, 'secretVersionRef');

  validateEvidenceRef(value.devAcceptanceRef, 'devAcceptanceRef', true);
  validateEvidenceRef(value.hotfixEvidenceRef, 'hotfixEvidenceRef', true);
  validateEvidenceRef(value.ciEvidenceRef, 'ciEvidenceRef', false);
  validateEvidenceRef(value.reviewEvidenceRef, 'reviewEvidenceRef', false);
  validateEvidenceRef(value.compatibilityEvidenceRef, 'compatibilityEvidenceRef', false);
  validateEvidenceRef(value.recoveryEvidenceRef, 'recoveryEvidenceRef', true);

  if (value.operationKind === 'app-only-hotfix' && (value.sqlMigrations.length !== 0 || value.hotfixEvidenceRef === null)) fail('App-only hotfix requires empty SQL and hotfix evidence');

  if (!Number.isSafeInteger(value.ownerId) || value.ownerId <= 0) {
    fail('ownerId must be a positive safe integer');
  }

  return value;
}

function canonical(value) {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) fail('numbers must be finite safe integers');
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${parts.join(',')}}`;
  }
  fail('value is not canonical JSON data');
}

export function canonicalReleasePayload(value) {
  validateReleasePayload(value);
  return canonical(value);
}

export function releasePayloadDigest(value) {
  const bytes = canonicalReleasePayload(value);
  return createHash('sha256').update(bytes, 'utf8').digest('hex');
}

// Raw ingestion must reject duplicate keys before JSON.parse loses them,
// including escaped equivalent keys. This scanner validates JSON grammar,
// decodes object keys to compare them, and records number tokens so float
// and unsafe-integer literals are rejected before JSON.parse rounds them.
function scanJson(text) {
  let i = 0;
  const n = text.length;

  function syntaxError(message) {
    throw new Error(`release payload: malformed JSON at index ${i}: ${message}`);
  }

  function skipWhitespace() {
    while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i += 1;
  }

  function parseString() {
    if (text[i] !== '"') syntaxError('expected a string');
    i += 1;
    let decoded = '';
    while (i < n) {
      const ch = text[i];
      if (ch === '"') {
        i += 1;
        return decoded;
      }
      if (ch === '\\') {
        i += 1;
        if (i >= n) syntaxError('unterminated escape');
        const esc = text[i];
        if (esc === '"') decoded += '"';
        else if (esc === '\\') decoded += '\\';
        else if (esc === '/') decoded += '/';
        else if (esc === 'b') decoded += '\b';
        else if (esc === 'f') decoded += '\f';
        else if (esc === 'n') decoded += '\n';
        else if (esc === 'r') decoded += '\r';
        else if (esc === 't') decoded += '\t';
        else if (esc === 'u') {
          const hex = text.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) syntaxError('invalid unicode escape');
          decoded += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          syntaxError('invalid escape');
        }
        i += 1;
      } else if (ch < ' ') {
        syntaxError('unescaped control character in string');
      } else {
        decoded += ch;
        i += 1;
      }
    }
    syntaxError('unterminated string');
  }

  function parseNumber() {
    const start = i;
    if (text[i] === '-') i += 1;
    if (i >= n) syntaxError('invalid number');
    if (text[i] === '0') {
      i += 1;
    } else if (text[i] >= '1' && text[i] <= '9') {
      while (i < n && text[i] >= '0' && text[i] <= '9') i += 1;
    } else {
      syntaxError('invalid number');
    }
    let isFloat = false;
    if (text[i] === '.') {
      isFloat = true;
      i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) syntaxError('invalid fraction');
      while (i < n && text[i] >= '0' && text[i] <= '9') i += 1;
    }
    if (text[i] === 'e' || text[i] === 'E') {
      isFloat = true;
      i += 1;
      if (text[i] === '+' || text[i] === '-') i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) syntaxError('invalid exponent');
      while (i < n && text[i] >= '0' && text[i] <= '9') i += 1;
    }
    const token = text.slice(start, i);
    if (isFloat) fail('numbers must be finite safe integers (no floating point)');
    let big;
    try {
      big = BigInt(token);
    } catch {
      syntaxError('invalid integer');
    }
    if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) {
      fail('numbers must be finite safe integers');
    }
  }

  function parseLiteral() {
    if (text.startsWith('true', i)) {
      i += 4;
      return;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return;
    }
    if (text.startsWith('null', i)) {
      i += 4;
      return;
    }
    syntaxError('invalid literal');
  }

  function parseValue() {
    skipWhitespace();
    if (i >= n) syntaxError('unexpected end of input');
    const ch = text[i];
    if (ch === '{') parseObject();
    else if (ch === '[') parseArray();
    else if (ch === '"') parseString();
    else if (ch === '-' || (ch >= '0' && ch <= '9')) parseNumber();
    else parseLiteral();
  }

  function parseObject() {
    i += 1;
    const seen = new Set();
    skipWhitespace();
    if (text[i] === '}') {
      i += 1;
      return;
    }
    for (;;) {
      skipWhitespace();
      const key = parseString();
      if (seen.has(key)) fail(`duplicate key "${key}"`);
      seen.add(key);
      skipWhitespace();
      if (text[i] !== ':') syntaxError('expected ":" after object key');
      i += 1;
      parseValue();
      skipWhitespace();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === '}') {
        i += 1;
        return;
      }
      syntaxError('expected "," or "}" in object');
    }
  }

  function parseArray() {
    i += 1;
    skipWhitespace();
    if (text[i] === ']') {
      i += 1;
      return;
    }
    for (;;) {
      parseValue();
      skipWhitespace();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === ']') {
        i += 1;
        return;
      }
      syntaxError('expected "," or "]" in array');
    }
  }

  parseValue();
  skipWhitespace();
  if (i !== n) syntaxError('trailing content after JSON value');
}

export function parseReleasePayload(raw) {
  let text;
  if (typeof raw === 'string') {
    text = raw;
  } else if (raw instanceof Uint8Array) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      fail('raw input must be valid UTF-8');
    }
  } else {
    fail('raw input must be a string or UTF-8 bytes');
  }
  if (text.length === 0) fail('raw input must not be empty');
  scanJson(text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('raw input is not valid JSON');
  }
  validateReleasePayload(parsed);
  return parsed;
}

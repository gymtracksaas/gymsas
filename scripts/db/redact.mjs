import { stripVTControlCharacters } from 'node:util';

const SENSITIVE_ENV_VARS = ['MIGRATION_DATABASE_URL', 'DATABASE_URL'];
const DATABASE_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'<>]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_ASSIGNMENT_PATTERN = /(\b[A-Za-z0-9_-]*(?:secret|token|password|passwd|credential|apikey|api[_-]?key)\s*[:=]\s*)([^\s"',;]+)/gi;
const PG_DIAGNOSTIC_FIELDS = ['constraint', 'table', 'column', 'schema', 'routine'];
const MAX_DIAGNOSTIC_LENGTH = 600;

function decoded(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function encoded(value) {
  try {
    return [
      encodeURIComponent(value),
      encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`),
    ];
  } catch {
    return [];
  }
}

function addSecret(secrets, value) {
  if (typeof value !== 'string' || !value) return;
  secrets.add(value);
  for (const variant of encoded(value)) {
    if (variant !== value) secrets.add(variant);
  }
  const plain = decoded(value);
  if (plain !== value) {
    secrets.add(plain);
    for (const variant of encoded(plain)) {
      if (variant !== plain && variant !== value) secrets.add(variant);
    }
  }
}

function secretValues(env) {
  const secrets = new Set();
  for (const name of SENSITIVE_ENV_VARS) {
    const value = env?.[name];
    if (typeof value !== 'string' || !value) continue;
    addSecret(secrets, value);
    try {
      const url = new URL(value);
      addSecret(secrets, url.username);
      addSecret(secrets, url.password);
      addSecret(secrets, url.href);
    } catch {}
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function redactSecrets(value, env = process.env) {
  let text = stripVTControlCharacters(typeof value === 'string' ? value : String(value ?? ''));
  if (!text) return text;
  text = text.replace(DATABASE_URL_PATTERN, '[REDACTED_DATABASE_URL]');
  text = text.replace(BEARER_PATTERN, 'Bearer [REDACTED_TOKEN]');
  text = text.replace(JWT_PATTERN, '[REDACTED_TOKEN]');
  text = text.replace(SECRET_ASSIGNMENT_PATTERN, '$1[REDACTED]');
  for (const secret of secretValues(env)) {
    if (text.includes(secret)) text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

export function redactOutput(output, databaseUrl, env = process.env) {
  const scope = databaseUrl ? { ...env, MIGRATION_DATABASE_URL: databaseUrl } : env;
  return redactSecrets(output, scope);
}

function describeCause(error, seen) {
  if (error == null || seen.has(error)) return '';
  if (typeof error === 'string') return error;
  seen.add(error);
  const parts = [];
  const message = typeof error.message === 'string' ? error.message.trim() : '';
  const code = typeof error.code === 'string' ? error.code : '';
  const name = typeof error.name === 'string' && error.name && error.name !== 'Error' ? error.name : '';
  if (message) parts.push(message);
  if (name) parts.push(`type=${name}`);
  if (code) parts.push(`code=${code}`);
  for (const field of PG_DIAGNOSTIC_FIELDS) {
    const value = error[field];
    if (typeof value === 'string' && value.trim()) parts.push(`${field}=${value.trim()}`);
  }
  if (error.cause != null) {
    const cause = describeCause(error.cause, seen);
    if (cause) parts.push(`caused by: ${cause}`);
  }
  return parts.join(' | ');
}

const SAFE_IDENTIFIER = /^[A-Za-z0-9_.$]{1,128}$/;
const SAFE_SQLSTATE = /^[0-9A-Z]{5}$/;
const SAFE_PG_FIELDS = ['schema', 'table', 'column', 'constraint', 'routine'];

export function describeSafeMetadata(error, env = process.env) {
  if (!error || typeof error !== 'object') return '';
  const parts = [];
  if (typeof error.code === 'string' && (SAFE_SQLSTATE.test(error.code) || error.code === 'ERR_ASSERTION')) {
    parts.push(`code=${error.code}`);
  }
  if (error.code === 'ERR_ASSERTION' && typeof error.operator === 'string' && SAFE_IDENTIFIER.test(error.operator)) {
    parts.push(`operator=${error.operator}`);
  }
  for (const field of SAFE_PG_FIELDS) {
    const value = error[field];
    if (typeof value === 'string' && SAFE_IDENTIFIER.test(value)) parts.push(`${field}=${value}`);
  }
  if (parts.length === 0 && error.cause && error.cause !== error) return describeSafeMetadata(error.cause, env);
  return redactSecrets(parts.join(', '), env);
}

export function describeError(error, env = process.env) {
  const described = describeCause(error, new Set());
  const redacted = redactSecrets(described || 'unknown error', env).replace(/\s+/g, ' ').trim();
  if (redacted.length <= MAX_DIAGNOSTIC_LENGTH) return redacted;
  return `${redacted.slice(0, MAX_DIAGNOSTIC_LENGTH - 1)}…`;
}

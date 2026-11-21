const SENSITIVE_ENV_VARS = ['MIGRATION_DATABASE_URL', 'DATABASE_URL'];
const DATABASE_URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'<>]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_MARKER_PATTERN = /\b[A-Za-z0-9_-]*(?:secret|token|password|passwd|credential|apikey)[A-Za-z0-9_-]*\b/gi;
const PG_DIAGNOSTIC_FIELDS = ['detail', 'constraint', 'table', 'column', 'schema', 'routine', 'hint'];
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
  let text = typeof value === 'string' ? value : String(value ?? '');
  if (!text) return text;
  text = text.replace(SECRET_MARKER_PATTERN, match => (/[_-]|\d/.test(match) ? '[REDACTED]' : match));
  text = text.replace(DATABASE_URL_PATTERN, '[REDACTED_DATABASE_URL]');
  text = text.replace(BEARER_PATTERN, 'Bearer [REDACTED_TOKEN]');
  text = text.replace(JWT_PATTERN, '[REDACTED_TOKEN]');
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

export function describeError(error, env = process.env) {
  const described = describeCause(error, new Set());
  const redacted = redactSecrets(described || 'unknown error', env).replace(/\s+/g, ' ').trim();
  if (redacted.length <= MAX_DIAGNOSTIC_LENGTH) return redacted;
  return `${redacted.slice(0, MAX_DIAGNOSTIC_LENGTH - 1)}…`;
}

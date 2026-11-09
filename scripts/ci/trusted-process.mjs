import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

const windows = process.platform === 'win32';
const executables = {
  git: windows ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git',
  node: process.execPath,
  sops: '/usr/local/bin/sops',
  bash: windows ? 'C:/Program Files/Git/bin/bash.exe' : '/usr/bin/bash',
};
// Absolute, trusted PATH for privileged children only. Candidate PATH values are
// never consulted; the value is forced even when the caller supplies PATH.
export const trustedPath = windows
  ? 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd;C:\\Program Files\\Git\\mingw64\\bin'
  : '/usr/local/bin:/usr/bin:/bin';

// Narrow per-capability environment allowlists. A privileged child receives
// PATH (forced) plus only the listed keys, taken from the caller's explicit
// `env` value when present and otherwise from the parent environment. Every
// other parent key, including credentials for other capabilities, is dropped.
// There is intentionally no capability that unions these sets.
const baseCapabilities = ['HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR'];
export const capabilityAllowlist = Object.freeze({
  // Ordinary git reads, checks, lookups. No credential keys.
  default: Object.freeze([...baseCapabilities]),
  // Git operations that need a credential via an approved askpass helper.
  // The askpass path itself is caller supplied and must be absolute.
  'git-remote': Object.freeze([
    ...baseCapabilities,
    'GIT_ASKPASS', 'GIT_TERMINAL_PROMPT', 'GITLAB_CONFIG_READ_TOKEN',
  ]),
  // Config decryption only. SOPS key never reaches other capabilities.
  sops: Object.freeze([...baseCapabilities, 'SOPS_AGE_KEY']),
  // Unprivileged CI identity carried to a helper that asserts the checkout.
  // Contains no secret values in this module; callers provide the allowlist.
  'ci-context': Object.freeze([
    ...baseCapabilities,
    'CI', 'CI_COMMIT_BRANCH', 'CI_COMMIT_SHA', 'CI_COMMIT_REF_PROTECTED',
    'CI_PIPELINE_SOURCE', 'CI_PROJECT_ID', 'CI_JOB_ID', 'CI_PIPELINE_ID',
    'CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME',
    'CI_MERGE_REQUEST_SOURCE_PROJECT_ID', 'CI_MERGE_REQUEST_SOURCE_BRANCH_SHA',
  ]),
  // Guarded migration execution. The database URL travels only here.
  sql: Object.freeze([
    ...baseCapabilities,
    'CI', 'CI_COMMIT_BRANCH', 'CI_COMMIT_SHA', 'CI_PROJECT_ID', 'CI_JOB_ID',
    'CI_PIPELINE_ID', 'CI_PIPELINE_SOURCE', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME',
    'MIGRATION_DATABASE_URL', 'DATABASE_URL',
    'GYMTRACK_TARGET_ENV', 'GYMTRACK_RELEASE_AUTHORIZED',
    'GYMTRACK_MANUAL_DEV', 'GYMTRACK_PROD_ENABLED', 'GYMTRACK_DELIVERY_ENABLED',
    'GYMTRACK_CONFIG_SHA', 'GYMTRACK_RECOVERY_JOB_ID',
  ]),
  // Hosting publication only. Token never reaches other capabilities.
  hosting: Object.freeze([...baseCapabilities, 'VERCEL_TOKEN']),
});
export const availableCapabilities = Object.freeze(Object.keys(capabilityAllowlist));

// Environment keys that can redirect code execution, loaders or git behavior.
// Supplying any of them explicitly is denied; they are never inherited.
const deniedPrefixes = ['NODE_', 'NPM_', 'PNPM_', 'COREPACK_', 'LD_', 'DYLD_'];
const deniedKeys = new Set([
  'GIT_CONFIG_COUNT', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_WRAPPER_DIR',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'SSH_ASKPASS', 'ASKPASS', 'SUDO_ASKPASS', 'BROWSER', 'PAGER',
]);
function isDeniedKey(key) {
  return deniedKeys.has(key)
    || key.startsWith('GIT_CONFIG_KEY_') || key.startsWith('GIT_CONFIG_VALUE_')
    || key.startsWith('GIT_CONFIG_PARAMETERS')
    || deniedPrefixes.some(prefix => key.startsWith(prefix));
}

function deny(message) { throw new Error(`TRUSTED_PROCESS_DENIED: ${message}`); }

/**
 * Build the sanitized environment for one privileged child.
 * `providedEnv` is the caller's explicit map (or undefined to use the parent).
 * Non-allowlisted provided keys are ignored unless they can execute code or
 * redirect trusted behavior, in which case the call is denied outright.
 */
export function sanitizeTrustedEnv(capability = 'default', providedEnv = {}, parentEnv = process.env) {
  if (typeof capability !== 'string' || !Object.hasOwn(capabilityAllowlist, capability)) {
    deny(`Unknown capability: ${String(capability)}`);
  }
  if (!providedEnv || typeof providedEnv !== 'object' || Array.isArray(providedEnv)) {
    deny('Explicit env must be a plain map.');
  }
  if (!parentEnv || typeof parentEnv !== 'object') deny('Parent env unavailable.');
  for (const [key, value] of Object.entries(providedEnv)) {
    if (value === undefined) continue;
    if (typeof value !== 'string') deny(`Env value for ${key} must be a string.`);
    if (isDeniedKey(key)) deny(`Execution-affecting env denied: ${key}`);
  }
  const allowed = capabilityAllowlist[capability];
  const env = { PATH: trustedPath };
  for (const key of allowed) {
    const value = providedEnv[key] ?? parentEnv[key];
    if (value !== undefined) env[key] = String(value);
  }
  // Least-privilege defaults for git behavior; never inherit candidate toggles.
  if (capability === 'default' || capability === 'git-remote') {
    env.GIT_TERMINAL_PROMPT = '0';
  }
  if (capability === 'git-remote' && providedEnv.GIT_ASKPASS !== undefined
    && (!isAbsolute(providedEnv.GIT_ASKPASS) || providedEnv.GIT_ASKPASS.includes('\0'))) {
    deny('GIT_ASKPASS must be an absolute path.');
  }
  return Object.freeze(env);
}

export function runTrustedProcess(program, args, options = {}) {
  const executable = executables[program];
  if (!executable || !isAbsolute(executable)) deny('Unapproved executable.');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
    deny('Arguments must be an array of strings.');
  }
  const { capability = 'default', env: providedEnv = {}, ...rest } = options;
  if (rest.shell !== undefined && rest.shell !== false) deny('Shell must be false.');
  const env = sanitizeTrustedEnv(capability, providedEnv, process.env);
  return execFileSync(executable, args, { ...rest, shell: false, env });
}

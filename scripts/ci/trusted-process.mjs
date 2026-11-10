import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

const windows = process.platform === 'win32';
const executables = {
  git: windows ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git',
  // Not an independently approved path: this is the runtime that started the
  // coordinator. Nothing here re-verifies which install produced it or that
  // its bytes match the pinned installer checksum, so a candidate-writable
  // Node on the starting PATH would be trusted for privileged children. The
  // provenance gap is recorded in policy-installation.manifest.json and must
  // be closed (absolute approved path plus digest) before activation.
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
//
// HOME is deliberately absent: in CI it is candidate-writable, and git (or
// grandchildren such as assert-current-head's raw git fetch) would read
// ~/.gitconfig from it, including credential helpers and fsmonitor hooks.
// Git additionally never reads global/system config (see forcedGitEnv) and
// gets -c overrides for local-repo config (see runTrustedProcess), so the
// passwd-entry fallback for a missing HOME cannot be abused either.
const nullDevice = windows ? 'NUL' : '/dev/null';
const baseCapabilities = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR'];
// Forced for every child and inherited by grandchildren. These settings
// suppress global and system config, but not repository-local config.
export const forcedGitEnv = Object.freeze({
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: nullDevice,
  GIT_CONFIG_SYSTEM: nullDevice,
  GIT_TERMINAL_PROMPT: '0',
});
export const capabilityAllowlist = Object.freeze({
  // Ordinary git reads, checks, lookups. No credential keys.
  default: Object.freeze([...baseCapabilities]),
  // Git operations that need a credential via an approved askpass helper.
  // GIT_ASKPASS is never inherited from the parent environment: it is only
  // set when the caller supplies it explicitly (see sanitizeTrustedEnv).
  'git-remote': Object.freeze([
    ...baseCapabilities,
    'GITLAB_CONFIG_READ_TOKEN',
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
  // Includes the CI identity keys that scripts/db/migrate.sh's chain reads
  // (write-context needs CI_JOB_NAME/CI_COMMIT_REF_PROTECTED/CI_COMMIT_TAG;
  // assert-current-head needs the CI_MERGE_REQUEST_SOURCE_* keys) so the
  // legacy coordinator's bash migrate keeps working with the narrow env.
  sql: Object.freeze([
    ...baseCapabilities,
    'CI', 'CI_COMMIT_BRANCH', 'CI_COMMIT_SHA', 'CI_COMMIT_REF_PROTECTED',
    'CI_COMMIT_TAG', 'CI_PROJECT_ID', 'CI_JOB_ID', 'CI_JOB_NAME',
    'CI_PIPELINE_ID', 'CI_PIPELINE_SOURCE', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME',
    'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME', 'CI_MERGE_REQUEST_SOURCE_PROJECT_ID',
    'CI_MERGE_REQUEST_SOURCE_BRANCH_SHA',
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
  'GIT_CONFIG_COUNT', 'GIT_CONFIG', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_WRAPPER_DIR',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_NAMESPACE', 'GIT_INDEX_FILE', 'GIT_PREFIX',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_PAGER', 'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR', 'GIT_EXTERNAL_DIFF', 'GIT_PROXY_COMMAND',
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
  const env = { PATH: trustedPath, ...forcedGitEnv };
  for (const key of allowed) {
    const value = providedEnv[key] ?? parentEnv[key];
    if (value !== undefined) env[key] = String(value);
  }
  // GIT_ASKPASS is explicit-only. An inherited value could name a
  // candidate-planted script and git would execute it with the capability
  // token in its environment; parent-supplied askpass is dropped, never
  // validated-and-kept. The effective value (explicit only) must be absolute.
  if (capability === 'git-remote' && providedEnv.GIT_ASKPASS !== undefined) {
    if (!isAbsolute(providedEnv.GIT_ASKPASS) || providedEnv.GIT_ASKPASS.includes('\0')) {
      deny('GIT_ASKPASS must be an absolute path.');
    }
    env.GIT_ASKPASS = providedEnv.GIT_ASKPASS;
  }
  return Object.freeze(env);
}

// Local-repo config (.git/config, include.path chains) is not neutralized by
// the env above: a candidate that ran earlier in the same checkout can plant
// credential.helper / core.fsmonitor / hooks there, and git would execute
// them while the capability token is in the environment. These prepended -c
// overrides reset those lists after all file configs are read; askpass still
// works (verified), so the git-remote credential flow is preserved.
export const gitConfigOverrides = Object.freeze([
  '-c', 'credential.helper=',
  '-c', 'core.fsmonitor=',
  '-c', `core.hooksPath=${nullDevice}`,
  '-c', 'core.pager=cat',
  '-c', 'protocol.ext.allow=never',
  // Signing is program execution: commit/tag/push signing and signature
  // verification all start gpg.program (or its configured replacement) with
  // the capability environment. Callers cannot set those keys (they are
  // outside the allowlist) and repository-local config cannot turn them back
  // on, because a command-line -c value outranks every file config.
  '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgsign=false',
  '-c', 'tag.forceSignAnnotated=false',
  '-c', 'push.gpgSign=false',
  '-c', 'log.showSignature=false',
  '-c', 'merge.verifySignatures=false',
]);
// Only these keys may be supplied by callers through -c. Git config is an
// execution surface, not just data: credential.helper, core.fsmonitor/
// hooksPath/pager/sshCommand/askPass, filter.*, http.*, protocol.*,
// include/includeIf and url.*.insteadOf can run commands or redirect
// credentials to another host. A denylist cannot enumerate those spellings or
// future vectors (for example `includeIf` does not match `include.`), so
// callers get a small allowlist of identity-only settings. Signing keys
// (`commit.gpgsign`, `tag.gpgsign`, `gpg.program`) are absent: enabling them
// executes gpg, and the boundary already forces signing off.
const callerGitConfigAllowlist = new Set([
  'user.name',
  'user.email',
  'init.defaultbranch',
]);
// Git options that choose or execute another program, independent of config.
const deniedGitOptions = /^(--exec-path|--upload-pack|--receive-pack|--git-dir|--work-tree)(=|$)/;

// Flag meanings are subcommand-specific: `tag -s` signs, but `commit -s`
// (sign-off), `status -s` (short) and `merge -s <strategy>` do not. Find the
// subcommand after global options, skipping the values they consume.
const gitGlobalValueOptions = new Set(['-C', '-c', '--namespace']);
function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (gitGlobalValueOptions.has(arg)) { i++; continue; }
    if (arg === '--') return null;
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return null;
}
// Options whose next argument is a value, so a message/strategy that looks
// like a flag is never mistaken for one. Dangerous flags are checked first.
const gitValueOptions = new Set([
  '-m', '--message', '-F', '--file', '-C', '--reuse-message', '-t', '--template',
  '--author', '--date', '--trailer', '--fixup', '--squash', '--strategy', '-X',
  '--strategy-option', '--onto', '--into-name', '--source', '--start-point',
]);
function hasShortFlag(arg, letters) {
  return arg.length > 1 && arg[0] === '-' && arg[1] !== '-' && [...letters].some(letter => arg.slice(1).includes(letter));
}
// Explicit signing/verification options execute gpg even after the forced
// config is off, so they are denied instead of being silently ignored.
const signingSubcommands = new Set(['commit-tree', 'merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'am']);
const verificationSubcommands = new Set(['verify-commit', 'verify-tag']);
const signatureDisplaySubcommands = new Set(['log', 'show', 'whatchanged']);
function assertGitSigningSafe(subcommand, args) {
  if (!subcommand) return;
  if (verificationSubcommands.has(subcommand)) deny(`git ${subcommand} executes gpg and is denied.`);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (gitValueOptions.has(arg)) { i++; continue; }
    if (subcommand === 'commit') {
      if (hasShortFlag(arg, 'S') || /^--gpg-sign(=|$)/.test(arg)) deny('git commit signing denied.');
    } else if (subcommand === 'tag') {
      if (hasShortFlag(arg, 'suv') || /^--(sign|local-user|verify)(=|$)/.test(arg)) deny('git tag signing or verification denied.');
    } else if (signingSubcommands.has(subcommand)) {
      if (hasShortFlag(arg, 'S') || /^--gpg-sign(=|$)/.test(arg)) deny(`git ${subcommand} signing denied.`);
      if ((subcommand === 'merge' || subcommand === 'pull') && /^--verify-signatures(=|$)/.test(arg)) deny(`git ${subcommand} signature verification denied.`);
    } else if (subcommand === 'push') {
      if (/^--signed(=|$)/.test(arg)) deny('git push signing denied.');
    } else if (signatureDisplaySubcommands.has(subcommand)) {
      if (/^--show-signature(=|$)/.test(arg)) deny('git signature verification denied.');
    }
  }
}
function assertGitArgsSafe(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    // Both spellings: `--config-env <k>=<var>` and `--config-env=<k>=<var>`.
    // The attached form is what git actually accepts, so checking only the
    // bare option leaves the neutralized keys re-enablable.
    if (arg === '--config-env' || arg.startsWith('--config-env=')) deny('git --config-env denied.');
    if (deniedGitOptions.test(arg)) deny(`git execution redirection denied: ${arg.split('=')[0]}`);
    // Git only accepts `-c <k>=<v>`, but reject the attached spelling too so a
    // different git version cannot turn it into an unchecked config source.
    if (/^-c.+/.test(arg)) deny('git attached -c config denied.');
    if (arg === '-c') {
      const assignment = args[i + 1] ?? '';
      const separator = assignment.indexOf('=');
      const key = (separator === -1 ? assignment : assignment.slice(0, separator)).trim().toLowerCase();
      if (!callerGitConfigAllowlist.has(key)) deny(`git config override denied: ${key || '(empty)'}`);
      i++;
    }
  }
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
  if (program === 'git') {
    assertGitArgsSafe(args);
    assertGitSigningSafe(gitSubcommand(args), args);
    return execFileSync(executable, [...gitConfigOverrides, ...args], { ...rest, shell: false, env });
  }
  return execFileSync(executable, args, { ...rest, shell: false, env });
}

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
// The global options are matched exactly because git's global parser does not
// abbreviate them. `--upload-pack` and `--receive-pack` are subcommand options
// parsed by parse-options, which accepts any unambiguous prefix, so they are
// matched fail-closed by prefix (`--upload-p` really does start the program).
// `--` is the option/pathspec separator, not an option (an empty name must not
// prefix-match every denied spelling).
const exactDeniedGitOptions = /^(--exec-path|--git-dir|--work-tree)(=|$)/;
const abbreviatedDeniedGitOptions = ['--upload-pack', '--receive-pack'];
function isDeniedGitOption(arg) {
  if (arg === '--') return false;
  if (exactDeniedGitOptions.test(arg)) return true;
  if (!arg.startsWith('--')) return false;
  const name = arg.slice(2).split('=')[0];
  if (!name) return false;
  return abbreviatedDeniedGitOptions.some(option => option.slice(2).startsWith(name));
}

// Flag meanings are subcommand-specific: `tag -s` signs, but `commit -s`
// (sign-off), `status -s` (short) and `merge -s <strategy>` do not. Find the
// subcommand after global options, skipping the values they consume. Git's
// global parser matches these names exactly; leaving a value unconsumed would
// make it look like the subcommand and skip the subcommand option checks.
const gitGlobalValueOptions = new Set([
  '-C', '-c', '--namespace', '--git-dir', '--work-tree', '--super-prefix', '--attr-source',
]);
function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (gitGlobalValueOptions.has(arg)) {
      if (i + 1 >= args.length) deny('git global option requires a value.');
      i++;
      continue;
    }
    if (arg === '--') return null;
    if (arg.startsWith('-')) {
      // Unknown globals may consume the next argument. Treating their value as
      // the subcommand would bypass all checks on the actual command.
      if (['--version', '--help', '-h'].includes(arg) || isDeniedGitOption(arg) ||
          arg === '--config-env' || arg.startsWith('--config-env=') || /^-c.+/.test(arg)) continue;
      deny(`git global option denied: ${arg.split('=')[0]}`);
    }
    return { name: arg, index: i };
  }
  return null;
}

// Explicit signing/verification/display options execute gpg even after the
// forced config is off, so they are denied instead of being silently ignored.
// Git accepts any unambiguous prefix of a long option: matching only the full
// spelling left `tag --sig`, `tag --loc`, `commit --gpg-s` and abbreviated
// verification/display options able to start gpg.program. A prefix match is
// fail-closed; an ambiguous abbreviation would be rejected by git anyway.
const signingLongOptions = Object.freeze({
  commit: ['gpg-sign'],
  'commit-tree': ['gpg-sign'],
  merge: ['gpg-sign', 'verify-signatures'],
  pull: ['gpg-sign', 'verify-signatures'],
  rebase: ['gpg-sign'],
  'cherry-pick': ['gpg-sign'],
  revert: ['gpg-sign'],
  am: ['gpg-sign'],
  tag: ['sign', 'local-user', 'verify'],
  push: ['signed'],
  log: ['show-signature'],
  show: ['show-signature'],
  whatchanged: ['show-signature'],
});
// Only the letters that mean signing/verification for this subcommand. `-s`
// stays available where it means sign-off or a strategy value.
const signingShortOptions = Object.freeze({
  commit: new Set(['S']),
  'commit-tree': new Set(['S']),
  merge: new Set(['S']),
  pull: new Set(['S']),
  rebase: new Set(['S']),
  'cherry-pick': new Set(['S']),
  revert: new Set(['S']),
  am: new Set(['S']),
  tag: new Set(['s', 'u', 'v']),
});
const verificationSubcommands = new Set(['verify-commit', 'verify-tag']);

// Subcommand options that select a program to run. They are independent of the
// signing flags above: `push --exec` is an alias of `--receive-pack`, clone's
// `-u` is an alias of `--upload-pack`, and `archive`/`rebase --exec` (or
// `rebase -x`) also start a caller-named command. Names are matched by prefix
// like git's parse-options, and short aliases are matched in option clusters.
// `fetch-pack`/`send-pack` expose the same plumbing options directly.
const executionLongOptions = Object.freeze({
  clone: ['upload-pack'],
  fetch: ['upload-pack'],
  'fetch-pack': ['upload-pack'],
  'ls-remote': ['upload-pack'],
  pull: ['upload-pack'],
  push: ['receive-pack', 'exec'],
  'send-pack': ['receive-pack', 'exec'],
  archive: ['exec'],
  rebase: ['exec'],
});
const executionShortOptions = Object.freeze({
  clone: new Set(['u']),
  rebase: new Set(['x']),
});

// Options whose next argument is a value. Consuming it is what keeps
// `commit -m -S` or `commit --message --gpg-sign` a message instead of a
// signing request. These tables are per-subcommand because a spelling changes
// meaning: `--source` is a flag for log but a value option elsewhere, and `-m`
// is a message for commit but a flag for am. Long names resolve exactly or by
// a unique prefix, matching git's abbreviation rule; an unknown or ambiguous
// name consumes nothing, which fails closed.
// `--format` and `--pretty` are deliberately absent: git requires their value
// in the same argument (`--format=%s`), so consuming the next token as a value
// would be wrong. Attached values need no consumption.
const logValueOptions = Object.freeze([
  'date', 'since', 'until', 'after', 'before', 'author', 'committer',
  'grep', 'grep-reflog', 'max-count', 'skip', 'diff-filter', 'find-object', 'encoding',
  'glob', 'exclude', 'max-age', 'min-age',
]);
const gitLongValueOptions = Object.freeze({
  clone: ['branch', 'origin', 'upload-pack', 'jobs', 'config', 'template', 'reference', 'reference-if-able', 'separate-git-dir', 'depth', 'shallow-since', 'shallow-exclude', 'server-option', 'filter'],
  fetch: ['upload-pack', 'jobs', 'depth', 'shallow-since', 'shallow-exclude', 'deepen', 'refmap', 'server-option', 'negotiation-tip', 'filter'],
  'fetch-pack': ['upload-pack', 'depth'],
  'ls-remote': ['upload-pack', 'sort', 'server-option'],
  pull: ['strategy', 'strategy-option', 'upload-pack', 'depth', 'shallow-since', 'shallow-exclude', 'deepen', 'refmap', 'server-option', 'negotiation-tip', 'cleanup'],
  commit: ['message', 'file', 'reuse-message', 'reedit-message', 'template', 'author', 'date', 'trailer', 'fixup', 'squash', 'pathspec-from-file'],
  tag: ['message', 'file', 'local-user', 'format', 'sort', 'points-at', 'trailer'],
  'commit-tree': ['parent', 'message', 'file'],
  merge: ['message', 'file', 'strategy', 'strategy-option', 'into-name'],
  rebase: ['strategy', 'strategy-option', 'onto', 'exec', 'whitespace', 'empty'],
  'cherry-pick': ['mainline', 'strategy', 'strategy-option'],
  revert: ['mainline', 'strategy', 'strategy-option'],
  am: ['patch-format', 'quoted-cr', 'whitespace', 'directory', 'exclude', 'include'],
  push: ['push-option', 'repo', 'receive-pack', 'exec'],
  'send-pack': ['receive-pack', 'exec', 'remote', 'push-option'],
  archive: ['format', 'prefix', 'add-file', 'output', 'remote', 'exec'],
  log: logValueOptions,
  show: logValueOptions,
  whatchanged: logValueOptions,
});
// Short options that take a value, either attached (`-mS`) or as the next
// argument (`-m S`). A cluster stops at the first such letter; the remainder
// is its value, so `-mS` and `-m-s` are messages, not signing flags.
const gitShortValueOptions = Object.freeze({
  clone: new Set(['b', 'o', 'j', 'c', 'u']),
  fetch: new Set(['j', 'o']),
  'ls-remote': new Set(['o']),
  pull: new Set(['s', 'X', 'j', 'o']),
  commit: new Set(['C', 'c', 'F', 'm', 't']),
  tag: new Set(['m', 'F']),
  'commit-tree': new Set(['p', 'm', 'F']),
  merge: new Set(['m', 'F', 's', 'X']),
  rebase: new Set(['s', 'X']),
  'cherry-pick': new Set(['m', 'X']),
  revert: new Set(['m', 'X']),
  am: new Set(['p']),
  push: new Set(['o']),
  archive: new Set(['o']),
  log: new Set(['n', 'S', 'G', 'L']),
  show: new Set(['n', 'S', 'G', 'L']),
  whatchanged: new Set(['n', 'S', 'G', 'L']),
});
function resolvesToLongValue(values, name) {
  if (values.includes(name)) return true;
  return values.filter(option => option.startsWith(name)).length === 1;
}
function assertGitSubcommandOptionsSafe(subcommand, args) {
  if (!subcommand) return;
  if (verificationSubcommands.has(subcommand)) deny(`git ${subcommand} executes gpg and is denied.`);
  const dangerousLong = signingLongOptions[subcommand] ?? [];
  const dangerousShort = signingShortOptions[subcommand];
  const executionLong = executionLongOptions[subcommand] ?? [];
  const executionShort = executionShortOptions[subcommand];
  const valueLong = gitLongValueOptions[subcommand] ?? [];
  const valueShort = gitShortValueOptions[subcommand];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const separator = body.indexOf('=');
      const name = separator === -1 ? body : body.slice(0, separator);
      if (dangerousLong.some(option => option.startsWith(name))) {
        deny(`git ${subcommand} signing or verification denied.`);
      }
      if (executionLong.some(option => option.startsWith(name))) {
        deny(`git ${subcommand} execution redirection denied: --${name || '(empty)'}`);
      }
      // A separate value is consumed only when there is no `=value`; an
      // ambiguous prefix is left unconsumed so the next token is still checked.
      if (separator === -1 && resolvesToLongValue(valueLong, name)) i++;
      continue;
    }
    if (arg.length > 1 && arg[0] === '-' && arg[1] !== '-') {
      for (let position = 1; position < arg.length; position++) {
        const letter = arg[position];
        if (dangerousShort?.has(letter)) deny(`git ${subcommand} signing or verification denied.`);
        if (executionShort?.has(letter)) {
          deny(`git ${subcommand} execution redirection denied: -${letter}`);
        }
        if (valueShort?.has(letter)) {
          if (position === arg.length - 1) i++;
          break;
        }
      }
    }
  }
}
function assertGitArgsSafe(args, subcommandIndex) {
  // Only the global option prefix is inspected here. Everything from the
  // subcommand onwards is parsed by assertGitSubcommandOptionsSafe, which
  // consumes option values; a value that happens to spell a denied option is
  // data, not a second option.
  const globalEnd = subcommandIndex === -1 ? args.length : subcommandIndex;
  for (let i = 0; i < globalEnd; i++) {
    const arg = args[i];
    // Everything after `--` is a path, not an option. In particular this keeps
    // `git status -- <path>` and `git log -- <path>` usable.
    if (arg === '--') break;
    // Both spellings: `--config-env <k>=<var>` and `--config-env=<k>=<var>`.
    // The attached form is what git actually accepts, so checking only the
    // bare option leaves the neutralized keys re-enablable.
    if (arg === '--config-env' || arg.startsWith('--config-env=')) deny('git --config-env denied.');
    if (isDeniedGitOption(arg)) deny(`git execution redirection denied: ${arg.split('=')[0]}`);
    // Git only accepts `-c <k>=<v>`, but reject the attached spelling too so a
    // different git version cannot turn it into an unchecked config source.
    if (/^-c.+/.test(arg)) deny('git attached -c config denied.');
    if (arg === '-c') {
      const assignment = args[i + 1] ?? '';
      const separator = assignment.indexOf('=');
      const key = (separator === -1 ? assignment : assignment.slice(0, separator)).trim().toLowerCase();
      if (!callerGitConfigAllowlist.has(key)) deny(`git config override denied: ${key || '(empty)'}`);
      i++;
      continue;
    }
    // `-C <path>` and the other global value options consume their argument;
    // that value cannot be a global option even when it looks like one.
    if (gitGlobalValueOptions.has(arg)) i++;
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
    const subcommand = gitSubcommand(args);
    assertGitArgsSafe(args, subcommand?.index ?? -1);
    if (subcommand) assertGitSubcommandOptionsSafe(subcommand.name, args.slice(subcommand.index + 1));
    return execFileSync(executable, [...gitConfigOverrides, ...args], { ...rest, shell: false, env });
  }
  return execFileSync(executable, args, { ...rest, shell: false, env });
}

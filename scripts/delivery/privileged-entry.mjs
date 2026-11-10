// Fresh privileged execution entry (MR05). Offline and disabled from live use:
// this module performs no network, database, merge or publishing action.
// It composes the MR03 helper-input snapshot check with the sanitized
// trusted-process boundary, and is the only intended entry for MR06/MR08
// privileged execution. Importing it performs no I/O.
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { verifyHelperSnapshot } from './helper-input-contract.mjs';
import { runTrustedProcess, capabilityAllowlist, availableCapabilities, trustedPath, forcedGitEnv, gitConfigOverrides } from '../ci/trusted-process.mjs';

// Execution identities the entry may start: only script files from the
// approved executable/tool roots, and only when the validated inventory lists
// that exact root-relative path. Candidate data roots and private output are
// never execution targets.
export const approvedExecutionRoots = Object.freeze(['approvedExecutableRoot', 'approvedToolDependencyRoot']);

// Entry configuration identity: canonical bytes of this entry's configuration
// only (enabled capabilities, capability allowlists, trusted PATH, forced git
// env, git -c overrides and approved execution roots). It does not cover the
// executable absolute paths, module bytes, Node/pnpm/tool closure, policy
// roots/SHAs or account restrictions; those travel as the separately recorded
// policy SHA, lockfile digest and installation manifest. The entry value is
// derived from code, so changing these constants changes the digest.
export const ENTRY_CONFIG = Object.freeze({
  entryVersion: 4,
  enabledCapabilities: Object.freeze(['default', 'ci-context']),
  capabilities: capabilityAllowlist,
  trustedPath,
  forcedGitEnv,
  gitConfigOverrides,
  approvedExecutionRoots,
});
export const entryConfigDigest = (() => {
  const canonical = value => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  };
  return createHash('sha256').update(canonical(ENTRY_CONFIG), 'utf8').digest('hex');
})();

// The helper-input contract requires `noRuntimeRewiring: true`, so privileged
// helpers cannot install loaders. The entry refuses any env that would do so
// before the snapshot check, with a bounded message that never echoes values.
const deny = message => { throw new Error(`PRIVILEGED_ENTRY_DENIED: ${message}`); };
const loaderPrefixes = ['NODE_', 'LD_', 'DYLD_'];
function rejectLoaderEnv(env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) deny('Explicit env map required.');
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && loaderPrefixes.some(prefix => key.startsWith(prefix))) deny(`Loader env denied: ${key}`);
  }
}

export { availableCapabilities };

function isInside(root, target) {
  const base = resolve(root);
  return resolve(target).startsWith(`${base}${sep}`);
}

// A script path is an execution identity only when it resolves below an
// approved executable/tool root and the validated inventory names that exact
// root-relative file. Path containment alone would let a caller execute any
// approved-root file, including one the reviewed inventory never listed.
function assertApprovedScript(snapshot, target, cwd) {
  if (typeof target !== 'string' || target === '-' || target.includes('\0')) deny('Approved script path required.');
  const absolute = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
  for (const root of approvedExecutionRoots) {
    if (!isInside(snapshot.roots[root], absolute)) continue;
    const relativePath = absolute.slice(resolve(snapshot.roots[root]).length + 1);
    for (const kind of ['privilegedImports', 'subprocesses']) {
      if (snapshot.privilegedInventory[kind].some(entry => entry.root === root && entry.path === relativePath)) return;
    }
  }
  deny('Execution target is not an approved executable identity.');
}

// Node options that load modules, policies or environment from a path. The
// entry permits inline -e/-p code from its trusted caller but never an
// unlisted file, so these loaders are denied rather than path-validated.
const deniedNodeOptions = /^(--require|--import|--loader|--experimental-loader|--experimental-policy|--experimental-sea-config|--snapshot-blob|--run|--env-file|--env-file-if-exists)(=|$)|^-r/;
function assertNodeExecution(args, snapshot, cwd) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (deniedNodeOptions.test(arg)) deny(`node module-loading option denied: ${arg.split('=')[0]}`);
    // Inline code is not a file identity; the trusted caller supplies it.
    if (['-e', '--eval', '-p', '--print'].includes(arg)) return;
    if (arg === '--') {
      if (i + 1 < args.length) assertApprovedScript(snapshot, args[i + 1], cwd);
      return;
    }
    if (arg.startsWith('-')) continue;
    assertApprovedScript(snapshot, arg, cwd);
    return;
  }
}

const deniedBashOptions = /^(--rcfile|--init-file)(=|$)/;
function assertBashExecution(args, snapshot, cwd) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (deniedBashOptions.test(arg)) deny(`bash startup option denied: ${arg.split('=')[0]}`);
    if (arg === '--') {
      if (i + 1 >= args.length) deny('bash script required.');
      assertApprovedScript(snapshot, args[i + 1], cwd);
      return;
    }
    if (arg === '-s' || arg === '--stdin') deny('bash stdin execution denied.');
    // -c and combined short-option spellings such as -lc run a command string.
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) deny('bash command string denied.');
    if (arg.startsWith('-')) continue;
    assertApprovedScript(snapshot, arg, cwd);
    return;
  }
  deny('bash script required.');
}

/**
 * The required cwd must stay inside the private output root (the only root
 * the privileged child may write). Any other root — notably the candidate data
 * root, where a relative script argument would resolve — is denied, as are
 * symlinked cwd components that escape the root. The entry never derives a
 * working directory from candidate data. Omitting cwd is rejected.
 */
function assertPrivateCwd(cwd, privateOutputRoot) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) deny('cwd must be an absolute path.');
  const root = resolve(privateOutputRoot);
  const resolved = resolve(cwd);
  if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) {
    deny('cwd must be inside the private output root.');
  }
  let current = root;
  for (const component of resolved.slice(root.length).split(sep).filter(Boolean)) {
    current = `${current}${sep}${component}`;
    if (lstatSync(current).isSymbolicLink()) deny('cwd contains a symlink.');
  }
}

/**
 * Run one approved subprocess after verifying the complete root snapshot.
 * Every call re-verifies; there is no cached "verified" path that execution
 * can race ahead of. `input`/`files` are the MR03 contract shapes
 * (see helper-input-contract.mjs).
 */
export function runPrivileged({ input, files, program, args, capability = 'default', env = {}, cwd, ...options }) {
  if (typeof program !== 'string' || !program) deny('Program required.');
  if (!Array.isArray(args)) deny('Arguments must be an array.');
  rejectLoaderEnv(env);
  if (!ENTRY_CONFIG.enabledCapabilities.includes(capability)) deny('Capability disabled pending isolation proof.');
  // Snapshot first: identity, roots, inventory and actual bytes must pass
  // before any subprocess is created (and before cwd is trusted).
  const snapshot = verifyHelperSnapshot(input, files);
  if (!snapshot.verifiedSnapshot) deny('Snapshot verification failed.');
  assertPrivateCwd(cwd, snapshot.roots.privateOutputRoot);
  // Candidate files are data only: a node/bash script argument must be an
  // inventory-approved identity below an approved root. This check runs after
  // the snapshot so an unlisted or candidate path cannot be executed even
  // when the caller derived it from candidate data.
  if (program === 'node') assertNodeExecution(args, snapshot, cwd);
  else if (program === 'bash') assertBashExecution(args, snapshot, cwd);
  return runTrustedProcess(program, args, { capability, env, cwd, ...options });
}

// Test helper: render the allowlist for one capability without leaking values.
export function capabilityKeys(capability) {
  if (!Object.hasOwn(capabilityAllowlist, capability)) deny('Unknown capability.');
  return [...capabilityAllowlist[capability]];
}

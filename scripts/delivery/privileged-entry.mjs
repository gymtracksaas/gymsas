// Fresh privileged execution entry (MR05). Offline and disabled from live use:
// this module performs no network, database, merge or publishing action.
// It composes the MR03 helper-input snapshot check with the sanitized
// trusted-process boundary, and is the only intended entry for MR06/MR08
// privileged execution. Importing it performs no I/O.
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { verifyHelperSnapshot } from './helper-input-contract.mjs';
import { runTrustedProcess, capabilityAllowlist, availableCapabilities, trustedPath, forcedGitEnv, gitConfigOverrides } from '../ci/trusted-process.mjs';

// Entry configuration identity: canonical bytes of the execution boundary
// (executables live in trusted-process; identity here binds capabilities,
// PATH, the forced git env and the git -c overrides, so a change to any part
// of the boundary changes the digest). Callers and rehearsal evidence record
// this digest so policy SHA, lockfile digest and entry identity travel
// together; the manifest carries the recorded value.
export const ENTRY_CONFIG = Object.freeze({
  entryVersion: 3,
  enabledCapabilities: Object.freeze(['default', 'ci-context']),
  capabilities: capabilityAllowlist,
  trustedPath,
  forcedGitEnv,
  gitConfigOverrides,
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

/**
 * The required cwd must stay inside the private output root (the only
 * root the privileged child may write). Any other root — notably the
 * candidate data root, where relative node/bash script resolution would
 * pick up candidate files — is denied, as are symlinked cwd components that
 * escape the root. The entry never derives a working directory from
 * candidate data. Omitting cwd is rejected.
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
  assertPrivateCwd(cwd, input.roots.privateOutputRoot);
  return runTrustedProcess(program, args, { capability, env, cwd, ...options });
}

// Test helper: render the allowlist for one capability without leaking values.
export function capabilityKeys(capability) {
  if (!Object.hasOwn(capabilityAllowlist, capability)) deny('Unknown capability.');
  return [...capabilityAllowlist[capability]];
}

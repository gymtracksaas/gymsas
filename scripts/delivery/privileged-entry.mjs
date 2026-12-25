// Fresh privileged execution entry (MR05). Offline and disabled from live use:
// this module performs no network, database, merge or publishing action.
// It composes the MR03 helper-input snapshot check with the sanitized
// trusted-process boundary, and is the only intended entry for MR06/MR08
// privileged execution. Importing it performs no I/O.
import { createHash } from 'node:crypto';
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
  entryVersion: 5,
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
      return `{${Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  };
  return createHash('sha256').update(canonical(ENTRY_CONFIG), 'utf8').digest('hex');
})();

// The helper-input contract requires `noRuntimeRewiring: true`, so privileged
// helpers cannot install loaders. The entry refuses any env that would do so
// before the snapshot check, with a bounded message that never echoes values.
// (Node's own executable is not independently pinned; the provenance gap is
// recorded in policy-installation.manifest.json.)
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

// Node options that load modules, policies, environment or test discovery from
// a path, plus process supervision that outlives the call. Scan every argument
// (not just the first): `node -e 0 --import ./x.mjs` executes the import before
// the eval code, so an early return at `-e` would leave the loader unchecked.
const deniedNodeOptions = /^(--require|--import|--loader|--experimental-loader|--experimental-policy|--experimental-sea-config|--snapshot-blob|--run|--env-file|--env-file-if-exists|--test|--watch|--watch-path)(=|$)|^-r/;
// Node inline code is a trusted-caller identity, not a file identity, but a
// print option without an expression is a stdin program selector: node 24.18
// executes a readable stdin for `node -p`, `node --print`, `node --print=`
// (and `node --print=<text>`, which ignores the attached text and takes the
// same path), while `node -e`/`--eval` only error when the value is missing.
// An empty separate value (`node -p ''`) also reads stdin. `-pe` is node's only
// accepted cluster of these letters and needs the expression too. So eval and
// print spellings require a non-empty separate expression, attached `--print=`
// is never accepted, and the attached `--eval=<code>` spelling is honoured.
// Scanning continues after a consumed expression so a later loader option is
// still denied (`node -p 0 --import <file>`).
const evalNodeOptions = new Set(['-e', '--eval']);
const printNodeOptions = new Set(['-p', '--print', '-pe']);
function assertNodeExecution(args, snapshot, cwd) {
  let mode = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (deniedNodeOptions.test(arg)) deny(`node module-loading option denied: ${arg.split('=')[0]}`);
    // `node` with no script and `node -` read the program from stdin; a
    // privileged child must never execute bytes it did not identify first.
    if (arg === '-') deny('node stdin execution denied.');
    // The attached print spelling never evaluates its text; node falls back to
    // stdin. Deny it before any value parsing.
    if (/^--print=/.test(arg)) deny('node --print=<value> is not inline code; stdin execution denied.');
    if (evalNodeOptions.has(arg) || printNodeOptions.has(arg)) {
      const value = args[i + 1];
      // Node does not consume an option-looking value here either, which is
      // another way the program becomes stdin. Fail closed on all of them.
      if (value === undefined || value === '' || value.startsWith('-')) {
        deny(`node ${arg} requires an inline expression; stdin execution denied.`);
      }
      i++; // the expression is data, not a script argument
      mode ??= 'eval';
      continue;
    }
    if (/^--eval=/.test(arg)) {
      if (arg === '--eval=') deny('node --eval= requires an inline expression; stdin execution denied.');
      mode ??= 'eval';
      continue;
    }
    if (arg === '--') {
      if (i + 1 >= args.length) deny('node script required after --; stdin execution denied.');
      if (!mode) { assertApprovedScript(snapshot, args[i + 1], cwd); mode = 'script'; }
      continue;
    }
    if (arg.startsWith('-')) continue;
    // The first positional argument is the script; later ones are script
    // arguments. Both are still scanned above for denied options (fail closed).
    if (!mode) { assertApprovedScript(snapshot, arg, cwd); mode = 'script'; }
  }
  if (!mode) deny('node requires inline code or an approved script; stdin execution denied.');
}

// Bash parses short options as clusters (`-es` means `-e -s`) and also accepts
// GNU long options. `-s` selects stdin and `-c` selects a command string; in
// either mode the program does not come from the script argument. Rejecting
// only a lone `-s` left `-es` and `-is` able to pass an approved script as a
// positional parameter while bash executed caller-supplied stdin. Parse the
// real option grammar instead: known safe flags pass, stdin/command modes and
// unknown spellings fail closed, and `-o`/`-O` consume their separate value so
// a value that happens to look like a script is not treated as one. A bare `-`
// is bash's stdin marker too.
const bashStartupOptions = new Set(['--rcfile', '--init-file']);
const bashLongFlags = new Set([
  '--debug', '--debugger', '--dump-po-strings', '--dump-strings', '--help',
  '--login', '--noediting', '--noprofile', '--norc', '--posix', '--pretty-print',
  '--restricted', '--verbose', '--version',
]);
const bashShortFlags = new Set('abefhkmnptuvxBCEHPTilrD'.split(''));
const bashShortValueOptions = new Set(['o', 'O']);
function assertBashExecution(args, snapshot, cwd) {
  let pendingValues = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (pendingValues > 0) { pendingValues--; continue; }
    if (arg === '--') {
      if (i + 1 >= args.length) deny('bash script required.');
      assertApprovedScript(snapshot, args[i + 1], cwd);
      return;
    }
    if (arg === '-' || arg === '--stdin') deny('bash stdin execution denied.');
    if (arg.startsWith('--')) {
      const separator = arg.indexOf('=');
      const name = separator === -1 ? arg : arg.slice(0, separator);
      if (bashStartupOptions.has(name)) deny(`bash startup option denied: ${name}`);
      if (!bashLongFlags.has(name)) deny(`bash long option denied: ${name}`);
      if (separator !== -1) deny(`bash option does not take a value: ${name}`);
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      for (let position = 1; position < arg.length; position++) {
        const letter = arg[position];
        if (letter === 's') deny('bash stdin execution denied.');
        if (letter === 'c') deny('bash command string denied.');
        if (bashShortValueOptions.has(letter)) { pendingValues++; continue; }
        if (!bashShortFlags.has(letter)) deny(`bash short option denied: -${letter}`);
      }
      continue;
    }
    assertApprovedScript(snapshot, arg, cwd);
    return;
  }
  deny('bash script required.');
}

/**
 * The required cwd is the private output root itself. The snapshot verifies
 * that root starts empty, so no subdirectory of it can exist yet; accepting a
 * child path would either race a directory the caller created after
 * verification or fail with a raw ENOENT. Any other root — notably the
 * candidate data root, where a relative script argument would resolve — is
 * denied, as are symlinked paths. The entry never derives a working directory
 * from candidate data. Omitting cwd is rejected.
 */
function assertPrivateCwd(cwd, privateOutputRoot) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) deny('cwd must be an absolute path.');
  const root = resolve(privateOutputRoot);
  const resolved = resolve(cwd);
  if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) {
    deny('cwd must be inside the private output root.');
  }
  if (resolved !== root) deny('private output is verified empty; cwd must be the private output root.');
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
  // The node/bash option parsers below inspect argument text, and
  // runTrustedProcess rejects non-string arguments later; deny here so every
  // malformed argument fails with the stable entry code before parsing.
  if (args.some(arg => typeof arg !== 'string')) deny('Arguments must be strings.');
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

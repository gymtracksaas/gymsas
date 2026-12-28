import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, openSync, closeSync, fstatSync, constants } from 'node:fs';
import { posix } from 'node:path';

export const helperInputContractVersion = 1;
export const TRUSTED_ROOTS = Object.freeze(['approvedExecutableRoot', 'candidateDataRoot', 'approvedToolDependencyRoot', 'privateOutputRoot']);
export const PRIVILEGED_INVENTORY_FIELDS = Object.freeze(['privilegedImports', 'subprocesses', 'dataReads', 'noRuntimeRewiring']);
const deny = message => { throw new Error(`HELPER_INPUT_DENIED: ${message}`); };
function shape(v, keys) {
  if (!v || Object.getPrototypeOf(v) !== Object.prototype || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v, k))) deny(`Unknown field or missing fields: ${keys.join(', ')}`);
}
function text(v) { if (typeof v !== 'string' || !v.trim()) deny('Expected nonempty string'); }
function hex(v, n = 64) { if (typeof v !== 'string' || !new RegExp(`^[a-f0-9]{${n}}$`).test(v)) deny('Invalid digest/SHA'); }
function id(v) { if (!Number.isSafeInteger(v) || v < 1) deny('Invalid human ID'); }
function timestamp(v) { if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) || Number.isNaN(Date.parse(v))) deny('Invalid UTC observation'); return Date.parse(v); }
function filePath(v) { text(v); if (v.includes('\\') || v.includes('\0') || posix.isAbsolute(v) || v.split('/').some(p => !p || p === '.' || p === '..')) deny('PATH_TRAVERSAL'); }
function rootsSchema(roots) {
  shape(roots, TRUSTED_ROOTS);
  for (const value of Object.values(roots)) {
    text(value);
    if (!posix.isAbsolute(value) || value === '/' || value.includes('\\') || value.includes('\0') || posix.normalize(value) !== value || value.endsWith('/') || value.split('/').some(p => p === '.' || p === '..')) deny('PATH_TRAVERSAL: roots must be canonical absolute paths');
  }
  const values = Object.values(roots);
  for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length; j++) if (values[i] === values[j] || values[i].startsWith(`${values[j]}/`) || values[j].startsWith(`${values[i]}/`)) deny('ROOT_OVERLAP');
}
function hashesSchema(hashes) { shape(hashes, TRUSTED_ROOTS); Object.values(hashes).forEach(v => hex(v)); }
function deepFreeze(v) { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; }
export function validateHelperInput(input) {
  shape(input, ['schemaVersion', 'invocation', 'roots', 'rootsHashes', 'policy', 'candidate', 'target', 'attempt', 'hold', 'privilegedInventory']);
  if (input.schemaVersion !== 1) deny('Unknown schemaVersion');
  rootsSchema(input.roots); hashesSchema(input.rootsHashes);
  shape(input.invocation, ['appSha', 'configSha', 'policySha', 'observedAtUtc']);
  for (const k of ['appSha', 'configSha', 'policySha']) hex(input.invocation[k], 40);
  const now = timestamp(input.invocation.observedAtUtc);
  const policy = input.policy;
  shape(policy, ['identities', 'digests', 'rootsHashes', 'targetIdentity', 'maxObservationAgeSeconds']);
  shape(policy.identities, ['allowedAppShas', 'allowedConfigShas', 'allowedPolicyShas']);
  for (const [key, list] of Object.entries(policy.identities)) {
    if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length) deny('Invalid identity allowlist');
    list.forEach(v => hex(v, 40));
    const invocationKey = { allowedAppShas: 'appSha', allowedConfigShas: 'configSha', allowedPolicyShas: 'policySha' }[key];
    if (!list.includes(input.invocation[invocationKey])) deny('POLICY_IDENTITY_MISMATCH');
  }
  shape(policy.digests, ['approvedTargetContractDigest']); hex(policy.digests.approvedTargetContractDigest);
  hashesSchema(policy.rootsHashes);
  for (const root of TRUSTED_ROOTS) if (input.rootsHashes[root] !== policy.rootsHashes[root]) deny('Root digest is not policy approved');
  shape(policy.targetIdentity, ['environment', 'targetId']); text(policy.targetIdentity.targetId);
  if (!['dev', 'prod'].includes(policy.targetIdentity.environment)) deny('Invalid target environment');
  if (!Number.isSafeInteger(policy.maxObservationAgeSeconds) || policy.maxObservationAgeSeconds < 1) deny('Invalid observation freshness policy');
  shape(input.candidate, ['appSha', 'configSha', 'policySha', 'targetContractDigest']);
  for (const k of ['appSha', 'configSha', 'policySha']) if (input.candidate[k] !== input.invocation[k]) deny('Candidate/invocation identity mismatch');
  if (input.candidate.targetContractDigest !== policy.digests.approvedTargetContractDigest) deny('TARGET_DIGEST_MISMATCH');
  shape(input.target, ['environment', 'targetId', 'approvedTargetContractDigest', 'observedAtUtc', 'sourceApiRef']);
  for (const k of ['environment', 'targetId']) if (input.target[k] !== policy.targetIdentity[k]) deny('Target identity mismatch');
  if (input.target.approvedTargetContractDigest !== policy.digests.approvedTargetContractDigest) deny('TARGET_DIGEST_MISMATCH');
  text(input.target.sourceApiRef);
  const age = now - timestamp(input.target.observedAtUtc);
  if (age < 0 || age > policy.maxObservationAgeSeconds * 1000) deny('Stale or future target observation');
  shape(input.attempt, ['id', 'ownerId', 'payloadDigest']); text(input.attempt.id); id(input.attempt.ownerId); hex(input.attempt.payloadDigest);
  shape(input.hold, ['attemptId', 'ownerId', 'kind']);
  if (input.hold.attemptId !== input.attempt.id || input.hold.ownerId !== input.attempt.ownerId || input.hold.kind !== (input.target.environment === 'prod' ? 'release' : 'integration')) deny('Attempt/hold ownership mismatch');
  shape(input.privilegedInventory, PRIVILEGED_INVENTORY_FIELDS);
  if (input.privilegedInventory.noRuntimeRewiring !== true) deny('Runtime rewiring denied');
  for (const k of ['privilegedImports', 'subprocesses', 'dataReads']) {
    const entries = input.privilegedInventory[k];
    if (!Array.isArray(entries)) deny('Missing privileged inventory');
    const seen = new Set();
    for (const e of entries) {
      shape(e, ['root', 'path', 'sha256']); filePath(e.path); hex(e.sha256);
      if (!TRUSTED_ROOTS.includes(e.root) || e.root === 'privateOutputRoot' || (k !== 'dataReads' && !['approvedExecutableRoot', 'approvedToolDependencyRoot'].includes(e.root))) deny('Candidate code cannot be privileged executable input');
      const key = `${e.root}:${e.path}`; if (seen.has(key)) deny('Duplicate inventory entry'); seen.add(key);
    }
  }
  return deepFreeze(structuredClone(input));
}

export function rootManifestDigest(files) {
  if (!Array.isArray(files)) deny('Missing root file manifest');
  const paths = new Set();
  const entries = files.map(f => { shape(f, ['path', 'sha256']); filePath(f.path); hex(f.sha256); if (paths.has(f.path)) deny('Duplicate manifest file'); paths.add(f.path); return [f.path, f.sha256]; });
  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex');
}
function rejectLinkedAncestors(path) {
  let current = '/';
  for (const component of path.split('/').filter(Boolean)) {
    current = posix.join(current, component);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) deny('Symlink or non-directory root/ancestor');
  }
}
// Offline snapshot inspection only. MR05 must mount immutable read-only roots
// and isolate processes; this check is not a race-proof execution sandbox.
export function verifyRootsOffline({ roots, rootsHashes, files }) {
  rootsSchema(roots); hashesSchema(rootsHashes); shape(files, TRUSTED_ROOTS);
  const inspectedData = [];
  for (const root of TRUSTED_ROOTS) {
    // Private output is the one writable root. "Start empty" is the whole
    // contract, so its approved manifest must be empty and inspection rejects
    // every entry, including empty directories: an entry the manifest cannot
    // see would otherwise pass verification while the root is not empty.
    if (root === 'privateOutputRoot' && files[root].length) deny('Private output must start empty: approved manifest is not empty');
    if (rootManifestDigest(files[root]) !== rootsHashes[root]) deny('Root manifest digest mismatch');
    const expected = new Map(files[root].map(f => [f.path, f.sha256]));
    rejectLinkedAncestors(roots[root]);
    function walk(relative) {
      const directory = posix.join(roots[root], relative);
      for (const name of readdirSync(directory).sort()) {
        const path = relative ? `${relative}/${name}` : name; filePath(path);
        if (root === 'privateOutputRoot') deny(`Private output must start empty: found ${path}`);
        const full = posix.join(roots[root], path);
        let fd;
        try { fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
        catch (error) {
          if (error.code === 'ELOOP') deny('Symlink input denied');
          if (error.code === 'ENXIO') deny('Unexpected input file');
          throw error;
        }
        let bytes;
        let isDirectory = false;
        try {
          const stat = fstatSync(fd);
          if (stat.isDirectory()) isDirectory = true;
          else {
            if (!stat.isFile() || !expected.has(path)) deny('Unexpected input file');
            bytes = readFileSync(fd);
          }
        } finally { closeSync(fd); }
        if (isDirectory) { walk(path); continue; }
        const digest = createHash('sha256').update(bytes).digest('hex');
        if (digest !== expected.get(path)) deny('File checksum mismatch');
        expected.delete(path);
        if (root === 'candidateDataRoot') inspectedData.push({ path, digest });
      }
    }
    walk(''); if (expected.size) deny('Missing input file');
  }
  return deepFreeze({ verifiedSnapshot: true, inspectedData });
}

// Compose identity/inventory validation with inspection of the approved bytes.
export function verifyHelperSnapshot(input, files) {
  const validated = validateHelperInput(input);
  shape(files, TRUSTED_ROOTS);
  for (const kind of ['privilegedImports', 'subprocesses', 'dataReads']) {
    for (const entry of validated.privilegedInventory[kind]) {
      if (!files[entry.root].some(file => file.path === entry.path && file.sha256 === entry.sha256)) deny('Inventory file is not in the approved root manifest');
    }
  }
  const inspection = verifyRootsOffline({ roots: validated.roots, rootsHashes: validated.rootsHashes, files });
  // Return the validated roots/inventory so an execution entry can enforce
  // approved identities from the same checked copy, not the caller's object.
  return deepFreeze({
    ...inspection,
    roots: validated.roots,
    privilegedInventory: validated.privilegedInventory,
  });
}

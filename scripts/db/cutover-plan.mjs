/**
 * The plan of a staged cutover apply (GYM-77).
 *
 * A staged apply installs exactly a validated registered prefix of the
 * migration history and stops there. This module is pure: it turns the
 * registered manifest and the applied history into the ordered list of
 * migrations an executor may install, and it refuses anything it cannot prove.
 *
 * Everything it refuses is refused *before* a write: an unknown boundary, an
 * applied history that is not a prefix of the registered history, a boundary
 * behind the applied head, a version that is not registered, or a manifest
 * whose versions are not unique and ordered.
 */

const MIGRATION_FILE = /^(\d{14})_[a-z0-9_]+\.sql$/;
const CHECKSUM = /^[0-9a-f]{64}$/;

function registeredEntries(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Registered migration manifest is unreadable.');
  }
  const entries = Object.keys(manifest).map((name) => {
    const match = MIGRATION_FILE.exec(name);
    if (!match) throw new Error(`Registered migration name is invalid: ${name}`);
    const checksum = manifest[name];
    if (typeof checksum !== 'string' || !CHECKSUM.test(checksum)) {
      throw new Error(`Registered migration checksum is invalid: ${name}`);
    }
    return { name, version: match[1], checksum };
  });
  entries.sort((left, right) => left.version.localeCompare(right.version));
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index].version <= entries[index - 1].version) {
      throw new Error('Registered migration versions are not unique and ordered.');
    }
  }
  return entries;
}

/**
 * Build the plan of a staged apply.
 *
 * `manifest` is the registered `supabase/migrations/manifest.json` mapping of
 * file name to checksum, `appliedHistory` the ordered versions the target has
 * already applied, and `throughVersion` the boundary the apply stops after.
 */
export function buildMigrationPlan({ manifest, appliedHistory, throughVersion }) {
  const registered = registeredEntries(manifest);
  const versions = registered.map((entry) => entry.version);
  const applied = Array.isArray(appliedHistory) ? [...appliedHistory] : [];

  for (const version of applied) {
    if (!versions.includes(version)) {
      throw new Error(`Applied migration ${version} is not registered.`);
    }
  }
  // The applied history has to be a prefix of the registered history: a gap
  // means the target carries a version this branch does not know about.
  for (const [index, version] of applied.entries()) {
    if (versions[index] !== version) {
      throw new Error('Applied migration history is not a prefix of the registered migrations.');
    }
  }
  if (typeof throughVersion !== 'string' || !/^\d{14}$/.test(throughVersion)) {
    throw new Error('Unknown migration boundary.');
  }
  const boundaryIndex = versions.indexOf(throughVersion);
  if (boundaryIndex < 0) {
    throw new Error(`Unknown migration boundary: ${throughVersion}.`);
  }
  // The boundary may not be behind the applied head: those versions are
  // already installed and cannot be installed again. A boundary that *is* the
  // applied head is allowed: it re-verifies the boundary and writes a fresh
  // receipt without running any migration again.
  const appliedHead = applied.at(-1);
  if (appliedHead !== undefined && boundaryIndex < versions.indexOf(appliedHead)) {
    throw new Error('The migration boundary is behind the applied migration history.');
  }

  const selected = registered.slice(0, boundaryIndex + 1);
  const appliedCount = Math.min(applied.length, selected.length);
  return {
    boundary: throughVersion,
    selected,
    alreadyApplied: selected.slice(0, appliedCount),
    pending: selected.slice(appliedCount),
    checksums: Object.fromEntries(selected.map((entry) => [entry.name, entry.checksum])),
  };
}

/**
 * The relation the staged cutover locks while it installs a migration.
 *
 * The public intake writes the applicant row, so a writer-blocking lock on it
 * is what makes a migration's own backfill and policy change atomic with
 * respect to the writers that are still running.
 */
export const CUTOVER_LOCK_RELATION = 'private.demo_requests';

/**
 * The versions that may only be installed by the staged cutover procedure.
 *
 * These migrations change what a legacy writer can see, so they have to run
 * with the writer lock held. The plain apply path refuses them.
 */
export const CUTOVER_WRITER_LOCK_VERSIONS = ['20261019180000'];

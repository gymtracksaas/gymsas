/**
 * The frozen-catalog guard of the candidate generator.
 *
 * A cumulative catalog that is already published on a protected branch is
 * FROZEN: the bytes in the release history must never be rewritten. The
 * generator therefore SKIPS a candidate whose catalog exists on `develop` or
 * `main`, and only captures the candidates that are not published yet.
 *
 * The logic lives here, free of side effects, so it can be tested without a
 * database, a cluster or a git repository.
 */

/** The directory the cumulative catalogs live in. */
export const CATALOG_DIRECTORY = 'scripts/db/catalogs';

/** The repository path of one candidate catalog. */
export function catalogPathFor(version) {
  return `${CATALOG_DIRECTORY}/${version}.json`;
}

/**
 * The candidate versions whose catalog is already published.
 *
 * @param candidateVersions the versions the generator may capture
 * @param catalogPathsByRef the catalog paths listed by each protected ref
 */
export function frozenCatalogVersions(candidateVersions, catalogPathsByRef) {
  const frozen = new Set();
  for (const paths of Object.values(catalogPathsByRef)) {
    const published = new Set(paths);
    for (const version of candidateVersions) {
      if (published.has(catalogPathFor(version))) frozen.add(version);
    }
  }
  return frozen;
}

/**
 * The candidate versions this run may write.
 *
 * A frozen version is never writable, so the set of writable versions is
 * exactly the candidates that are not published on any protected branch.
 */
export function writableCatalogVersions(candidateVersions, frozen) {
  return new Set([...candidateVersions].filter((version) => !frozen.has(version)));
}

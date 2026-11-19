import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { checkServerIdentity } from 'node:tls';
import { pathToFileURL } from 'node:url';

import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { applyCutoverPrefix, verifyCatalogAtBoundary } from './apply-cutover-prefix.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { buildCandidate, readCandidateState } from './migration-candidate.mjs';
import { migrationCreatorContracts, registeredMigrationVersions } from './verify-state.mjs';

const releaseRemote = 'git@gitlab.com:trackgym101/gymsas.git';
const mainRef = 'refs/heads/main';
const receiptInvariantVersion = '20261019170000';
const usage = 'Usage: db:apply:prod --release <prod-vTAG> --sha <full SHA> --from <empty or version> --through <version>';

function stop(message) {
  throw Object.assign(new Error(message), { operatorMessage: message });
}

export function parseRelease(args) {
  const [releaseFlag, tag, shaFlag, sha, fromFlag, from, throughFlag, throughVersion] = args;
  if (args.length !== 8 || releaseFlag !== '--release' || shaFlag !== '--sha'
    || fromFlag !== '--from' || throughFlag !== '--through'
    || !/^prod-v[0-9]+(?:[.-][0-9A-Za-z]+)*$/.test(tag) || !/^[0-9a-f]{40}$/.test(sha)) {
    stop(usage);
  }
  const versions = registeredMigrationVersions();
  const boundary = versions.indexOf(throughVersion);
  const baseline = versions.indexOf(from);
  if (boundary < 0 || (from !== 'empty' && (baseline < 0 || baseline > boundary))) {
    stop('Use a registered migration boundary and either empty or a registered starting version at or before it.');
  }
  return { tag, sha, from, throughVersion };
}

export function verifyReleaseRefs({ tag, sha }, run = runTrustedProcess) {
  const tagRef = `refs/tags/${tag}`;
  const peeledRef = `${tagRef}^{}`;
  let output;
  try {
    output = run('git', ['ls-remote', releaseRemote, mainRef, tagRef, peeledRef], {
      cwd: resolve('/'), encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    stop('Could not verify the release refs on GitLab. Check operator Git access before retrying.');
  }
  const refs = new Map(output.trim().split('\n').map((line) => {
    const [commit, ref] = line.split('\t');
    return [ref, commit];
  }));
  if (refs.get(mainRef) !== sha || !refs.has(tagRef) || (refs.get(peeledRef) ?? refs.get(tagRef)) !== sha) {
    stop('The approved SHA must match both the live GitLab main head and the release tag.');
  }
}

async function confirmRelease({ tag, sha, from, throughVersion, projectRef }) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(`PROD project ${projectRef}, ${tag} (${sha}), migrations ${from} through ${throughVersion}.`);
    return await terminal.question(`Type APPLY PROD ${tag} to continue: `) === `APPLY PROD ${tag}`;
  } finally {
    terminal.close();
  }
}

export async function runProductionMigration(args, {
  env = process.env,
  interactive = process.stdin.isTTY && process.stdout.isTTY,
  confirm = confirmRelease,
  execute = applyCutoverPrefix,
  verifyTarget = verifyMigrationTarget,
  creatorContract = migrationCreatorContracts.prod,
  readCandidate = readCandidateState,
  verifyRefs = verifyReleaseRefs,
} = {}) {
  if (!interactive || env.CI || env.CIRCLECI || env.GITLAB_CI) {
    stop('PROD migrations require an interactive operator terminal outside CI.');
  }
  const candidate = parseRelease(args);
  const migrationDatabaseUrl = env.MIGRATION_DATABASE_URL;
  let projectRef;
  try {
    projectRef = verifyTarget('prod', { targetEnv: 'prod', migrationDatabaseUrl });
  } catch (error) {
    stop(error.message);
  }
  if (!creatorContract.verified) stop('The PROD migration creator contract is unverified.');
  if (buildCandidate(readCandidate()).sha !== candidate.sha) {
    stop('Check out the exact approved release SHA before applying PROD migrations.');
  }
  let ca;
  try {
    ca = readFileSync(env.MIGRATION_CA_FILE, 'utf8');
    new X509Certificate(ca);
  } catch {
    stop('Set MIGRATION_CA_FILE to the trusted Supabase database CA certificate in PEM format.');
  }
  const { hostname } = new URL(migrationDatabaseUrl);
  const release = { ...candidate, projectRef };
  if (!await confirm(release)) stop('Confirmation did not match. No migrations ran.');
  verifyRefs(release);
  const receipt = `.cache/migration-prod-${release.tag}-${release.throughVersion}-${randomUUID()}.json`;
  mkdirSync('.cache', { recursive: true });
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  await execute({
    environment: 'prod',
    creatorContract,
    throughVersion: release.throughVersion,
    release,
    receipt,
    ...(release.throughVersion < receiptInvariantVersion && { verifyBoundary: verifyCatalogAtBoundary }),
    openSql: () => require('postgres')(migrationDatabaseUrl, {
      ssl: {
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, certificate) => checkServerIdentity(hostname, certificate),
      },
      prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
    }),
  });
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const receipt = await runProductionMigration(process.argv.slice(2));
    console.log(`PROD migration boundary verified. Receipt ${receipt}`);
  } catch (error) {
    console.error(error?.operatorMessage ?? 'PROD migration stopped or the outcome is uncertain. Inspect live history and catalog before retrying. Credential details suppressed.');
    process.exitCode = 1;
  }
}

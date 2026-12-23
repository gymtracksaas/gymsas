import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyCutoverPrefix, readAppliedHistory, verifyCutoverBoundary, verifyLivePreconditions } from './apply-cutover-prefix.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const defaultBinaries = '/usr/lib/postgresql/17/bin';
const bootstrapUser = 'supabase_admin';
const hostedOnlyExtension = 'supabase_vault';
export const isBackupKey = (value) => /^age1[0-9a-z]{58}$/.test(value ?? '');

function command(program, args, { env = {}, input } = {}) {
  return new Promise((done) => {
    const child = execFile(program, args, {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env },
    }, (error, stdout, stderr) => done({ failed: Boolean(error), stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function required(label, program, args, options) {
  const result = await command(program, args, options);
  if (result.failed) throw new Error(`${label} failed. Its output is hidden because it can contain customer data.`);
  return result.stdout;
}

const errorLines = (stderr) => stderr.split('\n').filter((line) => /\bERROR: /.test(line));

function openPostgres(options) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  return (require('postgres').default ?? require('postgres'))({ max: 1, prepare: false, onnotice: () => {}, ...options });
}

async function readContents(connection) {
  await connection.unsafe("SET LOCAL row_security = off; SET LOCAL timezone = 'UTC'");
  const tables = await connection`SELECT format('%I.%I', n.nspname, c.relname) AS name, n.nspname IN ('app', 'private') AS business
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'vault')
    ORDER BY 1`;
  const contents = {};
  for (const { name, business } of tables) {
    const digest = business ? 'COALESCE(sum(hashtextextended(t::text, 0)::numeric), 0)::text' : "''";
    const [row] = await connection.unsafe(`SELECT count(*)::text AS rows, ${digest} AS digest FROM ${name} t`);
    contents[name] = { rows: Number(row.rows), digest: row.digest };
  }
  return contents;
}

const waitingAfter = (history) => registeredMigrationVersions().slice(history.length).map((version) => ({ version }));

async function dump({ source, binaries, directory, creatorContract }) {
  const sql = source.openSql();
  try {
    return await sql.begin('isolation level repeatable read read only', async (connection) => {
      const [{ snapshot }] = await connection`SELECT pg_export_snapshot() AS snapshot`;
      const history = await readAppliedHistory(connection);
      await verifyLivePreconditions({
        connection, plan: { pending: waitingAfter(history) }, appliedHistory: history, creatorContract, environment: 'prod',
      });
      const contents = await readContents(connection);
      const roles = await required('The role export', join(binaries, 'pg_dumpall'),
        ['--roles-only', '--no-role-passwords', '--database=postgres'], { env: source.env });
      writeFileSync(join(directory, 'roles.sql'), roles, { mode: 0o600 });
      await required('The database dump', join(binaries, 'pg_dump'),
        ['--format=custom', `--snapshot=${snapshot}`, `--file=${join(directory, 'database.dump')}`], { env: source.env });
      return { contents, head: history.at(-1) ?? 'empty' };
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function startCopy(binaries) {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-copy-'));
  const data = join(directory, 'data');
  const control = join(binaries, 'pg_ctl');
  const stop = async () => {
    await command(control, ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    await required('Creating the copy', join(binaries, 'initdb'), ['-D', data, '-U', bootstrapUser, '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    await required('Starting the copy', control, [
      '-D', data, '-l', join(directory, 'server.log'), '-o', `-c listen_addresses='' -k ${directory}`, '-w', 'start',
    ]);
  } catch (error) {
    await stop();
    throw error;
  }
  return { directory, stop, openSql: () => openPostgres({ host: directory, port: 5432, database: 'postgres', user: 'postgres' }) };
}

async function restore({ copy, binaries, directory }) {
  const connection = ['-h', copy.directory, '-U', bootstrapUser, '-d', 'postgres'];
  const roles = await command(join(binaries, 'psql'), ['-X', '-q', ...connection, '-f', join(directory, 'roles.sql')]);
  const roleErrors = errorLines(roles.stderr).filter((line) => !line.includes(`role "${bootstrapUser}" already exists`));
  if (roleErrors.length > 0) throw new Error(`Restoring the roles gave ${roleErrors.length} errors.`);
  await required('Preparing the copy', join(binaries, 'psql'), ['-X', '-q', ...connection, '-c', 'ALTER DATABASE postgres OWNER TO postgres']);
  const data = await command(join(binaries, 'pg_restore'), [...connection, join(directory, 'database.dump')]);
  if (!restoredExceptVault(data)) throw new Error('Restoring the dump gave errors outside the Supabase vault.');
}

export function restoredExceptVault({ failed, stderr }) {
  const errors = errorLines(stderr);
  return errors.every((line) => /\bvault\b/.test(line.replaceAll(hostedOnlyExtension, 'vault'))) && !(failed && errors.length === 0);
}

export function compareContents(expected, actual) {
  return Object.entries(expected).filter(([name, { rows, digest }]) => actual[name]?.rows !== rows || actual[name].digest !== digest)
    .map(([name]) => name);
}

const readCopy = async (copy) => {
  const sql = copy.openSql();
  try {
    return await sql.begin('read only', readContents);
  } finally {
    await sql.end({ timeout: 5 });
  }
};

async function rehearse({ copy, directory, release, head, contents, readCandidate }) {
  const versions = registeredMigrationVersions();
  await applyCutoverPrefix({
    environment: 'prod',
    throughVersion: versions.at(-1),
    release: { ...release, from: head, projectRef: 'restored-copy' },
    receipt: join(directory, 'rehearsal.json'),
    openSql: copy.openSql,
    verifyPreconditions: async () => {},
    verifyBoundary: (options) => verifyCutoverBoundary({ ...options, verifyCatalog: async () => {} }),
    ...(readCandidate && { readCandidate }),
  });
  const after = await readCopy(copy);
  const lost = Object.entries(contents).filter(([name, { rows }]) => !(after[name]?.rows >= rows)).map(([name]) => name);
  if (lost.length > 0) throw new Error(`The migrations removed rows from the copy: ${lost.join(', ')}.`);
  return versions.slice(versions.indexOf(head) + 1).length;
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function encrypt({ directory, recipient }) {
  const bundle = join(directory, 'backup.tar');
  await required('Packing the backup', 'tar', ['-cf', bundle, '-C', directory, 'database.dump', 'roles.sql', 'contents.json']);
  const identity = join(directory, 'check.key');
  await required('Creating the check key', 'age-keygen', ['-o', identity]);
  const checkRecipient = (await required('Reading the check key', 'age-keygen', ['-y', identity])).trim();
  const encrypted = `${bundle}.age`;
  await required('Encrypting the backup', 'age', ['-r', recipient, '-r', checkRecipient, '-o', encrypted, bundle]);
  return { bundle, encrypted, identity };
}

async function verifyStored({ store, stored, directory, bundle, encrypted, identity }) {
  const downloaded = join(directory, 'downloaded.age');
  writeFileSync(downloaded, await store.download(stored), { mode: 0o600 });
  if (await sha256(downloaded) !== await sha256(encrypted)) throw new Error('The stored backup differs from the one that was sent.');
  const opened = join(directory, 'opened.tar');
  await required('Decrypting the stored backup', 'age', ['-d', '-i', identity, '-o', opened, downloaded]);
  if (await sha256(opened) !== await sha256(bundle)) throw new Error('The stored backup does not decrypt to the original.');
}

export async function backUpProduction({
  source, store, recipient, release, binaries = defaultBinaries, creatorContract = 'prod', readCandidate, now = () => new Date(),
}) {
  if (!isBackupKey(recipient)) throw new Error('BACKUP_PUBLIC_KEY must be one age public key (age1...).');
  await store.assertPrivate();
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-backup-'));
  const startedAt = now();
  let copy;
  try {
    const { contents, head } = await dump({ source, binaries, directory, creatorContract });
    writeFileSync(join(directory, 'contents.json'), JSON.stringify({ takenAt: startedAt.toISOString(), release, head, contents }, null, 2), { mode: 0o600 });
    const restoreStarted = now();
    copy = await startCopy(binaries);
    await restore({ copy, binaries, directory });
    const different = compareContents(contents, await readCopy(copy));
    if (different.length > 0) throw new Error(`The restored copy differs from production in: ${different.join(', ')}.`);
    const restoreSeconds = Math.round((now() - restoreStarted) / 1000);
    const rehearsed = await rehearse({ copy, directory, release, head, contents, readCandidate });
    const { bundle, encrypted, identity } = await encrypt({ directory, recipient });
    const name = `backup-${release.tag}-${startedAt.toISOString().replace(/[-:]|\.\d+/g, '')}`;
    const stored = await store.upload({ name, content: readFileSync(encrypted) });
    await verifyStored({ store, stored, directory, bundle, encrypted, identity });
    return {
      verified: true, name, head, rehearsed, restoreSeconds,
      tables: Object.keys(contents).length, bytes: statSync(encrypted).size, sha256: await sha256(encrypted),
    };
  } finally {
    await copy?.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

export function productionSource({ url, caFile, openSql }) {
  const { hostname, port, username, password, pathname } = new URL(url);
  return {
    openSql,
    env: {
      PGHOST: hostname, PGPORT: port, PGUSER: decodeURIComponent(username), PGPASSWORD: decodeURIComponent(password),
      PGDATABASE: pathname.slice(1), PGSSLMODE: 'verify-full', PGSSLROOTCERT: caFile,
    },
  };
}

export function githubStore({ repository, token, fetchImpl = fetch }) {
  const request = async (url, init = {}) => {
    const response = await fetchImpl(url, {
      ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...init.headers },
    });
    if (!response.ok) throw new Error(`The backup repository answered HTTP ${response.status}.`);
    return response;
  };
  const api = `https://api.github.com/repos/${repository}`;
  return {
    async assertPrivate() {
      if ((await (await request(api)).json()).private !== true) throw new Error('OPS_REPOSITORY must be a private repository.');
    },
    async upload({ name, content }) {
      const release = await (await request(`${api}/releases`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag_name: name, name, body: 'Encrypted production database backup.' }),
      })).json();
      const asset = await (await request(`https://uploads.github.com/repos/${repository}/releases/${release.id}/assets?name=${name}.tar.age`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: content,
      })).json();
      return { id: asset.id };
    },
    async download({ id }) {
      const response = await request(`${api}/releases/assets/${id}`, { headers: { Accept: 'application/octet-stream' } });
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

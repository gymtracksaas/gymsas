import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { formatReleaseMigrations, planReleaseMigrations } from '../db/release-migrations.mjs';
import { computeNextProdTag } from './prod-rollout.mjs';

const repository = 'gymtracksaas/gymsas';
const start = '<!-- release:start -->';
const end = '<!-- release:end -->';
const createPage = `https://github.com/${repository}/compare/main...develop?expand=1`;
const maxBodyLength = 60_000;
const groups = [
  { title: 'New', pattern: /^feat/ },
  { title: 'Fixed', pattern: /^(?:fix|bug|hotfix)/ },
  { title: 'Internal', pattern: /./ },
];
const risks = [
  { label: 'Login, roles or permissions changed', pattern: /^apps\/(?:api\/src\/(?:auth|authorization|credentials|identity|staff)|web\/src\/lib\/auth)\//, tests: true },
  { label: 'Payments or cash code changed', pattern: /^apps\/(?:api|web)\/src\/.*(?:payment|cash)/, tests: true },
  { label: 'Dependencies changed', pattern: /^pnpm-lock\.yaml$/ },
  { label: 'The release or CI process itself changed', pattern: /^(?:\.github\/|scripts\/(?:delivery|db)\/)/ },
];

export function parseMergedPulls(log) {
  return log.split('\0').map((entry) => entry.trim()).filter(Boolean).flatMap((entry) => {
    const [subject, title] = entry.split('\n').map((line) => line.trim());
    const match = /^Merge pull request #(\d+) from [^/]+\/(\S+)$/.exec(subject);
    return match ? [{ number: Number(match[1]), branch: match[2], title: title || match[2] }] : [];
  });
}

export function describeRisks(files, { risky, refused }) {
  const found = risks.filter(({ pattern, tests }) => files.some((file) => pattern.test(file) && !(tests && /\.(?:spec|test)\.\w+$/.test(file))))
    .map(({ label }) => label);
  const names = (items) => [...new Set(items.map(({ name }) => `\`${name}\``))].join(', ');
  if (risky.length > 0) found.unshift(`Migrations that change or remove existing structure or data: ${names(risky)}`);
  if (refused.length > 0) found.unshift(`**Blocks the release.** Risky SQL without a review: ${names(refused)}`);
  return found;
}

export function formatReleaseBody({ tag, sha, pulls, files, migrations }) {
  const sections = groups.map(({ title }) => ({ title, pulls: [] }));
  for (const pull of pulls) sections[groups.findIndex(({ pattern }) => pattern.test(pull.branch))].pulls.push(pull);
  const found = describeRisks(files, migrations);
  const body = [
    `## ${tag}`, '', `${pulls.length} pull requests, ${files.length} files, develop at \`${sha}\`.`, '',
    '### Risks', '', ...(found.length > 0 ? found.map((risk) => `- ${risk}`) : ['- None found by the automatic check.']), '',
    formatReleaseMigrations(migrations),
    ...sections.filter((section) => section.pulls.length > 0).flatMap((section) => [
      `### ${section.title}`, '', ...section.pulls.map(({ number, title }) => `- ${title.replaceAll('@', '@​')} (#${number})`), '',
    ]),
    '### Before you merge', '',
    '- [ ] `release-gate` is green on this exact version',
    '- [ ] You read the risks and migrations above',
    '- [ ] The owner authorized this release PR or SHA before merge. Merging can deploy production automatically ([what it does](https://github.com/gymtracksaas/gymsas/blob/develop/docs/production/rollout.md#automated-release))',
  ].join('\n');
  return body.length > maxBodyLength ? `${body.slice(0, maxBodyLength)}\n\nCut here. The full list is in the commits.` : body;
}

export function placeBody(current, generated) {
  const block = `${start}\n${generated}\n${end}`;
  const from = current?.indexOf(start) ?? -1;
  const to = current?.indexOf(end) ?? -1;
  if (from < 0 || to < from) return current?.trim() ? `${block}\n\n${current.trim()}` : block;
  return current.slice(0, from) + block + current.slice(to + end.length);
}

export async function syncReleasePull({ env = process.env, fetchImpl = fetch, run = runTrustedProcess, log = console.log } = {}) {
  const git = (...args) => run('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const github = (path, { method = 'GET', body } = {}) => {
    const url = new URL(`https://api.github.com/repos/${repository}${path}`);
    const root = `/repos/${repository}`;
    const pullPath = `${root}/pulls/`;
    const trustedPath = url.pathname === `${root}/commits/develop`
      || url.pathname === `${root}/pulls`
      || (url.pathname.startsWith(pullPath) && /^[1-9][0-9]*$/.test(url.pathname.slice(pullPath.length)));
    if (url.origin !== 'https://api.github.com' || !trustedPath || url.hash) {
      throw new Error('Unexpected GitHub release API endpoint.');
    }
    return fetchImpl(url.href, {
      method,
      redirect: 'error',
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  };
  const read = async (path) => {
    const response = await github(path);
    if (!response.ok) throw new Error(`GitHub release API GET failed with HTTP ${response.status}.`);
    return response.json();
  };
  const range = 'refs/remotes/origin/main..HEAD';
  const sha = git('rev-parse', 'HEAD').trim();
  if ((await read('/commits/develop')).sha !== sha) return log('develop moved on. The newer run updates the release pull request.');
  const files = git('diff', '--name-only', 'refs/remotes/origin/main...HEAD').split('\n').filter(Boolean);
  if (files.length === 0) return log('develop has nothing new for main.');
  const [open] = await read('/pulls?state=open&base=main&head=gymtracksaas:develop');
  if (open && (!Number.isSafeInteger(open.number) || open.number < 1)) {
    throw new Error('GitHub returned an invalid release pull request number.');
  }
  if (!open && env.CREATE !== 'true') return log('No release pull request is open. The next passing daily test run opens one.');

  const tags = git('for-each-ref', '--format=%(refname:strip=2)', 'refs/tags/prod-v*').split('\n').filter(Boolean).map((name) => ({ name }));
  const readManifest = (ref) => JSON.parse(git('show', `${ref}:supabase/migrations/manifest.json`));
  const { tag } = computeNextProdTag(tags, sha);
  const migrations = planReleaseMigrations({ released: readManifest('refs/remotes/origin/main'), candidate: readManifest('HEAD') });
  const generated = formatReleaseBody({
    tag, sha, files, migrations, pulls: parseMergedPulls(git('log', '--first-parent', '-z', '--format=%s%n%b', range)),
  });
  const title = `Release ${tag}`;
  const response = open
    ? await github(`/pulls/${open.number}`, { method: 'PATCH', body: { title, body: placeBody(open.body, generated) } })
    : await github('/pulls', { method: 'POST', body: { title, body: placeBody('', generated), base: 'main', head: 'develop' } });
  if (response.ok) {
    const { html_url: url } = await response.json();
    const message = `${open ? 'Updated' : 'Opened'} ${title}`;
    const prefix = `https://github.com/${repository}/pull/`;
    if (typeof url !== 'string' || !url.startsWith(prefix)) return log(message);
    const number = Number(url.slice(prefix.length));
    if (!Number.isSafeInteger(number) || number < 1 || url !== `${prefix}${number}` || (open && open.number !== number)) {
      return log(message);
    }
    return log(`${message}: ${prefix}${number}`);
  }
  if (!open && response.status === 403) {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `[Open the release pull request](${createPage}) with this text:\n\n${generated}\n`);
    return log(`::warning title=Release pull request::GitHub Actions may not create pull requests in this repository. Open it once at ${createPage}. Later runs keep it up to date.`);
  }
  throw new Error(`GitHub refused the release pull request with HTTP ${response.status}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await syncReleasePull();
  } catch (error) {
    const message = error instanceof SyntaxError ? 'Invalid JSON while syncing the release pull request.' : String(error.message);
    console.error(`::error title=Release pull request::${message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`);
    process.exitCode = 1;
  }
}

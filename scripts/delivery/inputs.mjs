const sha = /^[a-f0-9]{40}$/;
const numericId = /^[1-9][0-9]{0,15}$/;
const project = '(?:[1-9][0-9]{0,15}|trackgym101%2Fgymsas-config)';
const endpoints = new RegExp(`^/projects/${project}/(?:jobs(?:/[1-9][0-9]{0,15}/artifacts/delivery\\.json)?|repository/tree|repository/files/(?:targets\\.json|variables\\.json|recipients\\.json)/raw|repository/branches/main|repository/commits/[a-f0-9]{40}/merge_requests|merge_requests/[1-9][0-9]{0,15}/notes)$`);

export function gitlabRequestUrl(path, base = process.env.CI_API_V4_URL, projectId = process.env.CI_PROJECT_ID) {
  if (base !== 'https://gitlab.com/api/v4') throw new Error('Unexpected GitLab API base.');
  if (typeof path !== 'string' || !endpoints.test(path.split('?')[0])) throw new Error('Unapproved GitLab endpoint.');
  const requestedProject = path.split('/')[2];
  if (requestedProject !== 'trackgym101%2Fgymsas-config' && (!numericId.test(projectId ?? '') || requestedProject !== projectId)) throw new Error('Unexpected GitLab project.');
  const url = new URL(`https://gitlab.com/api/v4${path}`);
  const allowed = url.pathname.endsWith('/jobs') ? ['scope[]']
    : url.pathname.endsWith('/repository/tree') ? ['recursive', 'ref']
    : url.pathname.endsWith('/raw') ? ['ref']
    : url.pathname.endsWith('/notes') ? ['sort', 'order_by'] : [];
  for (const [key, value] of url.searchParams) {
    if (key === 'per_page' && value === '100') continue;
    if (key === 'page' && numericId.test(value) && Number(value) <= 100) continue;
    if (!allowed.includes(key)) throw new Error('Unapproved GitLab query parameter.');
    if (key === 'ref' && sha.test(value)) continue;
    if (key === 'scope[]' && ['success','failed','canceled'].includes(value)) continue;
    if (key === 'recursive' && value === 'true') continue;
    if (key === 'sort' && value === 'asc') continue;
    if (key === 'order_by' && value === 'created_at') continue;
    throw new Error('Invalid GitLab query value.');
  }
  if (url.hash) throw new Error('GitLab fragments are forbidden.');
  return url;
}

export function assertDeliveryArguments(program, args) {
  const command = args.join(' ');
  if (program === 'node' && args.length === 1 && ['scripts/ci/assert-current-head.mjs','scripts/validate-config.mjs'].includes(args[0])) return;
  if (program === 'sops' && args.length === 6 && command.startsWith('--decrypt --input-type dotenv --output-type dotenv ') && /^secrets\/(dev|prod)\/(web|api)\.env\.sops$/.test(args[5])) return;
  if (program === 'bash' && args.length === 3 && args[0] === 'scripts/db/migrate.sh' && args[1] === 'apply' && ['dev','prod'].includes(args[2])) return;
  if (program !== 'git') throw new Error('Unapproved delivery command.');
  if (args.length === 2 && args[0] === 'cat-file' && args[1] === '--batch-check=%(objectname) %(objecttype)') return;
  if (args.length === 4 && command === 'fetch --no-tags origin refs/heads/develop') return;
  if (args.length === 3 && command.startsWith('checkout --detach ') && sha.test(args[2])) return;
  if (args.length === 4 && command.startsWith('merge-base --is-ancestor ') && sha.test(args[2]) && args[3] === 'origin/main') return;
  if (args.length === 4 && command.startsWith('clone --no-checkout https://gitlab.com/trackgym101/gymsas-config.git ') && !args[3].startsWith('-')) return;
  throw new Error('Invalid delivery command arguments.');
}

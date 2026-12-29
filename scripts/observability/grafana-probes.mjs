import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const environments = {
  development: { web: 'https://dev.gymtrack.space', api: 'https://api-dev.gymtrack.space' },
  production: { web: 'https://www.gymtrack.space', api: 'https://api.gymtrack.space' },
};

export function targets(environment) {
  const { web, api } = environments[environment];
  return [
    { name: 'web', project: 'web', url: `${web}/`, status: 200 },
    { name: 'api', project: 'api', url: `${api}/health`, status: 200, body: '"status"\\s*:\\s*"ok"' },
    { name: 'database', project: 'api', url: `${api}/health/database`, status: 200, body: '"status"\\s*:\\s*"ok"' },
    { name: 'auth-api', project: 'api', url: `${api}/v1/me/context`, status: 401 },
    { name: 'auth-web', project: 'web', url: `${web}/dashboard/members`, status: 307, location: `^(${web.replaceAll('.', '\\.')})?/login([?].*)?$` },
  ];
}

function checkManifest(environment, name, target, probes, settings, browser = false) {
  const job = `gymtrack-${environment}-${name}`;
  return {
    apiVersion: 'syntheticmonitoring.ext.grafana.app/v1alpha1',
    kind: 'Check',
    metadata: { name: job },
    spec: {
      job,
      target,
      frequency: browser ? 600000 : 300000,
      timeout: browser ? 45000 : 12000,
      enabled: true,
      labels: [{ name: 'environment', value: environment }],
      probes,
      alertSensitivity: 'none',
      basicMetricsOnly: Object.hasOwn(settings, 'http'),
      settings,
    },
  };
}

function encodedScript(file, target) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const script = source.replace("JSON.parse('__GYMTRACK_TARGET__')", () => JSON.stringify(target));
  return Buffer.from(script, 'utf8').toString('base64');
}

function writeManifests(output, probesCsv, browserProbe) {
  const probes = probesCsv?.split(',').map((probe) => probe.trim()).filter(Boolean) ?? [];
  if (new Set(probes).size < 2 || new Set(probes).size !== probes.length) {
    throw new Error('Provide at least two distinct HTTP probe names from gcx sm probes list.');
  }
  mkdirSync(output, { recursive: true });
  const write = (check) => writeFileSync(join(output, `${check.metadata.name}.json`), `${JSON.stringify(check, null, 2)}\n`);

  for (const [environment, { web }] of Object.entries(environments)) {
    for (const target of targets(environment)) {
      const { name, project, url, status, body, location } = target;
      const probeSecret = name === 'auth-api' ? `gymtrack-${environment}-auth-probe` : undefined;
      const scripted = environment === 'development' || probeSecret !== undefined;
      const settings = scripted ? {
        scripted: { script: encodedScript('./grafana-http.k6.js', {
          ...target,
          ...(environment === 'development' ? { bypassSecret: `gymtrack-development-${project}-bypass` } : {}),
          ...(probeSecret ? { probeSecret } : {}),
        }) },
      } : {
        http: {
          method: 'GET',
          validStatusCodes: [status],
          noFollowRedirects: true,
          failIfNotSSL: true,
          ...(body ? { failIfBodyNotMatchesRegexp: [body] } : {}),
          ...(location ? { failIfHeaderNotMatchesRegexp: [{ header: 'Location', regexp: location, allowMissing: false }] } : {}),
        },
      };
      write(checkManifest(environment, name, url, probes, settings));
    }
    if (browserProbe) {
      write(checkManifest(environment, 'members', `${web}/dashboard/members`, [browserProbe], {
        browser: { script: encodedScript('./grafana-members.k6.js', {
          environment,
          web,
          ...(environment === 'development' ? { bypassSecret: 'gymtrack-development-web-bypass' } : {}),
        }) },
      }, true));
    }
  }
}

async function smoke(environment) {
  const bypassKeys = { web: 'GYMTRACK_DEV_WEB_BYPASS', api: 'GYMTRACK_DEV_API_BYPASS' };
  if (environment === 'development' && Object.values(bypassKeys).some((key) => !process.env[key]?.trim())) {
    throw new Error('DEV smoke requires GYMTRACK_DEV_WEB_BYPASS and GYMTRACK_DEV_API_BYPASS.');
  }
  const failures = await Promise.all(targets(environment).map(async ({ name, project, url, status, body, location }) => {
    try {
      const headers = environment === 'development' ? { 'x-vercel-protection-bypass': process.env[bypassKeys[project]] } : {};
      const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(13000) });
      const matches = response.status === status &&
        (!body || new RegExp(body).test(await response.text())) &&
        (!location || new RegExp(location).test(response.headers.get('location') ?? ''));
      console.log(`${matches ? 'PASS' : 'FAIL'} ${environment} ${name} HTTP ${response.status} (expected ${status})`);
      return !matches;
    } catch (error) {
      console.log(`FAIL ${environment} ${name} ${error.cause?.code ?? error.name}`);
      return true;
    }
  }));
  if (failures.some(Boolean)) process.exitCode = 1;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'manifests' && args[0]) {
    writeManifests(...args);
  } else if (command === 'smoke' && Object.hasOwn(environments, args[0])) {
    await smoke(args[0]);
  } else {
    throw new Error('Use smoke <development|production> or manifests <directory> <HTTP probes CSV> [browser probe].');
  }
}

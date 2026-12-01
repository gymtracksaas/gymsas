import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { targets } from './grafana-probes.mjs';

const [dashboardFile, output] = process.argv.slice(2);
if (!dashboardFile || !output) {
  throw new Error('Usage: node scripts/observability/grafana-operations.mjs <dashboard.json> <output-directory>');
}

const dashboard = JSON.parse(readFileSync(dashboardFile, 'utf8'));
const environmentVariable = dashboard.spec.templating.list.find(({ name }) => name === 'environment');
const environments = [
  { name: 'DEV', value: 'development', receiver: 'gymtrack-dev-email' },
  { name: 'PROD', value: 'production' },
];
const environmentOptions = environments.map(({ name, value }, index) => ({
  text: name,
  value,
  selected: index === 0,
}));
Object.assign(environmentVariable, {
  current: environmentOptions[0],
  options: environmentOptions,
  query: environments.map(({ name, value }) => `${name} : ${value}`).join(','),
});

const prometheus = { type: 'prometheus', uid: 'grafanacloud-prom' };
const loki = { type: 'loki', uid: 'grafanacloud-logs' };
const serviceSelector = (environment) => `service_name="gymtrack-api",deployment_environment_name="${environment}"`;
const dashboardSelector = serviceSelector('$environment');
dashboard.spec.description = 'Gymtrack DEV and PROD operations. API data comes from Grafana OTLP. External checks and database capacity need their own verified data sources.';

const panels = dashboard.spec.panels;
const throughput = panels.find(({ id }) => id === 5);
const connections = panels.find(({ id }) => id === 4);
connections.title = 'Supabase project metrics';
connections.description = 'Open the project dashboard for database and pooler metrics. The feed is verified for DEV.';
connections.options.content = '[Supabase Project dashboard](/d/d402d94e-da48-48e4-ac52-53026b96a000)\n\nDEV feed verified. PROD still needs a project-scoped integration.';
const additions = [
  {
    id: 11,
    title: 'API 5xx responses by route',
    description: 'Estimated server error counts per bounded route over the last 15 minutes. Missing series can mean no errors or no telemetry. Check metric freshness above.',
    expr: `sum by (http_route) (increase(http_server_request_duration_seconds_count{${dashboardSelector},http_response_status_class="5xx"}[15m]))`,
    legendFormat: '{{http_route}}',
    unit: 'short',
  },
  {
    id: 12,
    title: 'Database transaction outcomes',
    description: 'Estimated counts of application database transactions by operation and outcome over the last 15 minutes.',
    expr: `sum by (db_operation_name, gymtrack_db_outcome) (increase(gymtrack_db_transaction_duration_seconds_count{${dashboardSelector}}[15m]))`,
    legendFormat: '{{db_operation_name}} ({{gymtrack_db_outcome}})',
    unit: 'short',
  },
  {
    id: 13,
    title: 'External check success by probe',
    description: 'Percentage of scheduled synthetic runs that passed per check and probe in the last 15 minutes. This panel needs scheduled checks and ingestion.',
    expr: '100 * avg_over_time(probe_success{job=~"gymtrack-${environment}-.*"}[15m])',
    legendFormat: '{{job}} ({{probe}})',
    unit: 'percent',
  },
];
for (const [index, { id, title, description, expr, legendFormat, unit }] of additions.entries()) {
  const panel = {
    ...throughput,
    id,
    title,
    description,
    gridPos: { x: (index % 2) * 12, y: 29 + Math.floor(index / 2) * 8, h: 8, w: 12 },
    fieldConfig: { defaults: { noValue: 'No data', unit }, overrides: [] },
    targets: [{ ...throughput.targets[0], expr, legendFormat }],
  };
  const priorIndex = panels.findIndex((existing) => existing.id === id);
  if (priorIndex === -1) panels.push(panel);
  else panels[priorIndex] = panel;
}

function alertRule({ name, value, receiver }, { key, title, expression, threshold, summary, panelId, datasource = prometheus }) {
  const env = name.toLowerCase();
  return {
    apiVersion: 'rules.alerting.grafana.app/v1beta1',
    kind: 'AlertRule',
    metadata: {
      name: `gymtrack-${env}-${key}`,
      namespace: dashboard.metadata.namespace,
      annotations: { 'grafana.app/folder': 'eg59xlhm0ydc0e' },
    },
    spec: {
      title: `Gymtrack ${name} - ${title}`,
      annotations: { summary, __dashboardUid__: dashboard.metadata.name, __panelId__: String(panelId) },
      labels: { env: value, service_name: 'gymtrack-api', severity: 'warning' },
      expressions: {
        A: {
          datasourceUID: datasource.uid,
          model: {
            datasource,
            editorMode: 'code',
            expr: expression,
            refId: 'A',
            ...(datasource === loki ? { queryType: 'instant' } : { instant: true, range: false }),
          },
          relativeTimeRange: { from: '10m', to: '0s' },
        },
        C: {
          model: {
            conditions: [{
              evaluator: { params: [threshold], type: 'gt' },
              operator: { type: 'and' },
              query: { params: ['C'] },
              reducer: { params: [], type: 'last' },
              type: 'query',
            }],
            datasource: { type: '__expr__', uid: '__expr__' },
            expression: 'A',
            refId: 'C',
            type: 'threshold',
          },
          queryType: 'expression',
          source: true,
        },
      },
      for: '5m',
      trigger: { interval: '1m' },
      execErrState: 'Error',
      noDataState: 'Ok',
      ...(receiver ? { notificationSettings: { receiver, type: 'SimplifiedRouting' } } : {}),
    },
  };
}

function apiRules(environment) {
  const completed = `{${serviceSelector(environment.value)}} |= \`"event":"http.server.request.completed"\``;
  const total = `sum(count_over_time(${completed}[10m]))`;
  const errors = `sum(count_over_time(${completed} |= \`"status_class":"5xx"\`[10m]))`;
  const latency = `quantile_over_time(0.95, ${completed} | json duration_seconds="duration_seconds" | unwrap duration_seconds | __error__="" [10m]) by ()`;
  return [
    alertRule(environment, {
      key: 'api-5xx',
      title: 'API server error rate above 5%',
      expression: `(100 * (${errors} or vector(0))) / (${total} >= 20)`,
      datasource: loki,
      threshold: 5,
      panelId: 6,
      summary: 'More than 5% of completed API requests returned 5xx for 5 minutes, with at least 20 completed requests per 10-minute window.',
    }),
    alertRule(environment, {
      key: 'api-latency',
      title: 'API p95 latency above 1 second',
      expression: `${latency} and on() (${total} >= 20)`,
      datasource: loki,
      threshold: 1,
      panelId: 7,
      summary: 'API p95 exceeded 1 second for 5 minutes, with at least 20 completed requests per 10-minute window.',
    }),
  ];
}

function syntheticRules(environment) {
  const jobs = targets(environment.value).map(({ name }) => `gymtrack-${environment.value}-${name}`);
  const recent = `max_over_time(probe_success{job=~"${jobs.join('|')}"}[15m])`;
  const failing = `sum by (job) (max by (job, probe) (${recent}) == bool 0) >= 2`;
  const noSuccess = `(1 - max by (job) (${recent}))`;
  const missing = jobs.map((job) => `absent_over_time(probe_success{job="${job}"}[20m])`);
  const members = `probe_success{job="gymtrack-${environment.value}-members"}`;
  return [
    alertRule(environment, {
      key: 'synthetic',
      title: 'External health or auth check failing',
      expression: [failing, noSuccess, ...missing].join(' or '),
      threshold: 0,
      panelId: 13,
      summary: 'At least two probes failed every run, or no reporting probe passed a run, in the last 15 minutes. Also fires when a scheduled check has stopped reporting for 20 minutes.',
    }),
    alertRule(environment, {
      key: 'members',
      title: 'Browser sign-in or Members check failing',
      expression: `(1 - max by (job) (max_over_time(${members}[25m]))) or absent_over_time(${members}[30m])`,
      threshold: 0,
      panelId: 13,
      summary: 'No browser check passed in the last 25 minutes, or the scheduled check has stopped reporting for 30 minutes.',
    }),
  ];
}

const rulesPath = join(output, 'rules');
const syntheticRulesPath = join(output, 'synthetic-rules');
mkdirSync(rulesPath, { recursive: true });
mkdirSync(syntheticRulesPath, { recursive: true });
const writeJson = (file, resource) => writeFileSync(file, `${JSON.stringify(resource, null, 2)}\n`);
writeJson(join(output, 'dashboard.json'), dashboard);
for (const rule of environments.flatMap(apiRules)) {
  writeJson(join(rulesPath, `${rule.metadata.name}.json`), rule);
}
for (const rule of environments.flatMap(syntheticRules)) {
  writeJson(join(syntheticRulesPath, `${rule.metadata.name}.json`), rule);
}

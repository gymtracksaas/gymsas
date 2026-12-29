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
  { name: 'DEV', value: 'development', databaseRef: 'hlycqcypnlycidpgkkyb', receiver: 'gymtrack-dev-email' },
  { name: 'PROD', value: 'production', databaseRef: 'jxjdgoleefgdqlfpjsji' },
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
const completionEvents = (environment) => `{${serviceSelector(environment)}} |= \`"event":"http.server.request.completed"\``;
const responseEvents = (environment) => `${completionEvents(environment)} != \`"status_class":"aborted"\` != \`"status_class":"unknown"\``;
const excludedApplicationRoutes = [
  '/health',
  '/health/',
  '/health/database',
  '/health/database/',
  '/v1/health',
  '/v1/health/',
  '/v1/health/database',
  '/v1/health/database/',
  'unmatched',
];
const excludedProbeSelectors = '!= `"probe":"auth-api"`';
const excludedRouteSelectors = excludedApplicationRoutes.map((route) => `!= \`"route":"${route}"\``).join(' ');
const applicationEvents = (events) => `${events} ${excludedRouteSelectors} ${excludedProbeSelectors}`;
const applicationExclusions = 'health probes, unmatched routes and the synthetic auth probe';
const allCompleted = completionEvents('$environment');
const completed = applicationEvents(allCompleted);
const responses = applicationEvents(responseEvents('$environment'));
const applicationCompleted = completed;
const applicationResponses = responses;
const errors = `${completed} |= \`"status_class":"5xx"\``;
const durations = `${responses} | json duration_seconds="duration_seconds" | unwrap duration_seconds | __error__=""`;
const routeEvents = `${completed} | json route="route" | __error__="" | route!=""`;
const routeResponses = `${responses} | json route="route" | __error__="" | route!=""`;
const routeDurations = `${responses} | json route="route", duration_seconds="duration_seconds" | route!="" | unwrap duration_seconds | __error__=""`;
const repeatedDatabaseWork = `${completed} | json route="route", method="method", db_repeated_transactions="db_repeated_transactions" | route!="" | db_repeated_transactions > 0 | __error__=""`;
const routeField = (field) => `${completed} | json route="route", ${field}="${field}" | route!="" | unwrap ${field} | __error__=""`;
const firstRequests = `${allCompleted} |= \`"instance_first_request":true\``;
const browserJob = '{job="gymtrack-${environment}-members"}';
const percentiles = [0.5, 0.95];
const lokiTarget = (expr, queryType, refId = 'A', legendFormat) => ({
  datasource: loki, editorMode: 'code', expr, queryType, refId, legendFormat,
});
const errorPercentage = (window) =>
  `(100 * (sum(count_over_time(${errors}[${window}])) or vector(0))) / sum(count_over_time(${responses}[${window}]))`;
dashboard.spec.description = 'Gymtrack DEV and PROD operations. Compare request latency and volume, find slow requests and repeated database work, and see how long the synthetic Members journey takes.';

const panels = dashboard.spec.panels;
const throughput = panels.find(({ id }) => id === 5);
const prometheusRange = { datasource: prometheus, editorMode: 'code', format: 'time_series', instant: false, range: true, refId: 'A' };
const updateApiPanel = (id, description, targets) => {
  Object.assign(panels.find((panel) => panel.id === id), { datasource: loki, description, targets });
};
updateApiPanel(1, 'Share of completed application requests that returned a response other than 5xx in the selected range, excluding health probes, unmatched routes and the synthetic auth probe.', [
  lokiTarget(`100 - (${errorPercentage('$__range')})`, 'instant'),
]);
updateApiPanel(5, 'Observed application request completions and connection closes per second by response class over a rolling five-minute window, excluding health probes, unmatched routes and the synthetic auth probe.', [
  lokiTarget(`sum by (status_class) (rate(${applicationCompleted} | json status_class="status_class" | __error__="" | status_class!=""[5m]))`, 'range'),
]);
updateApiPanel(6, 'Share of completed application requests that returned 5xx over a rolling five-minute window, excluding health probes, unmatched routes and the synthetic auth probe.', [
  lokiTarget(errorPercentage('5m'), 'range', 'A', '5xx'),
]);
updateApiPanel(7, 'p50 is the median. p95 is the time within which 95% of application requests completed. Each point uses completed application requests from the prior five minutes, excluding health probes, unmatched routes and the synthetic auth probe.', percentiles.map((quantile, index) =>
  lokiTarget(`quantile_over_time(${quantile}, ${durations}[5m]) by ()`, 'range', index === 0 ? 'A' : 'B', `p${quantile * 100}`),
));
updateApiPanel(9, 'p95 over the selected range, ranked for routes with at least five completed requests.', [
  lokiTarget(`topk(10, (quantile_over_time(0.95, ${routeDurations}[$__range]) by (route)) and on (route) (sum by (route) (count_over_time(${routeResponses}[$__range])) >= 5))`, 'instant'),
]);
const rankingOptions = {
  orientation: 'horizontal',
  displayMode: 'basic',
  reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
  showUnfilled: false,
};
const slowestRoutes = panels.find(({ id }) => id === 9);
Object.assign(slowestRoutes, { type: 'bargauge', options: rankingOptions });

const connections = panels.find(({ id }) => id === 4);
const databaseLatency = panels.find(({ id }) => id === 8);
databaseLatency.title = 'DB transaction latency p50 & p95';
databaseLatency.description = 'Application-side transaction latency by operation and outcome, including pool acquisition and transaction overhead. Each reporting instance needs at least two histogram samples in a window.';
databaseLatency.targets = percentiles.map((quantile, index) => ({
  ...prometheusRange,
  refId: index === 0 ? 'A' : 'B',
  expr: `histogram_quantile(${quantile}, sum by (le, db_operation_name, gymtrack_db_outcome) (rate(gymtrack_db_transaction_duration_seconds_bucket{${dashboardSelector}}[5m])))`,
  legendFormat: `p${quantile * 100} {{db_operation_name}} ({{gymtrack_db_outcome}})`,
}));
connections.title = 'Supabase project metrics';
connections.description = 'Open the project dashboard for database and pooler metrics. Both environments have a project-scoped feed.';
connections.options.content = '[Supabase Project dashboard](/d/d402d94e-da48-48e4-ac52-53026b96a000)\n\nDEV and PROD feeds verified. The Database host pressure panel shows memory, swap and connections for the selected environment.';
const additions = [
  {
    id: 11,
    title: 'API 5xx responses by route',
    description: 'Completed application 5xx responses by route over a rolling 15-minute window, excluding health probes, unmatched routes and the synthetic auth probe. An empty chart can mean no errors or no telemetry.',
    expr: `sum by (route) (count_over_time(${errors} | json route="route" | __error__="" | route!=""[15m]))`,
    datasource: loki,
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
  {
    id: 17,
    title: 'Sign-in and Members journey duration',
    description: 'Elapsed time of a passing synthetic browser run, including sign-in and waiting for Members to be usable. Requires a scheduled Members browser check.',
    expr: `probe_duration_seconds${browserJob} and on (job, probe, config_version) (probe_success${browserJob} == 1)`,
    legendFormat: '{{probe}}',
    unit: 's',
  },
];
for (const [index, { id, title, description, expr, legendFormat, unit, datasource = prometheus }] of additions.entries()) {
  const panel = {
    ...throughput,
    id,
    title,
    description,
    datasource,
    gridPos: { x: (index % 2) * 12, y: 29 + Math.floor(index / 2) * 8, h: 8, w: 12 },
    fieldConfig: { defaults: { noValue: 'No data', unit }, overrides: [] },
    targets: [datasource === loki ? lokiTarget(expr, 'range') : { ...prometheusRange, expr, legendFormat }],
  };
  const priorIndex = panels.findIndex((existing) => existing.id === id);
  if (priorIndex === -1) panels.push(panel);
  else panels[priorIndex] = panel;
}

const performancePanels = [
  {
    id: 14,
    title: 'Most called API routes',
    description: 'Completed application requests by route over the selected time range, excluding health probes, unmatched routes and the synthetic auth probe. Use volume with latency to choose what to investigate first.',
    expr: `topk(10, sum by (route) (count_over_time(${routeEvents}[$__range])))`,
    unit: 'short',
  },
  {
    id: 15,
    title: 'API time spent by route',
    description: 'Total elapsed application response time by route over the selected range, excluding health probes, unmatched routes and the synthetic auth probe. High values can come from slow calls, frequent calls, or both.',
    expr: `topk(10, sum by (route) (sum_over_time(${routeDurations}[$__range])))`,
    unit: 's',
  },
  {
    id: 16,
    title: 'Requests with repeated DB operations',
    description: 'Counts application requests that entered the same observed database transaction type more than once, excluding health probes, unmatched routes and the synthetic auth probe. The repetition is a candidate for investigation and can be intentional.',
    expr: `topk(10, sum by (route, method) (count_over_time(${repeatedDatabaseWork}[$__range])))`,
    unit: 'short',
  },
  {
    id: 18,
    title: 'Slow completed API requests',
    description: 'Individual application requests taking at least one second, including successful ones and excluding health probes, unmatched routes and the synthetic auth probe. Expand an event for transaction counts and copy a sampled trace ID to Tempo Explore.',
    expr: `${completed} | json duration_seconds="duration_seconds" | duration_seconds >= 1 | __error__=""`,
    type: 'logs',
  },
  {
    id: 19,
    title: 'SQL statements per request p95 by route',
    description: 'p95 of application SQL statements per completed application request over the selected range, excluding health probes, unmatched routes, the synthetic auth probe, transaction control and savepoints. Compare with transaction counts to find redundant exchanges.',
    expr: `topk(10, quantile_over_time(0.95, ${routeField('db_statements')}[$__range]) by (route))`,
    unit: 'short',
  },
  {
    id: 20,
    title: 'DB read admission p95 by route',
    description: 'p95 milliseconds per completed application request spent waiting for a bounded read-admission permit only: the queue wait before the transaction starts. This excludes health probes, unmatched routes, the synthetic auth probe, pool checkout, BEGIN and SQL. An expired or rejected queue entry contributes its real wait and increments the rejection counter, so failures no longer look free.',
    expr: `topk(10, quantile_over_time(0.95, ${routeField('db_admission_ms')}[$__range]) by (route))`,
    unit: 'ms',
  },
  {
    id: 21,
    title: 'DB acquisition p95 by route',
    description: 'p95 milliseconds per completed application request from call start to the transaction callback: admission queue wait plus pool checkout plus BEGIN. This excludes health probes, unmatched routes and the synthetic auth probe. It already contains the admission panel, so never add the two. On a failed attempt it is the elapsed time to that failure.',
    expr: `topk(10, quantile_over_time(0.95, ${routeField('db_acquire_ms')}[$__range]) by (route))`,
    unit: 'ms',
  },
  {
    id: 22,
    title: 'Requests with a rejected read admission',
    description: 'Completed application requests whose read admission never produced a transaction, for example a full queue, an acquisition deadline or an abort, excluding health probes, unmatched routes and the synthetic auth probe. Distinct from a transaction that acquired a connection and then failed.',
    expr: `topk(10, sum by (route) (count_over_time(${completed} | json route="route", db_admission_rejections="db_admission_rejections" | route!="" | db_admission_rejections > 0 | __error__="" [$__range])))`,
    unit: 'short',
  },
  {
    id: 23,
    title: 'DB TCP connect p95 by route',
    description: 'p95 milliseconds per completed application request spent opening TCP sockets during database checkout, excluding health probes, unmatched routes and the synthetic auth probe. Excludes TLS and PostgreSQL authentication.',
    expr: `topk(10, quantile_over_time(0.95, ${routeField('db_connect_ms')}[$__range]) by (route))`,
    unit: 'ms',
  },
  {
    id: 24,
    title: 'DB newly opened connections by route',
    description: 'TCP connections observed during transaction checkout, before TLS and database authentication.',
    expr: `topk(10, sum by (route) (sum_over_time(${routeField('db_connections_opened')}[$__range])))`,
    unit: 'short',
  },
];
for (const [index, { id, title, description, expr, unit, type = 'bargauge' }] of performancePanels.entries()) {
  const template = type === 'logs' ? panels.find((panel) => panel.id === 10) : slowestRoutes;
  const panel = {
    ...template,
    id,
    title,
    description,
    datasource: loki,
    gridPos: { x: (index % 2) * 12, y: 45 + Math.floor(index / 2) * 8, h: 8, w: 12 },
    ...(unit ? { fieldConfig: { defaults: { noValue: 'No data', unit }, overrides: [] } } : {}),
    targets: [lokiTarget(expr, type === 'logs' ? 'range' : 'instant')],
  };
  const priorIndex = panels.findIndex((existing) => existing.id === id);
  if (priorIndex === -1) panels.push(panel);
  else panels[priorIndex] = panel;
}

const hostMetric = (expr) => {
  const labelled = environments.reduce(
    (inner, { value, databaseRef }) => `label_replace(${inner}, "environment", "${value}", "supabase_project_ref", "${databaseRef}")`,
    `max by (supabase_project_ref) (${expr})`,
  );
  return `${labelled} and on (environment) label_replace(vector(1), "environment", "$environment", "", "")`;
};
const databaseHostSelector = `supabase_project_ref=~"${environments.map(({ databaseRef }) => databaseRef).join('|')}"`;
const hostSeries = [
  { refId: 'A', legendFormat: 'Memory available', unit: 'bytes', expr: `node_memory_MemAvailable_bytes{${databaseHostSelector}}` },
  {
    refId: 'B',
    legendFormat: 'Swap used',
    unit: 'bytes',
    expr: `node_memory_SwapTotal_bytes{${databaseHostSelector}} - node_memory_SwapFree_bytes{${databaseHostSelector}}`,
  },
  { refId: 'C', legendFormat: 'Swap-in pages/s', unit: 'short', expr: `rate(node_vmstat_pswpin{${databaseHostSelector}}[5m])` },
  { refId: 'D', legendFormat: 'Database connections', unit: 'short', expr: `pg_stat_database_num_backends{${databaseHostSelector}}` },
];
const hostPanels = [
  {
    id: 29,
    title: 'Database host pressure',
    description: 'Available memory and used swap (left axis), swap-in pages per second and open database connections (right axis) for the selected environment. The swap pressure alert opens this panel.',
    datasource: prometheus,
    fieldConfig: {
      defaults: { noValue: 'No data', unit: 'bytes', min: 0 },
      overrides: hostSeries.filter(({ unit }) => unit !== 'bytes').map(({ legendFormat, unit }) => ({
        matcher: { id: 'byName', options: legendFormat },
        properties: [{ id: 'unit', value: unit }, { id: 'custom.axisPlacement', value: 'right' }],
      })),
    },
    targets: hostSeries.map(({ refId, legendFormat, expr }) => ({ ...prometheusRange, refId, legendFormat, expr: hostMetric(expr) })),
  },
  {
    id: 30,
    title: 'API cold starts and startup time',
    description: 'First requests served by a new API instance (right axis) and the p50 and p95 process startup time of those instances (left axis), over rolling 15-minute windows. Needs a release that reports instance_first_request.',
    datasource: loki,
    fieldConfig: {
      defaults: { noValue: 'No data', unit: 'ms', min: 0 },
      overrides: [{
        matcher: { id: 'byName', options: 'Cold starts' },
        properties: [{ id: 'unit', value: 'short' }, { id: 'custom.axisPlacement', value: 'right' }],
      }],
    },
    targets: [
      lokiTarget(`sum(count_over_time(${firstRequests} [15m]))`, 'range', 'A', 'Cold starts'),
      ...percentiles.map((quantile, index) => lokiTarget(
        `quantile_over_time(${quantile}, ${firstRequests} | json instance_startup_ms="instance_startup_ms" | unwrap instance_startup_ms | __error__="" [15m]) by ()`,
        'range', index === 0 ? 'B' : 'C', `Startup p${quantile * 100}`,
      )),
    ],
  },
];
for (const [index, definition] of hostPanels.entries()) {
  const panel = { ...throughput, ...definition, gridPos: { x: index * 12, y: 101, h: 8, w: 12 } };
  const priorIndex = panels.findIndex((existing) => existing.id === definition.id);
  if (priorIndex === -1) panels.push(panel);
  else panels[priorIndex] = panel;
}

const authFailureEvents = `${responses} | json auth_failure="auth_failure" | auth_failure!="" | __error__=""`;
const dependencyFailures = 'jwks_unavailable|verification_unavailable|credential_gate_unavailable|read_deadline_exceeded|read_timeout';
const authenticationRejections = 'missing_bearer|malformed_bearer|invalid_token|expired_token';
const authorizationDenials = 'credential_gate_denied|organization_denied|permission_denied|site_denied|platform_admin_denied';
const authFailuresMatching = (events, categories) => `${events} | json auth_failure="auth_failure" | auth_failure=~"${categories}" | __error__=""`;
const authPanels = [
  {
    id: 25,
    title: 'Auth failures & authorization denials by category',
    description: 'Completed API responses classified by auth_failure category over a rolling five-minute window for the selected environment. Excludes health probes, unmatched routes and the synthetic auth probe.',
    targets: [
      lokiTarget(`sum by (auth_failure) (count_over_time(${authFailureEvents}[5m]))`, 'range', 'A', '{{auth_failure}}'),
    ],
    unit: 'short',
    type: 'timeseries',
  },
  {
    id: 26,
    title: 'Auth dependency outages vs client denials',
    description: 'Separates operational auth and credential dependency failures from authentication failures and expected authorization denials. Excludes health probes, unmatched routes and the synthetic auth probe.',
    targets: [
      lokiTarget(
        `sum(count_over_time(${authFailuresMatching(responses, dependencyFailures)} [5m]))`,
        'range',
        'A',
        'auth_dependency_outage',
      ),
      lokiTarget(
        `sum(count_over_time(${authFailuresMatching(responses, authenticationRejections)} [5m]))`,
        'range',
        'B',
        'authentication_failure',
      ),
      lokiTarget(
        `sum(count_over_time(${authFailuresMatching(responses, authorizationDenials)} [5m]))`,
        'range',
        'C',
        'authorization_denial',
      ),
    ],
    unit: 'short',
    type: 'timeseries',
  },
  {
    id: 27,
    title: 'Top routes with auth rejections by release',
    description: 'Completed requests with an auth_failure category over the selected range, grouped by category, bounded route template, and release SHA. Excludes health probes, unmatched routes and the synthetic auth probe.',
    targets: [
      lokiTarget(
        `topk(10, sum by (auth_failure, route, release) (count_over_time(${responses} | json auth_failure="auth_failure", route="route", release="release" | auth_failure!="" | route!="" | __error__="" [$__range])))`,
        'instant',
      ),
    ],
    unit: 'short',
    type: 'bargauge',
  },
  {
    id: 28,
    title: 'Recent auth & authorization failure events',
    description: 'Sanitized completion events with an auth_failure category, HTTP status, bounded route template, release SHA, and sampled trace ID. Excludes health probes, unmatched routes and the synthetic auth probe.',
    targets: [
      lokiTarget(
        `${responses} | json auth_failure="auth_failure", status="status", route="route", release="release" | auth_failure!="" | __error__=""`,
        'range',
      ),
    ],
    type: 'logs',
  },
];
for (const [index, { id, title, description, targets: panelTargets, unit, type }] of authPanels.entries()) {
  const template = type === 'logs'
    ? panels.find((panel) => panel.id === 10)
    : type === 'timeseries'
      ? throughput
      : slowestRoutes;
  const panel = {
    ...template,
    id,
    title,
    description,
    datasource: loki,
    gridPos: { x: (index % 2) * 12, y: 85 + Math.floor(index / 2) * 8, h: 8, w: 12 },
    ...(unit ? { fieldConfig: { defaults: { noValue: 'No data', unit }, overrides: [] } } : {}),
    targets: panelTargets,
  };
  const priorIndex = panels.findIndex((existing) => existing.id === id);
  if (priorIndex === -1) panels.push(panel);
  else panels[priorIndex] = panel;
}

const applicationPanels = [
  {
    id: 31,
    title: 'Application requests by caller',
    description: 'Completed application requests grouped by the signed web read or action caller template, such as web.members, web.members.register, web.deadlines.renew, web.payments.collect or web.staff.create. Health probes, unmatched routes, the synthetic auth probe and unattributed requests are absent. Requires GYMTRACK_TRACE_SIGNING_KEY on both web and API.',
    expr: `topk(10, sum by (caller) (count_over_time(${applicationCompleted} | json caller="caller" | caller!="" [$__range])))`,
    unit: 'short',
    type: 'bargauge',
  },
  {
    id: 32,
    title: 'Trace coverage of application requests (%)',
    description: 'Share of completed application requests whose completion event includes a sampled trace ID over the selected range, excluding health probes, unmatched routes and the synthetic auth probe. Zero percent means requests exist but none carry a sampled trace ID; No application requests means the denominator is empty.',
    expr: `(100 * (sum(count_over_time(${applicationCompleted} | json sampled_trace="trace_id" | sampled_trace!="" [$__range])) or vector(0))) / sum(count_over_time(${applicationCompleted} [$__range]))`,
    unit: 'percent',
    type: 'stat',
  },
  {
    id: 33,
    title: 'Application requests by route',
    description: 'Completed application requests by route over the selected range, excluding health probes, unmatched routes and the synthetic auth probe. Use with API p95 by release to spot volume and regressions together.',
    expr: `topk(10, sum by (route) (count_over_time(${applicationCompleted} | json route="route" | __error__="" | route!="" [$__range])))`,
    unit: 'short',
    type: 'bargauge',
  },
  {
    id: 34,
    title: 'Application p95 latency by release',
    description: 'p95 response duration of completed application responses grouped by release SHA over the selected range, excluding health probes, unmatched routes and the synthetic auth probe. Useful for comparing a deployment with its predecessor.',
    expr: `topk(10, (quantile_over_time(0.95, ${applicationResponses} | json route="route", release="release", duration_seconds="duration_seconds" | route!="" | __error__="" | unwrap duration_seconds | __error__="" [$__range]) by (release)))`,
    unit: 's',
    type: 'bargauge',
  },
  {
    id: 35,
    title: 'Application throughput by status class',
    description: 'Completed application requests per second by response status class over a rolling five-minute window, excluding health probes, unmatched routes and the synthetic auth probe.',
    expr: `sum by (status_class) (rate(${applicationCompleted} | json status_class="status_class" | __error__="" | status_class!="" [5m]))`,
    unit: 'short',
    type: 'timeseries',
  },
];
for (const [index, { id, title, description, expr, unit, type }] of applicationPanels.entries()) {
  const template = type === 'stat'
    ? panels.find((panel) => panel.id === 1)
    : type === 'timeseries'
      ? panels.find((panel) => panel.id === 5)
      : slowestRoutes;
  const panel = {
    ...template,
    id,
    type,
    title,
    description,
    datasource: loki,
    gridPos: { x: (index % 2) * 12, y: 109 + Math.floor(index / 2) * 8, h: 8, w: 12 },
    fieldConfig: {
      defaults: {
        noValue: type === 'stat' ? 'No application requests' : 'No data',
        unit,
        ...(type === 'stat' ? {
          thresholds: {
            mode: 'absolute',
            steps: [{ color: 'red' }, { color: 'yellow', value: 50 }, { color: 'green', value: 90 }],
          },
        } : {}),
      },
      overrides: [],
    },
    targets: [lokiTarget(expr, type === 'timeseries' ? 'range' : 'instant')],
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

const swapInLimit = 200;
const majorFaultLimit = 500;

function apiRules(environment) {
  const hostPressure = (metric, signal, limit) =>
    `label_replace(rate(${metric}{supabase_project_ref="${environment.databaseRef}"}[5m]) / ${limit}, "signal", "${signal}", "", "")`;
  const completed = applicationEvents(responseEvents(environment.value));
  const total = `sum(count_over_time(${completed}[10m]))`;
  const errors = `sum(count_over_time(${completed} |= \`"status_class":"5xx"\`[10m]))`;
  const latency = `quantile_over_time(0.95, ${completed} | json duration_seconds="duration_seconds" | unwrap duration_seconds | __error__="" [10m]) by ()`;
  const authOutages = `sum(count_over_time(${authFailuresMatching(completed, dependencyFailures)} [10m]))`;
  const authDenials = `sum(count_over_time(${authFailuresMatching(completed, `${authenticationRejections}|${authorizationDenials}`)} [10m]))`;
  return [
    alertRule(environment, {
      key: 'api-5xx',
      title: 'API server error rate above 5%',
      expression: `(100 * (${errors} or vector(0))) / (${total} >= 20)`,
      datasource: loki,
      threshold: 5,
      panelId: 6,
      summary: `More than 5% of completed application API requests returned 5xx for 5 minutes, with at least 20 completed application requests per 10-minute window. Excludes ${applicationExclusions}.`,
    }),
    alertRule(environment, {
      key: 'api-5xx-low-volume',
      title: 'API server error in low traffic',
      expression: `(${errors}) and on() (${total} < 20)`,
      datasource: loki,
      threshold: 0,
      panelId: 11,
      summary: `At least 1 completed application API request returned 5xx in 10 minutes for 5 minutes, only when fewer than 20 completed application requests are in the 10-minute window. Low-traffic companion to api-5xx. Excludes ${applicationExclusions}.`,
    }),
    alertRule(environment, {
      key: 'api-latency',
      title: 'API p95 latency above 1 second',
      expression: `${latency} and on() (${total} >= 20)`,
      datasource: loki,
      threshold: 1,
      panelId: 7,
      summary: `Application API p95 exceeded 1 second for 5 minutes, with at least 20 completed application requests per 10-minute window. Excludes ${applicationExclusions}.`,
    }),
    alertRule(environment, {
      key: 'api-latency-low-volume',
      title: 'API p95 latency above 1 second in low traffic',
      expression: `${latency} and on() (${total} < 20)`,
      datasource: loki,
      threshold: 1,
      panelId: 7,
      summary: `Application API p95 exceeded 1 second over 10 minutes for 5 minutes, only when fewer than 20 completed application requests are in the 10-minute window; one slow request in the window is enough. Low-traffic companion to api-latency. Excludes ${applicationExclusions}.`,
    }),
    alertRule(environment, {
      key: 'auth-dependency-outage',
      title: 'Auth provider or credential gate outage',
      expression: authOutages,
      datasource: loki,
      threshold: 2,
      panelId: 26,
      summary: `At least 3 operational auth/credential dependency failures (${dependencyFailures.replaceAll('|', ', ')}) in 10 minutes for 5 minutes among application requests. Excludes ordinary 401/403 denials, ${applicationExclusions}. Runbook: docs/observability/runtime-monitoring.md#diagnose-api-authentication-failures`,
    }),
    alertRule(environment, {
      key: 'auth-rejection-spike',
      title: 'Elevated API auth or authorization rejection rate',
      expression: `(100 * (${authDenials} or vector(0))) / (${total} >= 20)`,
      datasource: loki,
      threshold: 25,
      panelId: 25,
      summary: `More than 25% of completed application API requests were rejected for authentication or authorization failures (including missing/malformed bearer, invalid or expired tokens and authorization denials; ${applicationExclusions} are excluded) for 5 minutes, with at least 20 completed application requests per 10-minute window. Runbook: docs/observability/runtime-monitoring.md#diagnose-api-authentication-failures`,
    }),
    alertRule(environment, {
      key: 'db-swap-pressure',
      title: 'Database host swap-in or major fault pressure',
      expression: `max(${hostPressure('node_vmstat_pswpin', 'swap', swapInLimit)} or ${hostPressure('node_vmstat_pgmajfault', 'fault', majorFaultLimit)})`,
      datasource: prometheus,
      threshold: 1,
      panelId: 29,
      summary: `Database host swap-in exceeded ${swapInLimit} pages/s or major page faults exceeded ${majorFaultLimit}/s for 5 minutes. The value is the ratio to the exceeded limit. Correlate with memory available, I/O wait, active backends and API p95 tails.`,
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

export const spikeScenarios = [
  'cold-single-request',
  'warm-sequential',
  'concurrent',
  'multiple-instances',
  'idle-resume',
  'redeployment',
  'export-timeout',
  'invalid-credentials',
  'export-rejection',
  'controlled-5xx',
  'missing-telemetry',
];

const requestSelector =
  'service_name="gymtrack-api",deployment_environment_name="development"';

export function promqlQueries({
  window = '5m',
  instance,
  route = '/health',
  method = 'GET',
  statusClass = '2xx',
  writerLabel = 'service_instance_id',
} = {}) {
  const queries = [
    {
      id: 'request-count-histogram',
      purpose: 'Count completed requests from the duration histogram count.',
      query: `sum(increase(http_server_request_duration_seconds_count{${requestSelector}}[${window}]))`,
    },
    {
      id: 'request-count-counter',
      purpose: 'Count completed requests from the explicit spike counter.',
      query: `sum(increase(gymtrack_http_server_request_count_total{${requestSelector}}[${window}]))`,
    },
    {
      id: 'request-presence',
      purpose: 'Prove the series exists instead of reading absence as zero traffic.',
      query: `count(count_over_time(http_server_request_duration_seconds_count{${requestSelector}}[${window}])) > 0`,
    },
    {
      id: 'request-absence',
      purpose: 'Detect missing telemetry for the expected series.',
      query: `absent_over_time(http_server_request_duration_seconds_count{${requestSelector}}[${window}])`,
    },
    {
      id: 'p95-duration',
      purpose: 'P95 server-side duration from the seven-bucket histogram.',
      query: `histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{${requestSelector}}[${window}])))`,
    },
    {
      id: 'fivexx-ratio',
      purpose: 'Share of completed requests in the 5xx class.',
      query: `sum(increase(http_server_request_duration_seconds_count{${requestSelector},http_response_status_class="5xx"}[${window}])) / clamp_min(sum(increase(http_server_request_duration_seconds_count{${requestSelector}}[${window}])), 1)`,
    },
    {
      id: 'per-route-count',
      purpose: 'Per-route request totals from bounded route templates.',
      query: `sum by (http_route) (increase(http_server_request_duration_seconds_count{${requestSelector}}[${window}]))`,
    },
    {
      id: 'writer-identity',
      purpose: 'Inspect how many series/writers the receiver stores per request class.',
      query: `count by (instance, http_route) (http_server_request_duration_seconds_count{${requestSelector}})`,
    },
    {
      id: 'active-series',
      purpose: 'Estimate active series added by the request instruments.',
      query: `count({__name__=~"http_server_request_duration_seconds_.*|gymtrack_http_server_request_count_total",${requestSelector}})`,
    },
  ];

  if (instance) {
    const writerSelector = `${requestSelector},${writerLabel}="${instance}",http_route="${route}",http_request_method="${method}",http_response_status_class="${statusClass}"`;
    const series = `http_server_request_duration_seconds_count{${writerSelector}}`;
    queries.push(
      {
        id: 'cold-writer-identity',
        purpose: 'Confirm the independently verified writer identity is the only series used for the isolated acceptance calculation.',
        query: `${series}`,
      },
      {
        id: 'cold-writer-raw-samples',
        purpose: 'Return the actual histogram-count samples and their timestamps for that writer and request dimensions.',
        query: `${series}[${window}]`,
      },
      {
        id: 'cold-writer-last-value',
        purpose: 'Expose the last cumulative histogram-count value for that writer and request dimensions.',
        query: `last_over_time(${series}[${window}])`,
      },
      {
        id: 'cold-writer-increase',
        purpose: 'Operational increase for that writer and request dimensions. Calibrated acceptance is recorded separately after verifying zero or OTLP start-timestamp behavior.',
        query: `sum(increase(${series}[${window}]))`,
      },
      {
        id: 'cold-writer-presence',
        purpose: 'Prove the writer series exists instead of reading absence as zero traffic.',
        query: `count(count_over_time(${series}[${window}])) > 0`,
      },
      {
        id: 'cold-writer-absence',
        purpose: 'Detect missing telemetry for that writer and request dimensions.',
        query: `absent_over_time(${series}[${window}])`,
      },
    );
  } else {
    const discoverySelector = `${requestSelector},http_route="${route}",http_request_method="${method}",http_response_status_class="${statusClass}"`;
    const discoverySeries = `http_server_request_duration_seconds_count{${discoverySelector}}`;
    queries.push({
      id: 'cold-writer-discovery',
      purpose: 'Discovery range vector for the recorded window. Returns candidate writer labels with sample timestamps and values; verify the receiver writer label and correlate before using any writer-scoped query.',
      query: `${discoverySeries}[${window}]`,
    });
    queries.push({
      id: 'cold-writer-discovery-increase',
      purpose: 'Operational increase per candidate writer from the discovery range.',
      query: `sum by (${writerLabel}) (increase(${discoverySeries}[${window}]))`,
    });
  }

  return queries;
}

export function logqlQueries({ window = '5m', route } = {}) {
  const baseStream = `{service_name="gymtrack-api"} | json | event="http.request.completed"`;
  const routeFilter = route ? ` | route="${route}"` : '';
  const stream = `${baseStream}${routeFilter}`;
  const queries = [
    {
      id: 'completion-count',
      purpose: 'Count unsampled request-completion events (Option B RED).',
      query: `sum(count_over_time(${baseStream} [${window}]))`,
    },
    {
      id: 'completion-presence',
      purpose: 'Distinguish absent completion events from zero traffic.',
      query: `absent_over_time(${baseStream} [${window}])`,
    },
    {
      id: 'fivexx-ratio',
      purpose: 'Share of completion events classified as 5xx.',
      query: `sum(count_over_time(${baseStream} | status_class="5xx" [${window}])) / clamp_min(sum(count_over_time(${baseStream} [${window}])), 1)`,
    },
    {
      id: 'p95-duration',
      purpose: 'P95 latency from the numeric duration_ms field.',
      query: `quantile_over_time(0.95, ${baseStream} | unwrap duration_ms [${window}]) / 1000`,
    },
    {
      id: 'per-route-count',
      purpose: 'Per-route request totals from the bounded route attribute.',
      query: `sum by (route) (count_over_time(${baseStream} [${window}]))`,
    },
    {
      id: 'aborted-count',
      purpose: 'Aborted requests are classified separately from completed ones.',
      query: `sum(count_over_time(${baseStream} | outcome="aborted" [${window}]))`,
    },
  ];

  if (route) {
    queries.push(
      {
        id: 'isolated-event-count',
        purpose: 'Count the unsampled completion event for the isolated writer’s route.',
        query: `sum(count_over_time(${stream} [${window}]))`,
      },
      {
        id: 'isolated-event-presence',
        purpose: 'Prove the isolated completion event exists.',
        query: `count(count_over_time(${stream} [${window}])) > 0`,
      },
      {
        id: 'isolated-event-absence',
        purpose: 'Detect missing completion telemetry for the isolated route.',
        query: `absent_over_time(${stream} [${window}])`,
      },
    );
  }

  return queries;
}

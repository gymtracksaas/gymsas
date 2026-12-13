import { Counter } from 'k6/metrics';

export type LoadConfig = {
  baseUrl: string;
  ownerToken: string;
  managerToken: string;
  orgId: string;
  foreignOrgId: string;
  siteId: string;
  planId: string;
  cashPin: string;
};

export const paymentFailures = new Counter('gymtrack_payment_failures');
export const crossTenantLeaks = new Counter('gymtrack_cross_tenant_leaks');

function requiredEnv(name: string): string {
  const value = (__ENV[name] ?? '').trim();
  if (!value) {
    throw new Error(`Missing required k6 environment variable: ${name}`);
  }
  return value;
}

export function readLoadConfig(): LoadConfig {
  return {
    baseUrl: requiredEnv('GYMTRACK_LOAD_BASE_URL').replace(/\/+$/, ''),
    ownerToken: requiredEnv('GYMTRACK_LOAD_OWNER_TOKEN'),
    managerToken: (__ENV.GYMTRACK_LOAD_MANAGER_TOKEN ?? '').trim() || requiredEnv('GYMTRACK_LOAD_OWNER_TOKEN'),
    orgId: requiredEnv('GYMTRACK_LOAD_ORG_ID'),
    foreignOrgId: requiredEnv('GYMTRACK_LOAD_FOREIGN_ORG_ID'),
    siteId: requiredEnv('GYMTRACK_LOAD_SITE_ID'),
    planId: requiredEnv('GYMTRACK_LOAD_PLAN_ID'),
    cashPin: (__ENV.GYMTRACK_LOAD_CASH_PIN ?? '1234').trim() || '1234',
  };
}

export function headersFor(
  token: string,
  orgId?: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(orgId ? { 'x-organization-id': orgId } : {}),
    'Content-Type': 'application/json',
    ...extra,
  };
}

export const BASE_THRESHOLDS = {
  http_req_duration: ['p(95)<750', 'p(99)<1200'],
  'http_req_duration{route:me_context}': ['p(95)<300', 'p(99)<600'],
  'http_req_duration{route:dashboard_overview}': ['p(95)<1000', 'p(99)<1500'],
  'http_req_duration{route:members_list}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{route:members_search}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{route:memberships_list}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{route:membership_deadlines}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{route:payments_ledger}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{route:register_and_collect}': ['p(95)<500', 'p(99)<1000'],
  http_req_failed: [{ threshold: 'rate<0.01', abortOnFail: true, delayAbortEval: '15s' }],
  gymtrack_payment_failures: [{ threshold: 'count==0', abortOnFail: true }],
  gymtrack_cross_tenant_leaks: [{ threshold: 'count==0', abortOnFail: true }],
};

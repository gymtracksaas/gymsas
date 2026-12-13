import { check } from 'k6';
import http from 'k6/http';
import {
  crossTenantLeaks,
  headersFor,
  paymentFailures,
  type LoadConfig,
} from '../lib/config.ts';

const expectedDenial = http.expectedStatuses(403, 404);

export function runDashboard(cfg: LoadConfig): void {
  const contextRes = http.get(`${cfg.baseUrl}/v1/me/context`, {
    headers: headersFor(cfg.ownerToken),
    tags: { route: 'me_context' },
  });
  check(contextRes, {
    'context status 200': (r) => r.status === 200,
  });

  const overviewRes = http.get(`${cfg.baseUrl}/dashboard-overview`, {
    headers: headersFor(cfg.ownerToken, cfg.orgId),
    tags: { route: 'dashboard_overview' },
  });
  check(overviewRes, {
    'overview status 200': (r) => r.status === 200,
    'overview body non-empty': (r) => typeof r.body === 'string' && r.body.length > 0,
  });
}

export function runMembers(cfg: LoadConfig): void {
  const listRes = http.get(`${cfg.baseUrl}/members?limit=25`, {
    headers: headersFor(cfg.managerToken, cfg.orgId),
    tags: { route: 'members_list' },
  });
  check(listRes, {
    'members list status 200': (r) => r.status === 200,
  });

  const searchRes = http.get(`${cfg.baseUrl}/members?q=Load&limit=25`, {
    headers: headersFor(cfg.managerToken, cfg.orgId),
    tags: { route: 'members_search' },
  });
  check(searchRes, {
    'members search status 200': (r) => r.status === 200,
  });
}

export function runMembershipsAndDeadlines(cfg: LoadConfig): void {
  const membershipsRes = http.get(`${cfg.baseUrl}/memberships?limit=25`, {
    headers: headersFor(cfg.ownerToken, cfg.orgId),
    tags: { route: 'memberships_list' },
  });
  check(membershipsRes, {
    'memberships status 200': (r) => r.status === 200,
  });

  const deadlinesRes = http.get(`${cfg.baseUrl}/membership-deadlines`, {
    headers: headersFor(cfg.ownerToken, cfg.orgId),
    tags: { route: 'membership_deadlines' },
  });
  check(deadlinesRes, {
    'deadlines status 200': (r) => r.status === 200,
  });

  const ledgerRes = http.get(`${cfg.baseUrl}/payments?view=ledger&limit=25`, {
    headers: headersFor(cfg.ownerToken, cfg.orgId),
    tags: { route: 'payments_ledger' },
  });
  check(ledgerRes, {
    'ledger status 200': (r) => r.status === 200,
  });
}

export function runRegisterAndCollect(cfg: LoadConfig, vu: number, iter: number): void {
  const uniqueSuffix = `${vu}-${iter}-${Date.now()}`;
  const phoneDigits = String((vu * 100000 + iter) % 100000000).padStart(8, '0');
  const payload = JSON.stringify({
    siteId: cfg.siteId,
    firstName: 'Load',
    lastName: `Member${vu}x${iter}`,
    phone: `+2126${phoneDigits}`,
    planId: cfg.planId,
    pin: cfg.cashPin,
  });

  const res = http.post(`${cfg.baseUrl}/members/register-and-collect`, payload, {
    headers: headersFor(cfg.ownerToken, cfg.orgId, {
      'idempotency-key': `k6-reg-${uniqueSuffix}`,
    }),
    tags: { route: 'register_and_collect' },
  });

  const ok = check(res, {
    'register-and-collect status 201': (r) => r.status === 201,
  });
  if (!ok) {
    paymentFailures.add(1);
  }
}

export function runCrossTenantCanary(cfg: LoadConfig): void {
  const routes = [
    { path: '/members?limit=5', tag: 'canary_members' },
    { path: '/dashboard-overview', tag: 'canary_overview' },
    { path: '/payments?view=ledger&limit=5', tag: 'canary_ledger' },
  ];

  for (const item of routes) {
    const res = http.get(`${cfg.baseUrl}${item.path}`, {
      headers: headersFor(cfg.ownerToken, cfg.foreignOrgId),
      responseCallback: expectedDenial,
      tags: { route: item.tag },
    });
    const bodyText = typeof res.body === 'string' ? res.body : '';
    const leaked = res.status === 200 || bodyText.includes(cfg.foreignOrgId);
    if (leaked) {
      crossTenantLeaks.add(1);
    }
    check(res, {
      'cross-tenant denied': (r) => r.status === 403 || r.status === 404,
      'cross-tenant no foreign id': () => !leaked,
    });
  }
}

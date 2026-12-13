import { sleep } from 'k6';
import { BASE_THRESHOLDS, readLoadConfig } from './lib/config.ts';
import {
  runCrossTenantCanary,
  runDashboard,
  runMembers,
  runMembershipsAndDeadlines,
  runRegisterAndCollect,
} from './scenarios/workloads.ts';

const cfg = readLoadConfig();

export const options = {
  scenarios: {
    api_stress_ramp: {
      executor: 'ramping-arrival-rate',
      startRate: 10,
      timeUnit: '1s',
      preAllocatedVUs: 30,
      maxVUs: 200,
      stages: [
        { duration: '1m', target: 25 },
        { duration: '2m', target: 50 },
        { duration: '2m', target: 100 },
        { duration: '1m', target: 0 },
      ],
      exec: 'stressFlow',
    },
    cross_tenant_canary: {
      executor: 'constant-vus',
      vus: 1,
      duration: '6m',
      exec: 'canaryFlow',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<1000', 'p(99)<2000'],
    http_req_failed: BASE_THRESHOLDS.http_req_failed,
    gymtrack_payment_failures: BASE_THRESHOLDS.gymtrack_payment_failures,
    gymtrack_cross_tenant_leaks: BASE_THRESHOLDS.gymtrack_cross_tenant_leaks,
  },
};

export function stressFlow(): void {
  const bucket = __ITER % 10;
  if (bucket < 4) {
    runDashboard(cfg);
  } else if (bucket < 7) {
    runMembers(cfg);
  } else if (bucket < 9) {
    runMembershipsAndDeadlines(cfg);
  } else {
    runRegisterAndCollect(cfg, __VU, __ITER);
  }
}

export function canaryFlow(): void {
  runCrossTenantCanary(cfg);
  sleep(3);
}

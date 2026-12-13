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
    front_desk_sessions: {
      executor: 'ramping-vus',
      startVUs: 5,
      stages: [
        { duration: '1m', target: 15 },
        { duration: '3m', target: 35 },
        { duration: '1m', target: 0 },
      ],
      exec: 'frontDeskFlow',
    },
    api_steady_reads: {
      executor: 'constant-arrival-rate',
      rate: 15,
      timeUnit: '1s',
      duration: '5m',
      preAllocatedVUs: 20,
      maxVUs: 60,
      exec: 'steadyReadFlow',
    },
    cross_tenant_canary: {
      executor: 'constant-vus',
      vus: 1,
      duration: '5m',
      exec: 'canaryFlow',
    },
  },
  thresholds: {
    ...BASE_THRESHOLDS,
    dropped_iterations: ['count==0'],
  },
};

export function frontDeskFlow(): void {
  runDashboard(cfg);
  sleep(1);
  runMembers(cfg);
  sleep(1);
  runMembershipsAndDeadlines(cfg);
  if ((__ITER + __VU) % 5 === 0) {
    runRegisterAndCollect(cfg, __VU, __ITER);
  }
  sleep(1.5);
}

export function steadyReadFlow(): void {
  if (__ITER % 2 === 0) {
    runDashboard(cfg);
  } else {
    runMembers(cfg);
  }
}

export function canaryFlow(): void {
  runCrossTenantCanary(cfg);
  sleep(3);
}

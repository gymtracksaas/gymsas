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
    smoke_staff: {
      executor: 'constant-vus',
      vus: 5,
      duration: '30s',
      exec: 'staffFlow',
    },
    cross_tenant_canary: {
      executor: 'constant-vus',
      vus: 1,
      duration: '30s',
      exec: 'canaryFlow',
    },
  },
  thresholds: BASE_THRESHOLDS,
};

export function staffFlow(): void {
  runDashboard(cfg);
  runMembers(cfg);
  runMembershipsAndDeadlines(cfg);
  if ((__ITER + __VU) % 3 === 0) {
    runRegisterAndCollect(cfg, __VU, __ITER);
  }
  sleep(1);
}

export function canaryFlow(): void {
  runCrossTenantCanary(cfg);
  sleep(2);
}

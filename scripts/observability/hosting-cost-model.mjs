#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MEASURED = ['monthlyInvocations', 'cpuMsPerInvocation', 'memoryGb', 'wallMsPerInvocation', 'transferGbPerMonth'];
const PRICES = ['perMillionInvocations', 'perCpuHour', 'perGbHour', 'perTransferGb', 'monthlyBase'];

function finiteNonNegative(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a measured non-negative number; unknown inputs stay unknown.`);
  }
  return value;
}

export function monthlyCost(workload, provider) {
  for (const key of MEASURED) finiteNonNegative(workload[key], `workload.${key}`);
  for (const key of PRICES) finiteNonNegative(provider.prices?.[key], `${provider.name}.prices.${key}`);
  const { prices } = provider;
  const billedMemoryMs = provider.memoryBilling === 'wall' ? workload.wallMsPerInvocation : workload.cpuMsPerInvocation;
  const parts = {
    invocations: (workload.monthlyInvocations / 1_000_000) * prices.perMillionInvocations,
    cpu: ((workload.monthlyInvocations * workload.cpuMsPerInvocation) / 3_600_000) * prices.perCpuHour,
    memory: ((workload.monthlyInvocations * billedMemoryMs) / 3_600_000) * workload.memoryGb * prices.perGbHour,
    transfer: workload.transferGbPerMonth * prices.perTransferGb,
    base: prices.monthlyBase,
  };
  const total = Object.values(parts).reduce((sum, value) => sum + value, 0);
  return { provider: provider.name, parts, total };
}

export function compare(input) {
  if (!input || !input.workload || !Array.isArray(input.providers) || input.providers.length === 0) {
    throw new Error('Provide { workload, providers: [...] } with measured workload and published prices.');
  }
  return input.providers.map((provider) => monthlyCost(input.workload, provider));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/observability/hosting-cost-model.mjs <measured-inputs.json>');
    process.exit(1);
  }
  for (const result of compare(JSON.parse(readFileSync(file, 'utf8')))) {
    console.log(`${result.provider}: ${result.total.toFixed(2)} / month`, result.parts);
  }
}

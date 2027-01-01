import { writeFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { MonthlyReportService } from '../../src/monthly-report/monthly-report.service.js';
import { customerFixture, startCustomerPostgres } from '../support/customer-postgres-harness.js';
import { parsePerfConfig } from './perf-config.js';
import { seedPayments } from './perf-seed.js';
import { hostState, summary } from './perf-stats.js';
import { perfAnchor, runtimeDatabase } from './perf-support.js';

const { atlas, atlasOwner } = customerFixture;

it('measures the monthly report', async () => {
  const { scale: { members, payments, warmRuns, warmupRuns } } = parsePerfConfig({ GYMTRACK_PERF_WARM_RUNS: '30', ...process.env });
  const anchor = perfAnchor();
  const harness = await startCustomerPostgres({ isolation: 'cluster' });
  const database = runtimeDatabase(harness);
  try {
    await seedPayments(harness.admin, anchor, { members, payments });
    await harness.admin.begin(async (sql) => {
      await sql`SET LOCAL session_replication_role = replica`;
      await sql`UPDATE private.report_sources SET available_from = '2020-01-01T00:00:00Z'`;
      await sql`UPDATE app.customers SET created_at = ${anchor.toISOString()}::timestamptz - (member_code % 700) * interval '1 day'
        WHERE organization_id = ${atlas}`;
      await sql`UPDATE app.memberships SET created_at = ${anchor.toISOString()}::timestamptz - (abs(hashtext(id::text)) % 700) * interval '1 day'
        WHERE organization_id = ${atlas}`;
      await sql`UPDATE app.membership_periods period SET created_at = payment.received_at FROM app.payments payment
        WHERE period.organization_id = ${atlas} AND payment.membership_period_id = period.id`;
    });
    await harness.admin`VACUUM ANALYZE`;

    const service = new MonthlyReportService(new CredentialGateService(database), { read: async () => null });
    const month = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const budget = () => ({
      acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000,
      signal: new AbortController().signal, deadline: performance.now() + 7_000,
    });
    const read = () => service.read({ id: atlasOwner }, atlas, month, budget());
    const measure = async (work: () => Promise<unknown>) => {
      const timings: number[] = [];
      for (let run = -warmupRuns; run < warmRuns; run += 1) {
        const started = performance.now();
        await work();
        if (run >= 0) timings.push(performance.now() - started);
      }
      return timings;
    };
    const download = (format: 'pdf' | 'csv') => service.file({ id: atlasOwner }, atlas, { month, format }, budget());
    const timings = await measure(read);
    const pdfTimings = await measure(() => download('pdf'));
    const csvTimings = await measure(() => download('csv'));
    const sizes = { pdf: (await download('pdf')).bytes.length, csv: (await download('csv')).bytes.length };

    const statements: string[] = [];
    Object.assign(database.db.$client.options, { debug: (_connection: number, text: string) => statements.push(text) });
    const { total } = await read();
    Object.assign(database.db.$client.options, { debug: false });
    expect(total.collected.paid.count).toBeGreaterThan(0);
    expect(statements.filter((text) => /^\s*begin/i.test(text))).toHaveLength(1);

    const report = {
      revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree', month,
      scale: { members, payments, warmRuns, warmupRuns }, host: hostState(),
      monthly_report: {
        ...summary(timings),
        statements: statements.filter((text) => !/^\s*(?:begin|commit)/i.test(text)).length,
        paymentsInMonth: total.collected.paid.count,
      },
      monthly_report_pdf: { ...summary(pdfTimings), bytes: sizes.pdf },
      monthly_report_csv: { ...summary(csvTimings), bytes: sizes.csv },
    };
    const output = process.env.GYMTRACK_PERF_OUTPUT;
    if (output) writeFileSync(`${output}.monthly-report.json`, `${JSON.stringify(report, null, 2)}\n`);
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await database.onModuleDestroy();
    await harness.close();
  }
});

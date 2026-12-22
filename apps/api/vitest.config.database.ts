import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const slowestFiles = [
  'rls-initplan-parity',
  'cash-summary-and-deadlines',
  'bounded-reads',
  'announcements',
  'membership-periods-rls-parity',
].map((name) => `/test/${name}.integration.test.ts`);

function startOrder({ moduleId }: TestSpecification): number {
  const position = slowestFiles.findIndex((file) => moduleId.endsWith(file));
  return position === -1 ? slowestFiles.length : position;
}

class SlowestFilesFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    return sorted.toSorted((left, right) => startOrder(left) - startOrder(right));
  }
}

export default defineConfig({
  test: {
    globals: true,
    isolate: false,
    maxWorkers: '100%',
    include: ['test/*.integration.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
    sequence: { sequencer: SlowestFilesFirst },
  },
});

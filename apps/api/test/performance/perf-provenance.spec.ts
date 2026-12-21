import { describe, expect, it } from 'vitest';

import {
  filterDependencyPaths,
  filterDependencyStatusLines,
  isDependencyPath,
} from './perf-provenance.js';

describe('performance provenance dependency filtering', () => {
  it('ignores only node_modules dependency paths and status entries', () => {
    expect(isDependencyPath('node_modules')).toBe(true);
    expect(isDependencyPath('apps/api/node_modules')).toBe(true);
    expect(isDependencyPath('apps/web/node_modules/react')).toBe(true);
    expect(isDependencyPath('apps/api/src/node_modules_helper.ts')).toBe(false);
    expect(filterDependencyPaths([
      'node_modules',
      'apps/api/node_modules',
      'apps/api/test/performance/tmp.spec.ts',
    ])).toEqual(['apps/api/test/performance/tmp.spec.ts']);
    expect(filterDependencyStatusLines([
      '?? node_modules',
      '?? apps/api/node_modules',
      ' M apps/api/src/file.ts',
      'R  old.ts -> apps/web/node_modules/index.ts',
      '?? apps/api/test/tmp.ts',
    ])).toEqual([' M apps/api/src/file.ts', '?? apps/api/test/tmp.ts']);
  });
});

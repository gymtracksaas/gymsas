import { readFileSync } from 'node:fs';
import { startCustomerPostgres } from './support/customer-postgres-harness.js';

const {
  inspectCatalog,
  normalizeAdminCatalog,
  normalizePolicies,
  pg17CreatorFixture,
} = await import(
  new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href
);

it.each(['20261008181815', '20261016230406'])(
  'matches the reviewed payment catalogue at %s',
  async (version) => {
    const harness = await startCustomerPostgres({ throughVersion: version });
    try {
      const state = await harness.admin.begin('read only', (tx) =>
        inspectCatalog(tx, pg17CreatorFixture),
      );
      const expected = JSON.parse(
        readFileSync(
          new URL(
            `../../../scripts/db/catalogs/${version}.json`,
            import.meta.url,
          ),
          'utf8',
        ),
      );
      expect(state.businessCatalog).toEqual(expected.businessCatalog);
      expect(normalizeAdminCatalog(state.adminCatalog)).toEqual(
        normalizeAdminCatalog(expected.adminCatalog),
      );
      expect(normalizePolicies(state.policies)).toEqual(
        normalizePolicies(expected.policies),
      );
      expect(state.runtimePrivileges).toEqual(expected.runtime.grants);
      expect(state.runtimePrivatePrivileges).toEqual(
        expected.runtime.privatePrivileges,
      );
      expect(state.broadBusinessGrants).toEqual([]);
      expect(state.dangerousBusinessGrants).toEqual([]);
      expect(state.adminFunctionBroadGrants).toEqual([]);
      expect(state.adminUnexpectedObjects).toEqual([]);
    } finally {
      await harness.close();
    }
  },
  120000,
);

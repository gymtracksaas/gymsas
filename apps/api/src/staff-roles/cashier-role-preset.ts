import { type PermissionKey } from '../authorization/permission-catalog.js';

export const cashierRolePreset = {
  name: 'Caissier',
  permissionKeys: [
    'members.create',
    'members.read',
    'memberships.create',
    'memberships.read',
    'payments.collect',
    'periods.generate',
    'periods.read',
    'plans.read',
    'receipts.find',
  ],
} as const satisfies { name: string; permissionKeys: readonly PermissionKey[] };

export function matchesCashierRole(keys: readonly string[]): boolean {
  return keys.length === cashierRolePreset.permissionKeys.length &&
    cashierRolePreset.permissionKeys.every((key) => keys.includes(key));
}

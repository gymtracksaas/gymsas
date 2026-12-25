import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { CreateStaffMember } from './staff.contracts.js';

export function createStaffMember(value: unknown): CreateStaffMember {
  const body = bodyRecord(value, [
    'displayName',
    'email',
    'customRoleId',
    'rolePreset',
    'siteIds',
  ]);
  required(body, ['displayName', 'email', 'siteIds']);
  if (
    typeof body.displayName !== 'string' ||
    body.displayName.trim().length < 1 ||
    body.displayName.trim().length > 120
  )
    invalidRequest();
  if (
    typeof body.email !== 'string' ||
    body.email.trim().length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
  )
    invalidRequest();
  if (!Array.isArray(body.siteIds)) invalidRequest();
  const sites = body.siteIds.map(uuid);
  if (new Set(sites).size !== sites.length) invalidRequest();
  const displayName = body.displayName.trim();
  const email = body.email.trim().toLowerCase();
  const siteIds = sites.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if ('rolePreset' in body) {
    if (body.rolePreset !== 'cashier' || 'customRoleId' in body || siteIds.length === 0)
      invalidRequest();
    return { displayName, email, rolePreset: 'cashier', siteIds };
  }
  return { displayName, email, customRoleId: uuid(body.customRoleId), siteIds };
}

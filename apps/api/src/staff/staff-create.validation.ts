import { createHash } from 'node:crypto';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { CreateStaffMember } from './staff.contracts.js';

export function createStaffMember(value: unknown): CreateStaffMember {
  const body = bodyRecord(value, [
    'displayName',
    'email',
    'customRoleId',
    'siteIds',
  ]);
  required(body, ['displayName', 'email', 'customRoleId', 'siteIds']);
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
  return {
    displayName: body.displayName.trim(),
    email: body.email.trim().toLowerCase(),
    customRoleId: uuid(body.customRoleId),
    siteIds: sites.sort(),
  };
}

export function staffRequestFingerprint(input: CreateStaffMember): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

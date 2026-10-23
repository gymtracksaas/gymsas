import { isImplementedAction } from '../authorization/implemented-actions.js';
import {
  isPermissionKey,
  permissionCatalog,
  type PermissionKey,
} from '../authorization/permission-catalog.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import {
  pagination,
  queryRecord,
  rawCustomerQuery,
} from '../customer-domain/validation/query.js';
import type { Pagination } from '../customer-domain/validation/query.js';

/**
 * Request validation for the Owner role directory (GYM-82).
 *
 * Everything here is deliberately strict and server-side:
 *  - the body carries exactly `{name, permissions}`; any other field (an
 *    organization id, a role id, a catalog version, a timestamp) is rejected,
 *    because the server owns the role identity and the tenant;
 *  - the name is trimmed, non-empty, at most 60 characters and not one of the
 *    SQL-reserved names, matched case-insensitively exactly like the database
 *    CHECK;
 *  - every permission key must be a known catalogue key, grantable,
 *    implemented and unique.
 *
 * `permissions: []` is valid and produces a default-deny role. No extra
 * permission, template or co-grant is ever added on the caller's behalf.
 */
export const MAX_STAFF_ROLE_NAME_LENGTH = 60;

/**
 * Names the database refuses (`staff_roles_reserved_name_check`). They are
 * rejected here with the same case- and whitespace-insensitive rule, so a
 * caller gets a validation error instead of a constraint violation.
 */
export const RESERVED_STAFF_ROLE_NAMES = Object.freeze([
  'owner',
  'platform_admin',
]);

export type StaffRoleQuery = Pagination;

export function staffRoleQuery(originalUrl: string): StaffRoleQuery {
  return pagination(queryRecord(rawCustomerQuery(originalUrl), ['limit', 'offset']));
}

export function staffRoleName(value: unknown): string {
  if (typeof value !== 'string') invalidRequest();
  const name = value.trim();
  if (name.length < 1 || name.length > MAX_STAFF_ROLE_NAME_LENGTH)
    invalidRequest();
  if (RESERVED_STAFF_ROLE_NAMES.includes(name.toLowerCase())) invalidRequest();
  return name;
}

/**
 * Validate the submitted permission key set.
 *
 * The order of the checks is the order of the reasons a caller can be told:
 * an unknown key is a typo, a non-grantable key is a protected Owner action,
 * an unimplemented key is a catalogue action no route honours yet, and a
 * duplicate is a malformed set. All of them are one 400 VALIDATION_ERROR,
 * because none of them may be stored.
 */
export function staffRolePermissionKeys(value: unknown): PermissionKey[] {
  if (!Array.isArray(value)) invalidRequest();
  const seen = new Set<string>();
  const keys: PermissionKey[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !isPermissionKey(entry)) invalidRequest();
    if (!permissionCatalog[entry].grantable) invalidRequest();
    if (!isImplementedAction(entry)) invalidRequest();
    if (seen.has(entry)) invalidRequest();
    seen.add(entry);
    keys.push(entry);
  }
  // The stored set is a set: a stable sorted order keeps the response and the
  // audit trail comparable between two identical submissions.
  return [...keys].sort((left, right) => left.localeCompare(right));
}

export type CreateStaffRole = {
  name: string;
  permissions: PermissionKey[];
};

export function createStaffRole(value: unknown): CreateStaffRole {
  const body = bodyRecord(value, ['name', 'permissions']);
  required(body, ['name', 'permissions']);
  return {
    name: staffRoleName(body.name),
    permissions: staffRolePermissionKeys(body.permissions),
  };
}

export function editStaffRolePermissions(value: unknown): PermissionKey[] {
  const body = bodyRecord(value, ['permissions']);
  required(body, ['permissions']);
  return staffRolePermissionKeys(body.permissions);
}

export function confirmStaffRoleEdit(value: unknown): string {
  const body = bodyRecord(value, ['intent']);
  required(body, ['intent']);
  if (typeof body.intent !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.intent)) invalidRequest();
  return body.intent;
}

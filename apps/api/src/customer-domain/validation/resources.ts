import {
  memberStatuses,
  membershipStatuses,
} from '../../database/schema/index.js';
import { bodyRecord, required, validatedFields } from './body.js';
import * as scalar from './scalars.js';
import { pagination, queryRecord } from './query.js';

const memberFields = {
  firstName: scalar.memberName,
  lastName: scalar.memberName,
  phone: scalar.nullable(scalar.phone),
  email: scalar.nullable(scalar.email),
  status: scalar.enumValue(memberStatuses),
};
const planFields = {
  name: scalar.planName,
  description: scalar.description,
  durationMonths: scalar.durationMonths,
  price: scalar.price,
  currency: scalar.currency,
  isActive: scalar.boolean,
};
const membershipFields = {
  planId: scalar.uuid,
  startDate: scalar.date,
  endDate: scalar.date,
  status: scalar.enumValue(membershipStatuses),
};

export function createMember(value: unknown) {
  const body = bodyRecord(value, ['siteId', ...Object.keys(memberFields)]);
  required(body, ['siteId', 'firstName', 'lastName']);
  return {
    siteId: scalar.uuid(body.siteId),
    firstName: scalar.memberName(body.firstName),
    lastName: scalar.memberName(body.lastName),
    phone: Object.hasOwn(body, 'phone') ? memberFields.phone(body.phone) : null,
    email: Object.hasOwn(body, 'email') ? memberFields.email(body.email) : null,
    status: Object.hasOwn(body, 'status')
      ? memberFields.status(body.status)
      : ('active' as const),
  };
}
export function patchMember(value: unknown) {
  return validatedFields(
    bodyRecord(value, Object.keys(memberFields), true),
    memberFields,
  );
}
export function createPlan(value: unknown) {
  const body = bodyRecord(value, Object.keys(planFields));
  required(body, ['name', 'durationMonths', 'price']);
  return {
    name: scalar.planName(body.name),
    description: scalar.description(body.description),
    durationMonths: scalar.durationMonths(body.durationMonths),
    price: scalar.price(body.price),
    currency: Object.hasOwn(body, 'currency')
      ? scalar.currency(body.currency)
      : 'MAD',
    isActive: Object.hasOwn(body, 'isActive')
      ? scalar.boolean(body.isActive)
      : true,
  };
}
export function patchPlan(value: unknown) {
  const body = bodyRecord(value, Object.keys(planFields), true);
  return validatedFields(body, planFields);
}
export function createMembership(value: unknown) {
  const body = bodyRecord(value, [
    'siteId',
    'memberId',
    ...Object.keys(membershipFields),
  ]);
  required(body, ['siteId', 'memberId', 'planId', 'startDate', 'endDate']);
  const startDate = scalar.date(body.startDate);
  const endDate = scalar.date(body.endDate);
  scalar.dateRange(startDate, endDate);
  return {
    siteId: scalar.uuid(body.siteId),
    memberId: scalar.uuid(body.memberId),
    planId: scalar.uuid(body.planId),
    startDate,
    endDate,
    status: Object.hasOwn(body, 'status')
      ? membershipFields.status(body.status)
      : ('active' as const),
  };
}
export function patchMembership(value: unknown) {
  const result = validatedFields(
    bodyRecord(value, Object.keys(membershipFields), true),
    membershipFields,
  );
  if (result.startDate !== undefined && result.endDate !== undefined)
    scalar.dateRange(result.startDate, result.endDate);
  return result;
}
// Future PATCH services must validate the merged range after reading the scoped row.
export function mergedMembershipDates(
  existing: { startDate: string; endDate: string },
  patch: ReturnType<typeof patchMembership>,
): void {
  scalar.dateRange(
    patch.startDate ?? existing.startDate,
    patch.endDate ?? existing.endDate,
  );
}
export function memberQuery(value: unknown) {
  const query = queryRecord(value, ['limit', 'offset', 'siteId', 'status']);
  return {
    ...pagination(query),
    ...(query.siteId === undefined
      ? {}
      : { siteId: scalar.uuid(query.siteId) }),
    ...(query.status === undefined
      ? {}
      : { status: memberFields.status(query.status) }),
  };
}
export function planQuery(value: unknown) {
  const query = queryRecord(value, ['limit', 'offset', 'isActive']);
  const isActive =
    query.isActive === undefined
      ? undefined
      : scalar.enumValue(['true', 'false'] as const)(query.isActive) === 'true';
  return {
    ...pagination(query),
    ...(isActive === undefined ? {} : { isActive }),
  };
}
export function membershipQuery(value: unknown) {
  const query = queryRecord(value, [
    'limit',
    'offset',
    'siteId',
    'memberId',
    'planId',
    'status',
  ]);
  return {
    ...pagination(query),
    ...(query.siteId === undefined
      ? {}
      : { siteId: scalar.uuid(query.siteId) }),
    ...(query.memberId === undefined
      ? {}
      : { memberId: scalar.uuid(query.memberId) }),
    ...(query.planId === undefined
      ? {}
      : { planId: scalar.uuid(query.planId) }),
    ...(query.status === undefined
      ? {}
      : { status: membershipFields.status(query.status) }),
  };
}

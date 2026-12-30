import {
  memberStatuses,
  membershipStatuses,
} from '../../database/schema/index.js';
import { invalidRequest } from '../errors/customer-domain.error.js';
import { bodyRecord, required, validatedFields } from './body.js';
import * as scalar from './scalars.js';
import { pagination, queryRecord } from './query.js';
import { effectiveMembershipStatuses } from '../contracts/membership-validity.js';
import { showsFirstPageOnly } from '../../members/member-search.js';

const memberFields = {
  fullName: scalar.memberFullName,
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

export function createMemberNames(body: Record<string, unknown>): {
  fullName: string;
  firstName: string | null;
  lastName: string | null;
} {
  const hasFull = Object.hasOwn(body, 'fullName');
  const hasFirst = Object.hasOwn(body, 'firstName');
  const hasLast = Object.hasOwn(body, 'lastName');
  if (!hasFull && !hasFirst && !hasLast) invalidRequest();
  if (hasFull) {
    const fullName = scalar.memberFullName(body.fullName);
    if (hasFirst !== hasLast) invalidRequest();
    const firstName = hasFirst ? scalar.memberName(body.firstName) : null;
    const lastName = hasLast ? scalar.memberName(body.lastName) : null;
    return { fullName, firstName, lastName };
  }
  if (!hasFirst || !hasLast) invalidRequest();
  const firstName = scalar.memberName(body.firstName);
  const lastName = scalar.memberName(body.lastName);
  return {
    fullName: `${firstName} ${lastName}`,
    firstName,
    lastName,
  };
}
export function createMember(value: unknown) {
  const body = bodyRecord(value, ['siteId', ...Object.keys(memberFields), 'confirmedDuplicateIds']);
  required(body, ['siteId']);
  const names = createMemberNames(body);
  return {
    siteId: scalar.uuid(body.siteId),
    ...names,
    phone: Object.hasOwn(body, 'phone') ? memberFields.phone(body.phone) : null,
    email: Object.hasOwn(body, 'email') ? memberFields.email(body.email) : null,
    status: Object.hasOwn(body, 'status')
      ? memberFields.status(body.status)
      : ('active' as const),
    ...(Object.hasOwn(body, 'confirmedDuplicateIds')
      ? { confirmedDuplicateIds: scalar.confirmedDuplicateIds(body.confirmedDuplicateIds) }
      : {}),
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
// An omitted key is never passed to the validator, so absence stays valid.
function searchField(query: Record<string, string>): { q?: string } {
  if (query.q === undefined) return {};
  const term = scalar.searchTerm(query.q);
  return term === undefined ? {} : { q: term };
}
// GYM-40 owns the member search SQL; GYM-39 freezes only these allowed keys and
// the bounded `q` value.
export function memberQuery(value: unknown) {
  const query = queryRecord(value, [
    'limit',
    'offset',
    'afterId',
    'q',
    'siteId',
    'status',
    'archived',
    'coverage',
    'insurance',
    'include',
  ]);
  const search = searchField(query);
  if (query.include === 'search' && search.q === undefined) invalidRequest();
  return {
    ...pagination(query),
    ...(query.afterId === undefined ? {} : { afterId: scalar.uuid(query.afterId) }),
    ...search,
    ...(query.include === undefined
      ? {}
      : { include: scalar.enumValue(['membership-summary', 'search'] as const)(query.include) }),
    ...(query.siteId === undefined
      ? {}
      : { siteId: scalar.uuid(query.siteId) }),
    ...(query.status === undefined
      ? {}
      : { status: memberFields.status(query.status) }),
    ...(query.archived === undefined
      ? {}
      : { archived: scalar.enumValue(['true', 'false'] as const)(query.archived) === 'true' }),
    ...(query.insurance === undefined ? {} : { insurance: scalar.enumValue(['due'] as const)(query.insurance) }),
    ...(query.coverage === undefined
      ? {}
      : { coverage: scalar.enumValue(['none'] as const)(query.coverage) }),
  };
}
const MAX_COVERAGE_BATCH = 500;

function coverageMemberIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_COVERAGE_BATCH) invalidRequest();
  const ids = value.map((entry: unknown) => scalar.uuid(entry));
  if (new Set(ids).size !== ids.length) invalidRequest();
  return ids;
}

function coverageFilter(value: unknown) {
  const body = bodyRecord(value, ['q', 'siteId', 'status', 'coverage']);
  const q = body.q === undefined ? undefined : scalar.searchTerm(body.q);
  if (q !== undefined && showsFirstPageOnly(q)) invalidRequest();
  const status = body.status === undefined ? undefined : memberFields.status(body.status);
  const coverage = body.coverage === undefined
    ? undefined
    : scalar.enumValue(['none'] as const)(body.coverage);
  return {
    ...(q === undefined ? {} : { q }),
    ...(body.siteId === undefined ? {} : { siteId: scalar.uuid(body.siteId) }),
    ...(status === undefined ? {} : { status }),
    ...(coverage === undefined ? {} : { coverage }),
  };
}

export function coveragePreviewInput(value: unknown) {
  const body = bodyRecord(value, ['planId', 'endDate', 'selection']);
  required(body, ['planId', 'endDate', 'selection']);
  const selection = bodyRecord(body.selection, ['memberIds', 'filter']);
  const withIds = Object.hasOwn(selection, 'memberIds');
  const withFilter = Object.hasOwn(selection, 'filter');
  if (withIds === withFilter) invalidRequest();
  return {
    planId: scalar.uuid(body.planId),
    endDate: scalar.date(body.endDate),
    selection: withIds
      ? { kind: 'ids' as const, memberIds: coverageMemberIds(selection.memberIds) }
      : { kind: 'filter' as const, filter: coverageFilter(selection.filter) },
  };
}

export function coverageAssignInput(value: unknown) {
  const body = bodyRecord(value, ['planId', 'endDate', 'memberIds']);
  required(body, ['planId', 'endDate', 'memberIds']);
  return {
    planId: scalar.uuid(body.planId),
    endDate: scalar.date(body.endDate),
    memberIds: coverageMemberIds(body.memberIds),
  };
}
// GYM-42 owns the plan search SQL. Plan lists are organization-scoped, so there
// is no siteId key.
export function planQuery(value: unknown) {
  const query = queryRecord(value, ['limit', 'offset', 'q', 'isActive', 'siteId', 'memberId', 'include']);
  if (query.include !== undefined) scalar.enumValue(['offers'] as const)(query.include);
  const isActive =
    query.isActive === undefined
      ? undefined
      : scalar.enumValue(['true', 'false'] as const)(query.isActive) === 'true';
  return {
    ...pagination(query),
    ...searchField(query),
    ...(isActive === undefined ? {} : { isActive }),
    ...(query.siteId === undefined && query.memberId === undefined && query.include === undefined ? {} : {
      offersFor: {
        siteId: query.siteId === undefined ? null : scalar.uuid(query.siteId),
        memberId: query.memberId === undefined ? null : scalar.uuid(query.memberId),
      },
    }),
  };
}
// Relations are an opt-in read projection. Mutation contracts stay separate.
export function membershipDetailQuery(value: unknown) {
  const query = queryRecord(value, ['include']);
  return query.include === undefined
    ? {}
    : { include: scalar.enumValue(['relations'] as const)(query.include) };
}
export function membershipQuery(value: unknown) {
  const query = queryRecord(value, [
    'limit',
    'offset',
    'siteId',
    'memberId',
    'status',
    'include',
    'effectiveStatus',
  ]);
  return {
    ...pagination(query),
    ...(query.include === undefined
      ? {}
      : { include: scalar.enumValue(['relations'] as const)(query.include) }),
    ...(query.effectiveStatus === undefined
      ? {}
      : { effectiveStatus: scalar.enumValue(effectiveMembershipStatuses)(query.effectiveStatus) }),
    ...(query.siteId === undefined
      ? {}
      : { siteId: scalar.uuid(query.siteId) }),
    ...(query.memberId === undefined
      ? {}
      : { memberId: scalar.uuid(query.memberId) }),
    ...(query.status === undefined
      ? {}
      : { status: membershipFields.status(query.status) }),
  };
}

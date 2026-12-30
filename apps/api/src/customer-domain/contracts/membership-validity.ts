import type { Quote } from '../../payments/quote.js';
import type { Membership, MembershipWithRelations } from './resources.js';

export const effectiveMembershipStatuses = ['scheduled', 'active', 'expired', 'cancelled', 'suspended'] as const;
export type EffectiveMembershipStatus = (typeof effectiveMembershipStatuses)[number];
export type MembershipValidity = {
  status: EffectiveMembershipStatus;
  localDate: string;
  timezone: string;
  evaluatedAt: string;
};
export type MembershipRead = Membership & { validity: MembershipValidity };
export type MembershipListRead = MembershipRead & Partial<Pick<MembershipWithRelations, 'member' | 'plan'>>;
export type MembershipMemberSummary = {
  id: string;
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
};
export type MembershipPlanSummary = {
  id: string;
  organizationId: string;
  name: string;
  price: string;
  currency: string;
  durationMonths: number;
};
export type MembershipRelation<T> =
  | ({ access: 'granted' } & T)
  | { access: 'denied' }
  | { access: 'missing' };
export type MembershipRelationsRead = {
  member: MembershipRelation<MembershipMemberSummary>;
  plan: MembershipRelation<MembershipPlanSummary>;
};
export type MembershipDetailRead = MembershipRead & {
  relations: MembershipRelationsRead;
  agreedPriceMinor?: string;
  quote?: Quote;
};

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

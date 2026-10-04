import { relations } from 'drizzle-orm';
import { customers } from './customers.schema.js';
import { membershipPlans } from './membership-plans.schema.js';
import { memberships } from './memberships.schema.js';
import { organizations } from './organizations.schema.js';
import { sites } from './sites.schema.js';

export const customerRelations = relations(customers, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [customers.organizationId],
    references: [organizations.id],
  }),
  site: one(sites, {
    fields: [customers.organizationId, customers.siteId],
    references: [sites.organizationId, sites.id],
  }),
  memberships: many(memberships),
}));
export const membershipPlanRelations = relations(
  membershipPlans,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [membershipPlans.organizationId],
      references: [organizations.id],
    }),
    memberships: many(memberships),
  }),
);
export const membershipRelations = relations(memberships, ({ one }) => ({
  organization: one(organizations, {
    fields: [memberships.organizationId],
    references: [organizations.id],
  }),
  site: one(sites, {
    fields: [memberships.organizationId, memberships.siteId],
    references: [sites.organizationId, sites.id],
  }),
  customer: one(customers, {
    fields: [
      memberships.organizationId,
      memberships.siteId,
      memberships.customerId,
    ],
    references: [customers.organizationId, customers.siteId, customers.id],
  }),
  plan: one(membershipPlans, {
    fields: [memberships.organizationId, memberships.membershipPlanId],
    references: [membershipPlans.organizationId, membershipPlans.id],
  }),
}));

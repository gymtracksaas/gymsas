import {
  pgSchema,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const app = pgSchema('app');

export const organizationStatuses = [
  'provisioning',
  'active',
  'suspended',
] as const;

export type OrganizationStatus =
  (typeof organizationStatuses)[number];

export const organizations = app.table(
  'organizations',
  {
    id: uuid('id')
      .primaryKey()
      .defaultRandom(),

    name: varchar('name', {
      length: 150,
    }).notNull(),

    slug: varchar('slug', {
      length: 100,
    })
      .notNull()
      .unique(),

    phone: varchar('phone', {
      length: 30,
    }),

    email: varchar('email', {
      length: 255,
    }),

    currency: varchar('currency', {
      length: 3,
    })
      .notNull()
      .default('MAD'),

    timezone: varchar('timezone', {
      length: 50,
    })
      .notNull()
      .default('Africa/Casablanca'),

    status: varchar('status', {
      length: 20,
    })
      .$type<OrganizationStatus>()
      .notNull()
      .default('provisioning'),

    createdAt: timestamp('created_at', {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),

    updatedAt: timestamp('updated_at', {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
  },
);
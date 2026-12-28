import { sql } from 'drizzle-orm';
import { check, foreignKey, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';

export const messageTextMessages = ['welcome', 'ending', 'comeback', 'unpaid', 'receipt', 'closure'] as const;
export const messageTextLanguages = ['fr', 'darija', 'en'] as const;

export const organizationMessageTexts = pgSchema('app').table(
  'organization_message_texts',
  {
    organizationId: uuid('organization_id').notNull(),
    message: text('message').$type<(typeof messageTextMessages)[number]>().notNull(),
    language: text('language').$type<(typeof messageTextLanguages)[number]>().notNull(),
    body: text('body').notNull(),
    closing: text('closing'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'organization_message_texts_pkey', columns: [t.organizationId, t.message, t.language] }),
    check(
      'organization_message_texts_message_check',
      sql`${t.message} IN ('welcome', 'ending', 'comeback', 'unpaid', 'receipt', 'closure')`,
    ),
    check('organization_message_texts_language_check', sql`${t.language} IN ('fr', 'darija', 'en')`),
    check(
      'organization_message_texts_body_check',
      sql`length(btrim(${t.body}, E' \\t\\r\\n')) > 0
        AND char_length(${t.body}) <= CASE WHEN ${t.message} = 'receipt' THEN 250 ELSE 600 END`,
    ),
    check(
      'organization_message_texts_closing_check',
      sql`${t.closing} IS NULL
        OR (${t.message} = 'receipt' AND length(btrim(${t.closing}, E' \\t\\r\\n')) > 0 AND char_length(${t.closing}) <= 250)`,
    ),
    foreignKey({
      name: 'organization_message_texts_organization_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('cascade'),
  ],
);

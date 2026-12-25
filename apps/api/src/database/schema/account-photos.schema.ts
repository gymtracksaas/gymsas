import { pgSchema, uuid } from 'drizzle-orm/pg-core';

export const accountPhotos = pgSchema('private').table('account_photos', {
  authUserId: uuid('auth_user_id').primaryKey(),
  photoVersion: uuid('photo_version'),
});

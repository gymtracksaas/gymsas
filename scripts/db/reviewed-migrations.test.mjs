import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { migrationRisks, unreviewedRisks } from './reviewed-migrations.mjs';

const name = '20260101000000_example.sql';
const checksum = 'a'.repeat(64);
const risksOf = (sql) => migrationRisks([{ name, checksum }], () => sql).map(({ label }) => label);

test('SQL that can lose data or rewrite rows is risky, and safe SQL is not', () => {
  for (const [sql, label] of [
    ['DROP TABLE app.customers;', 'DROP'],
    ['BEGIN; DROP TRIGGER sync ON app.sites; COMMIT;', 'DROP'],
    ['ALTER TABLE app.customers DROP phone;', 'ALTER TABLE DROP'],
    ['TRUNCATE app.customers;', 'TRUNCATE'],
    ['ALTER TABLE app.customers ALTER COLUMN phone TYPE varchar(20);', 'ALTER COLUMN TYPE'],
    ['UPDATE app.customers SET phone = NULL;', 'data rewrite'],
    ['-- repair\nWITH a AS (SELECT 1) UPDATE app.customers SET phone = NULL;', 'data rewrite'],
    ['DO $$ BEGIN DELETE FROM app.customers; END $$;', 'data rewrite'],
    ['INSERT INTO app.sites (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 2;', 'data rewrite'],
  ]) assert.ok(risksOf(sql).includes(label), `${label}: ${sql}`);
  assert.deepEqual(risksOf(`-- DROP TABLE app.customers;
    /* TRUNCATE app.customers; */
    ALTER POLICY p ON app.customers USING (true);
    ALTER TABLE app.customers ALTER COLUMN phone DROP NOT NULL;
    CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE app.sites SET name = name; RETURN NULL; END $$;
    INSERT INTO app.sites (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`), []);
});

test('a review covers only its own file bytes and named risks', () => {
  const readSql = () => 'DROP TABLE app.customers; TRUNCATE app.sites;';
  const refused = (review) => unreviewedRisks([{ name, checksum }], { readSql, reviews: review ? { [name]: review } : {} })
    .map(({ label }) => label);
  const complete = { checksum, risks: ['DROP', 'TRUNCATE'], reason: 'Reviewed.' };
  assert.deepEqual(refused(complete), []);
  assert.deepEqual(refused({ ...complete, risks: ['DROP'] }), ['TRUNCATE']);
  for (const review of [undefined, { ...complete, checksum: 'b'.repeat(64) }, { ...complete, reason: ' ' }]) {
    assert.deepEqual(refused(review), ['DROP', 'TRUNCATE']);
  }
});

test('every recorded review matches a registered migration and a risk it really has', () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const manifest = read('../../supabase/migrations/manifest.json');
  for (const [reviewed, review] of Object.entries(read('./reviewed-migrations.json'))) {
    assert.equal(manifest[reviewed], review.checksum, reviewed);
    assert.deepEqual(migrationRisks([{ name: reviewed }]).map(({ label }) => label), review.risks, reviewed);
  }
});

import { readFileSync } from 'node:fs';

import { splitMigrationStatements } from './sql-statements.mjs';

const reviewsPath = './reviewed-migrations.json';
const riskyPatterns = [
  { label: 'DROP', regex: /\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER|CONSTRAINT|TYPE|DOMAIN|VIEW|MATERIALIZED|SEQUENCE|ROLE|OWNED|EXTENSION)\b/i },
  { label: 'ALTER TABLE DROP', regex: /\bALTER\s+TABLE\b[^;]*?\bDROP\s+(?!NOT\s+NULL\b|DEFAULT\b|EXPRESSION\b|IDENTITY\b)/i },
  { label: 'TRUNCATE', regex: /\bTRUNCATE\b/i },
  { label: 'ALTER COLUMN TYPE', regex: /\bALTER\s+TABLE\b[\s\S]{0,120}\bALTER\s+(?:COLUMN\s+)?[\s\S]{0,80}\bTYPE\b/i },
  { label: 'data rewrite', regex: /^(?:(?:WITH|DO|INSERT)\b[\s\S]*\b)?(?:UPDATE|DELETE\s+FROM|MERGE\s+INTO)\b/i },
];

const withoutComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').trim();

const readMigrationSql = (name) => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const readReviewedMigrations = () => JSON.parse(readFileSync(new URL(reviewsPath, import.meta.url), 'utf8'));

export function migrationRisks(migrations, readSql = readMigrationSql) {
  return migrations.flatMap(({ name, checksum }) => {
    const statements = splitMigrationStatements(readSql(name)).map(withoutComments);
    return riskyPatterns.filter(({ regex }) => statements.some((statement) => regex.test(statement)))
      .map(({ label }) => ({ name, checksum, label }));
  });
}

export function unreviewedRisks(migrations, { readSql = readMigrationSql, reviews = readReviewedMigrations() } = {}) {
  return migrationRisks(migrations, readSql).filter(({ name, checksum, label }) => {
    const review = Object.hasOwn(reviews, name) ? reviews[name] : undefined;
    return !review?.reason?.trim() || review.checksum !== checksum || !review.risks?.includes(label);
  });
}

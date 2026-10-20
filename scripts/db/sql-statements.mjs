/**
 * Split a migration file into its statements (GYM-77).
 *
 * The pinned Supabase CLI records the executed statements of a migration in
 * `supabase_migrations.schema_migrations.statements`, so the staged procedure
 * has to store the same thing. The CLI splits on the statement terminator
 * while respecting quoted text, dollar-quoted bodies and comments; a naive
 * split on `;` would cut a `DO $$ ... $$;` block in half and record a history
 * that no longer describes what ran.
 *
 * The splitter is deliberately small and read-only: it never rewrites a
 * statement, it only finds the boundaries.
 */

const OPEN = 0;
const SINGLE_QUOTE = 1;
const DOUBLE_QUOTE = 2;
const LINE_COMMENT = 3;
const BLOCK_COMMENT = 4;
const DOLLAR_QUOTE = 5;

export function splitMigrationStatements(sql) {
  const statements = [];
  let state = OPEN;
  let dollarTag = '';
  let start = 0;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (state === OPEN) {
      if (character === "'") {
        state = SINGLE_QUOTE;
        continue;
      }
      if (character === '"') {
        state = DOUBLE_QUOTE;
        continue;
      }
      if (character === '-' && next === '-') {
        state = LINE_COMMENT;
        index += 1;
        continue;
      }
      if (character === '/' && next === '*') {
        state = BLOCK_COMMENT;
        index += 1;
        continue;
      }
      if (character === '$') {
        const tag = readDollarTag(sql, index);
        if (tag) {
          state = DOLLAR_QUOTE;
          dollarTag = tag;
          index += tag.length - 1;
          continue;
        }
      }
      if (character === ';') {
        const statement = sql.slice(start, index).trim();
        if (statement.length > 0) statements.push(statement);
        start = index + 1;
      }
      continue;
    }

    if (state === SINGLE_QUOTE) {
      if (character === "'" && next === "'") {
        index += 1;
        continue;
      }
      if (character === "'") state = OPEN;
      continue;
    }

    if (state === DOUBLE_QUOTE) {
      if (character === '"' && next === '"') {
        index += 1;
        continue;
      }
      if (character === '"') state = OPEN;
      continue;
    }

    if (state === LINE_COMMENT) {
      if (character === '\n') state = OPEN;
      continue;
    }

    if (state === BLOCK_COMMENT) {
      if (character === '*' && next === '/') {
        state = OPEN;
        index += 1;
      }
      continue;
    }

    if (state === DOLLAR_QUOTE) {
      if (character === '$' && sql.startsWith(dollarTag, index)) {
        index += dollarTag.length - 1;
        state = OPEN;
        dollarTag = '';
      }
      continue;
    }
  }

  const trailing = sql.slice(start).trim();
  if (trailing.length > 0) statements.push(trailing);
  return statements;
}

/** A dollar quote starts with `$` and either ends the tag or is `$$`. */
function readDollarTag(sql, index) {
  const match = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(index));
  return match ? match[0] : null;
}

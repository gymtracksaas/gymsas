import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { latestRegisteredCatalog } from './verify-state.mjs';
import inventory from './import-undo.json' with { type: 'json' };

const rules = ['keeps', 'removed-with-member', 'not-personal'];

function candidateTables(catalog) {
  const business = catalog.businessCatalog;
  const admin = catalog.adminCatalog;
  const candidates = new Set();
  for (const column of [...business.columns, ...admin.columns]) {
    if (column.column !== 'customer_id' && column.column !== 'member_id') continue;
    const prefix = business.columns.includes(column) ? 'app.' : 'private.';
    candidates.add(prefix + column.name);
  }
  for (const constraint of [...business.constraints, ...admin.constraints]) {
    if (!/REFERENCES app\.(?:customers|memberships)\b/.test(constraint.definition ?? '')) continue;
    const prefix = business.constraints.includes(constraint) ? 'app.' : 'private.';
    candidates.add(prefix + constraint.name);
  }
  return [...candidates].sort();
}

function flattenedRules() {
  const entries = {};
  for (const [rule, group] of Object.entries(inventory)) {
    assert.ok(rules.includes(rule), `unknown import undo rule ${rule}`);
    assert.ok(group && typeof group === 'object' && !Array.isArray(group), rule);
    for (const [table, entry] of Object.entries(group)) {
      assert.equal(Object.hasOwn(entries, table), false, `duplicate rule for ${table}`);
      assert.ok(entry && typeof entry === 'object', `${table} rule details`);
      assert.equal(typeof entry.why, 'string', `${table} rationale`);
      assert.ok(entry.why.trim(), `${table} rationale`);
      entries[table] = { rule, ...entry };
    }
  }
  return entries;
}

function functionFourBranches() {
  const source = readFileSync(
    new URL('../../supabase/migrations/20261230033000_payment_lines.sql', import.meta.url),
    'utf8',
  );
  const start = source.indexOf('CREATE OR REPLACE FUNCTION private.import_undo_members');
  const end = source.indexOf('$$;', start);
  assert.ok(start >= 0 && end > start, 'function 4 definition');
  const body = source.slice(start, end);
  const branches = {};
  const pattern = /WHEN\s+([\s\S]*?)\s+THEN\s+'(payment|archive|move|message|group|edit)'/g;
  for (const match of body.matchAll(pattern)) {
    assert.equal(Object.hasOwn(branches, match[2]), false, `duplicate branch ${match[2]}`);
    branches[match[2]] = match[1];
  }
  return branches;
}

test('every newest-catalog personal reference has exactly one import undo rule', () => {
  const expected = candidateTables(latestRegisteredCatalog());
  assert.ok(expected.length > 0);
  assert.deepEqual(Object.keys(flattenedRules()).sort(), expected);
});

test('import undo keep rules match function 4', () => {
  const ruleset = flattenedRules();
  const branches = functionFourBranches();
  assert.deepEqual(Object.keys(branches).sort(), ['archive', 'edit', 'group', 'message', 'move', 'payment']);
  assert.match(branches.payment, /app\.membership_periods/);
  assert.match(branches.payment, /app\.payments/);
  assert.match(branches.archive, /archived_at IS NOT NULL/);
  assert.match(branches.archive, /app\.member_archive_events/);
  assert.match(branches.move, /app\.member_site_moves/);
  assert.match(branches.message, /app\.member_reminders/);
  assert.match(branches.group, /app\.site_closure_extensions/);
  assert.match(branches.edit, /updated_at\s*<>\s*c\.created_at/);
  assert.match(branches.edit, /photo_version IS NOT NULL/);
  assert.match(branches.edit, /private\.audit_events/);
  assert.match(branches.edit, /history_category IS NOT NULL/);
  assert.match(branches.edit, /app\.memberships/);
  assert.match(branches.edit, /imported_from_file/);
  assert.match(branches.edit, /m\.created_at\s*=\s*c\.created_at/);
  assert.match(branches.edit, /OFFSET 1/);
  const expectedKeeps = {
    'app.member_answers': 'edit',
    'app.member_archive_events': 'archive',
    'app.member_insurance_periods': 'payment',
    'app.member_reminders': 'message',
    'app.member_site_moves': 'move',
    'app.membership_periods': 'payment',
    'app.payments': 'payment',
    'app.site_closure_extension_days': 'group',
    'app.site_closure_extension_periods': 'group',
    'app.site_closure_extensions': 'group',
    'private.audit_events': 'edit',
  };
  for (const [table, reason] of Object.entries(expectedKeeps)) {
    assert.equal(ruleset[table]?.rule, 'keeps', table);
    assert.equal(ruleset[table]?.reason, reason, table);
    const branchTable = table === 'app.site_closure_extension_days' || table === 'app.site_closure_extension_periods'
      ? 'app.site_closure_extensions'
      : table === 'app.member_insurance_periods' ? 'app.payments' : table === 'app.member_answers' ? 'private.audit_events' : table;
    assert.match(branches[reason], new RegExp(branchTable.replace('.', '\\.')), table);
  }
  const answerSource = readFileSync(new URL('../../supabase/migrations/20261231232700_member_answer_audit.sql', import.meta.url), 'utf8');
  assert.match(answerSource, /INSERT INTO private\.audit_events\([^)]*history_category[^)]*member_id\)/);
  assert.match(answerSource, /'member.answer_recorded'[^;]*'member',member.site_id,p_member/);
  const insuranceSource = readFileSync(new URL('../../supabase/migrations/20261231053000_member_insurance_periods.sql', import.meta.url), 'utf8');
  assert.match(insuranceSource, /REFERENCES app\.payment_lines \(organization_id, payment_id, position\)/);
  assert.match(insuranceSource, /COALESCE\(payment\.customer_id, period\.customer_id\) = NEW\.customer_id/);
  for (const [table, entry] of Object.entries(ruleset)) {
    if (entry.rule !== 'keeps') continue;
    assert.ok(Object.hasOwn(branches, entry.reason), `${table} reason exists in function 4`);
  }
});

test('import undo removal rules match remaining personal references', () => {
  const ruleset = flattenedRules();
  const catalog = latestRegisteredCatalog();
  for (const [table, entry] of Object.entries(ruleset)) {
    if (entry.rule !== 'removed-with-member') continue;
    const constraints = table.startsWith('app.')
      ? catalog.businessCatalog.constraints
      : catalog.adminCatalog.constraints;
    const name = table.slice(table.indexOf('.') + 1);
    if (table === 'app.member_import_rows' || table === 'app.memberships') {
      const source = readFileSync(
        new URL('../../supabase/migrations/20261230003000_import_undo.sql', import.meta.url),
        'utf8',
      );
      assert.match(source, new RegExp(`DELETE FROM ${table.replace('.', '\\.')}\\b`));
    } else {
      const cascades = constraints.filter((constraint) =>
        constraint.name === name
        && /REFERENCES app\.customers\b.*ON DELETE CASCADE/.test(constraint.definition ?? ''));
      assert.ok(cascades.length > 0, `${table} cascades from customers`);
    }
  }
});

import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const ts = require('typescript');
export function violations(source, name = 'journey.ts') {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const failures = [];
  const lines = source.split(/\r?\n/);
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const line = file.getLineAndCharacterOfPosition(node.getStart()).line;
        const quarantined = /^\/\/\s*quarantine:\s+#[1-9]\d*\s+\S+/.test(lines[line - 1]?.trim() ?? '');
        const testControl = /^test(?:\.|$)/.test(callee.expression.getText(file));
        if (method === 'waitForTimeout' || (testControl && (method === 'only' || (['skip', 'fixme'].includes(method) && !quarantined)))) {
          failures.push(`${name}:${line + 1}: ${method}`);
        }
        if (['click', 'dblclick', 'check', 'uncheck', 'fill', 'tap', 'selectOption', 'setChecked'].includes(method) && node.arguments.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(prop => ts.isPropertyAssignment(prop) && prop.name.getText(file) === 'force' && prop.initializer.kind === ts.SyntaxKind.TrueKeyword))) failures.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: forced browser action`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directories = ['tests/e2e', 'tests/e2e/member-permissions', 'tests/e2e/release'];
  const failures = directories.flatMap(directory => readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts'))
    .flatMap(entry => {
      const path = join(directory, entry.name);
      return violations(readFileSync(path, 'utf8'), path);
    }));
  for (const failure of failures) console.error(failure);
  process.exitCode = failures.length ? 1 : 0;
}

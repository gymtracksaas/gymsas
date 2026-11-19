import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const ts = require('typescript');
export function violations(source, name = 'journey.ts') {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const failures = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        if (method === 'waitForTimeout' || (['only', 'skip', 'fixme'].includes(method) && /^test(?:\.|$)/.test(callee.expression.getText(file)))) failures.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${method}`);
        if (['click', 'dblclick', 'check', 'uncheck', 'fill', 'tap', 'selectOption', 'setChecked'].includes(method) && node.arguments.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(prop => ts.isPropertyAssignment(prop) && prop.name.getText(file) === 'force' && prop.initializer.kind === ts.SyntaxKind.TrueKeyword))) failures.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: forced browser action`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = 'tests/e2e/member-permissions';
  const failures = readdirSync(directory).filter(name => name.endsWith('.ts')).flatMap(name => violations(readFileSync(join(directory, name), 'utf8'), join(directory, name)));
  for (const failure of failures) console.error(failure);
  process.exitCode = failures.length ? 1 : 0;
}

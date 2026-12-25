import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const ts = require('typescript');

const TEST_FILE_RE = /(?:^|\/)(?:[^/]+\.(?:spec|e2e-spec|integration\.test)\.ts|[^/]+\.test\.mjs|[^/]+\.test\.ts)$/;
const BROWSER_TEST_RE = /^(?:tests\/e2e\/.+\.spec\.ts|apps\/web\/test-support\/.+\.browser\.test\.mjs)$/;
const QUARANTINE_RE = /^\/\/\s*quarantine:\s+#[1-9]\d*\s+\S+/;
const EXCLUDED_DIRS = new Set(['node_modules', '.next', 'dist', '.git', '.cache', 'playwright-report', 'test-results']);

export function isTestFile(path) {
  return TEST_FILE_RE.test(String(path).replaceAll('\\', '/'));
}

export function isBrowserTestFile(path) {
  return BROWSER_TEST_RE.test(String(path).replaceAll('\\', '/'));
}

function hasQuarantineAbove(lines, lineNumber) {
  const previous = lines[lineNumber - 2];
  return typeof previous === 'string' && QUARANTINE_RE.test(previous.trim());
}

function isClockCall(node, file) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const target = node.expression.expression.getText(file);
  const method = node.expression.name.text;
  return (target === 'Date' || target === 'performance') && method === 'now';
}

function containsClockDelta(node, file) {
  let found = false;
  function scan(current) {
    if (found) return;
    if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.MinusToken) {
      if (isClockCall(current.left, file) || isClockCall(current.right, file)) {
        const parent = current.parent;
        const isDateCtorArg =
          parent &&
          ts.isNewExpression(parent) &&
          parent.expression.getText(file) === 'Date';
        if (!isDateCtorArg) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(current, scan);
  }
  scan(node);
  return found;
}

function containsIdentifier(node, names) {
  let found = false;
  function scan(current) {
    if (found) return;
    if (ts.isIdentifier(current) && names.has(current.text)) {
      found = true;
      return;
    }
    ts.forEachChild(current, scan);
  }
  scan(node);
  return found;
}

function hasPropertyNames(obj, file, names) {
  if (!ts.isObjectLiteralExpression(obj)) return [];
  const hits = [];
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const key = prop.name.getText(file).replace(/^['"]|['"]$/g, '');
      if (names.includes(key)) hits.push(key);
    }
  }
  return hits;
}

function isDirectClockDelta(node, file) {
  if (ts.isParenthesizedExpression(node)) return isDirectClockDelta(node.expression, file);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken) {
    return isClockCall(node.left, file) || isClockCall(node.right, file);
  }
  return false;
}

function isSleepPromise(node, file) {
  if (!ts.isNewExpression(node) || node.expression.getText(file) !== 'Promise') return false;
  if (!node.arguments || node.arguments.length === 0) return false;
  const executor = node.arguments[0];
  if (!ts.isArrowFunction(executor) && !ts.isFunctionExpression(executor)) return false;
  const body = executor.body;
  const isSetTimeoutCall = (expr) => ts.isCallExpression(expr) && expr.expression.getText(file) === 'setTimeout';
  if (isSetTimeoutCall(body)) return true;
  if (ts.isBlock(body) && body.statements.length === 1) {
    const stmt = body.statements[0];
    if (ts.isExpressionStatement(stmt) && isSetTimeoutCall(stmt.expression)) return true;
    if (ts.isReturnStatement(stmt) && stmt.expression && isSetTimeoutCall(stmt.expression)) return true;
  }
  return false;
}

export function testHygieneViolations(source, file = 'test.spec.ts') {
  const normalized = String(file).replaceAll('\\', '/');
  const text = String(source ?? '');
  const lines = text.split(/\r?\n/);
  const browser = isBrowserTestFile(normalized);
  const kind = normalized.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true, kind);
  const usesFakeTimers = /\b(?:useFakeTimers|mock\.timers)\b/.test(text);

  const deltaVars = new Set();
  function collectDeltaVars(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isDirectClockDelta(node.initializer, sourceFile)) {
        deltaVars.add(node.name.text);
      }
    }
    ts.forEachChild(node, collectDeltaVars);
  }
  collectDeltaVars(sourceFile);

  const violations = [];
  const report = (node, message, allowQuarantine = true) => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    if (allowQuarantine && hasQuarantineAbove(lines, line)) return;
    violations.push(`${normalized}:${line}: ${message}`);
  };

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeText = callee.getText(sourceFile);

      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const baseText = callee.expression.getText(sourceFile);

        if (method === 'only' && /^(?:it|test|describe|test\.describe)$/.test(baseText)) {
          report(node, `forbidden ${calleeText}() call`, false);
        }

        if ((method === 'skip' || method === 'fixme') && /^(?:it|test|describe|test\.describe)$/.test(baseText)) {
          report(node, `unreasoned ${calleeText}() requires // quarantine: #<issue> <reason> on the line above`, true);
        }

        if (calleeText === 'test.setTimeout') {
          report(node, 'per-test timeout override test.setTimeout() is forbidden', true);
        }

        if (calleeText === 'test.describe.configure' && node.arguments[0]) {
          const hits = hasPropertyNames(node.arguments[0], sourceFile, ['retries', 'timeout']);
          for (const key of hits) {
            report(node, `per-suite ${key} override in test.describe.configure() is forbidden`, true);
          }
        }

        if (calleeText === 'vi.setConfig' && node.arguments[0]) {
          const hits = hasPropertyNames(node.arguments[0], sourceFile, ['testTimeout', 'hookTimeout', 'retry']);
          for (const key of hits) {
            report(node, `test config override ${key} in vi.setConfig() is forbidden`, true);
          }
        }

        if (method === 'waitForTimeout') {
          report(node, 'real-time waitForTimeout() sleep is forbidden', true);
        }
      }

      if (/^(?:it|test|describe)$/.test(calleeText)) {
        if (node.arguments.length >= 3 && ts.isNumericLiteral(node.arguments[2])) {
          report(node, `per-test timeout override in ${calleeText}() is forbidden`, true);
        }
        for (const arg of node.arguments) {
          const hits = hasPropertyNames(arg, sourceFile, ['timeout', 'retry', 'retries']);
          for (const key of hits) {
            report(node, `per-test ${key} override in ${calleeText}() is forbidden`, true);
          }
        }
      }

      if (/^(?:expect|assert(?:\.[a-zA-Z]+)?)$/.test(calleeText)) {
        for (const arg of node.arguments) {
          if (containsClockDelta(arg, sourceFile) || (deltaVars.size > 0 && containsIdentifier(arg, deltaVars))) {
            report(node, 'wall-clock timing assertion (Date.now()/performance.now() delta) is forbidden', true);
            break;
          }
        }
      }
    }

    if (!usesFakeTimers && isSleepPromise(node, sourceFile)) {
      report(node, 'real-time setTimeout sleep in test is forbidden', true);
    }

    if (browser) {
      if (ts.isIdentifier(node) && node.text === 'requestAnimationFrame') {
        report(node, 'requestAnimationFrame wait in browser test is forbidden', true);
      }
      if (ts.isStringLiteralLike(node) && node.text === 'transitionend') {
        report(node, 'transitionend wait in browser test is forbidden', true);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return [...new Set(violations)];
}

export function walkTestFiles(dir, cwd = root) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTestFiles(full, cwd));
    } else if (entry.isFile()) {
      const rel = relative(cwd, full).replaceAll(sep, '/');
      if (isTestFile(rel)) results.push(rel);
    }
  }
  return results;
}

function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const targets = argv.length > 0
    ? argv.flatMap((arg) => {
        const full = resolve(cwd, arg);
        if (!existsSync(full)) return [];
        return statSync(full).isDirectory() ? walkTestFiles(full, root) : [relative(root, full).replaceAll(sep, '/')];
      })
    : ['apps', 'scripts', 'tests'].flatMap((dir) => walkTestFiles(resolve(root, dir), root));

  const cache = !process.env.CI && process.env.GYMTRACK_HYGIENE_CACHE === '1';
  const directory = resolve(root, '.cache/focused-checks');
  const receipt = join(directory, 'hygiene.json');
  const rules = cache && createHash('sha256').update(process.version).update(readFileSync(import.meta.filename)).update(readFileSync(require.resolve('typescript'))).digest('hex');
  let previous = {};
  if (cache && existsSync(receipt)) {
    try {
      previous = JSON.parse(readFileSync(receipt, 'utf8')) ?? {};
    } catch (error) {
      console.warn('Ignoring unreadable hygiene cache:', error.message);
    }
  }
  const next = argv.length ? { ...previous } : {};
  let reused = 0;
  let saved = 0;
  const failures = [];
  for (const file of [...new Set(targets)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!isTestFile(file)) continue;
    const source = readFileSync(resolve(root, file), 'utf8');
    const digest = cache && createHash('sha256').update(JSON.stringify([rules, file, source])).digest('hex');
    const entry = previous[file];
    if (cache && entry?.digest === digest && Number.isFinite(entry.ms)) {
      next[file] = entry;
      reused++;
      saved += entry.ms;
      continue;
    }
    const started = performance.now();
    const violations = testHygieneViolations(source, file);
    failures.push(...violations);
    if (cache && !violations.length) next[file] = { digest, ms: performance.now() - started };
  }
  if (cache && !failures.length) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, randomUUID());
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, receipt);
    console.log(`Hygiene reused ${reused} files (~${Math.round(saved)} ms of prior analysis).`);
  }
  for (const failure of failures) console.error(failure);
  return failures.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

export { main as runCheckTestHygiene };

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

function resolveSubpath(subpath) {
  for (const base of [
    new URL('../../apps/api/package.json', import.meta.url),
    new URL('../../apps/web/package.json', import.meta.url),
    import.meta.url,
  ]) {
    try {
      return pathToFileURL(createRequire(base).resolve(subpath)).href;
    } catch {}
  }
  throw new Error(`Unable to resolve ${subpath}`);
}

const [sync, ast, is, scanner] = await Promise.all([
  import(resolveSubpath('typescript/sync')),
  import(resolveSubpath('typescript/ast')),
  import(resolveSubpath('typescript/ast/is')),
  import(resolveSubpath('typescript/ast/scanner')),
]);

let sharedApi = null;

function getApi() {
  if (!sharedApi) {
    sharedApi = new sync.API();
    process.once('exit', () => {
      try {
        sharedApi?.close();
      } catch {}
    });
  }
  return sharedApi;
}

function isStringLiteralLike(node) {
  return Boolean(
    node &&
      (node.kind === ast.SyntaxKind.StringLiteral ||
        node.kind === ast.SyntaxKind.NoSubstitutionTemplateLiteral),
  );
}

function forEachChild(node, cb) {
  return node?.forEachChild?.(cb);
}

function createSourceFile(fileName, sourceText, languageVersion, _setParentNodes, scriptKind) {
  const options = {};
  if (languageVersion !== undefined) options.languageVersion = languageVersion;
  if (scriptKind !== undefined) options.scriptKind = scriptKind;
  const retained = getApi().createSourceFile(fileName, sourceText, options);
  const sourceFile = retained.sourceFile;
  retained.dispose();
  return sourceFile;
}

function transpileModule(input, options) {
  return getApi().transpileModule(input, options);
}

function preProcessFile(sourceText) {
  const text = String(sourceText ?? '');
  const sourceFile = createSourceFile('input.ts', text, ast.ScriptTarget.Latest, false, ast.ScriptKind.TS);
  const importedFiles = [];
  const referencedFiles = [];

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('///')) continue;
    const match = /^\/\/\/[ \t]*<reference[ \t]+path=["']([^"']+)["'][ \t]*\/>$/.exec(trimmed);
    if (match) referencedFiles.push({ fileName: match[1] });
  }

  function addImport(specifier) {
    if (isStringLiteralLike(specifier)) {
      importedFiles.push({ fileName: specifier.text });
    }
  }

  function visit(node) {
    if (
      (node.kind === ast.SyntaxKind.ImportDeclaration ||
        node.kind === ast.SyntaxKind.ExportDeclaration) &&
      node.moduleSpecifier
    ) {
      addImport(node.moduleSpecifier);
    } else if (
      node.kind === ast.SyntaxKind.ImportEqualsDeclaration &&
      node.moduleReference?.kind === ast.SyntaxKind.ExternalModuleReference
    ) {
      addImport(node.moduleReference.expression);
    } else if (node.kind === ast.SyntaxKind.CallExpression && node.arguments?.length === 1) {
      const expr = node.expression;
      if (
        expr.kind === ast.SyntaxKind.ImportKeyword ||
        (expr.kind === ast.SyntaxKind.Identifier && expr.text === 'require')
      ) {
        addImport(node.arguments[0]);
      }
    }
    node.forEachChild(visit);
  }

  visit(sourceFile);
  return { importedFiles, referencedFiles };
}

const ts = {
  ...ast,
  ...is,
  ...scanner,
  JsxEmit: sync.JsxEmit,
  ModuleKind: sync.ModuleKind,
  ScriptTarget: ast.ScriptTarget ?? sync.ScriptTarget,
  ScriptKind: ast.ScriptKind ?? sync.ScriptKind,
  isStringLiteralLike,
  forEachChild,
  createSourceFile,
  transpileModule,
  preProcessFile,
};

export default ts;
export {
  createSourceFile,
  forEachChild,
  isStringLiteralLike,
  preProcessFile,
  transpileModule,
};

import { existsSync, readFileSync, statSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedPaths } from './checks-changed.mjs';
import { git } from './local-git.mjs';

const defaultRoot = resolve(import.meta.dirname, '../..');
const CHECKER = 'scripts/dev/check-docs.mjs';
const KIB = 1024;
export const BYTE_BUDGETS = { instructions: 5_000, chain: 32 * KIB, skill: 10 * KIB };
const PNPM_BUILTINS = new Set([
  'add', 'approve-builds', 'audit', 'config', 'create', 'dedupe', 'deploy', 'dlx', 'env', 'exec', 'fetch', 'i', 'import',
  'init', 'install', 'licenses', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'patch-commit', 'prune', 'publish',
  'rebuild', 'remove', 'root', 'run', 'self-update', 'setup', 'store', 'unlink', 'update', 'why',
]);
const SHELL_LANGUAGES = new Set(['', 'sh', 'bash', 'shell', 'console']);
const FENCE_PREFIX_RE = /^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*/;
const FENCE_MARKER_RE = /^(?:`{3,}|~{3,})/;
const CODE_SPAN_RE = /(?<![`\\])(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S])*?)(?<!`)\1(?!`)/g;
const INLINE_LINK_RE = /\]\([ \t]*(?:\n[ \t]*)?(?!\s)(<[^>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)\s*(?:(?<=\s)(?:"[^"]*"|'[^']*'|\([^)]*\))\s*)?\)/g;
const REFERENCE_RE = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)/gm;
const HTML_LINK_RE = /<(?:a|img)\b[^>]*?\s(?:href|src)=["']([^"']*)["']/gi;
const HTML_ANCHOR_RE = /<[a-z][^>]*?\s(?:id|name)=["']([^"']+)["']/gi;
const SCRIPT_PATH_RE = /^(?:\.\/)?((?:scripts|tests|apps)\/[\w./-]+\.(?:mjs|cjs|js|ts|sh|py))$/;

const blank = text => text.replace(/[^\n]/g, ' ');
const lineAt = (text, index) => text.slice(0, index).split('\n').length;

function parseFence(line) {
  const text = line.slice(FENCE_PREFIX_RE.exec(line)[0].length);
  const marker = FENCE_MARKER_RE.exec(text)?.[0];
  const info = marker && text.slice(marker.length);
  return marker && !info.includes('`') ? { marker, info: info.trim() } : null;
}

export function parseMarkdown(source) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const commands = [];
  let fence;
  let frontmatterEnd = -1;
  if (lines[0] === '---') frontmatterEnd = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  const visible = lines.map((line, index) => {
    if (index <= frontmatterEnd) return blank(line);
    const candidate = parseFence(line);
    if (fence) {
      const closes = candidate && candidate.marker.startsWith(fence.marker) && !candidate.info;
      if (closes) fence = undefined;
      else if (SHELL_LANGUAGES.has(fence.language)) commands.push({ line: index + 1, text: line });
      return blank(line);
    }
    if (!candidate) return line;
    fence = { marker: candidate.marker, language: candidate.info.toLowerCase(), line: index + 1 };
    return blank(line);
  });
  const withCode = visible.join('\n');
  const withoutCode = withCode.replace(CODE_SPAN_RE, (span, ticks, content, offset) => {
    commands.push({ line: lineAt(withCode, offset), text: content.replaceAll('\n', ' ') });
    return blank(span);
  });
  const prose = withoutCode.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  const links = [INLINE_LINK_RE, REFERENCE_RE, HTML_LINK_RE].flatMap(pattern =>
    [...prose.matchAll(pattern)].map(match => ({
      line: lineAt(prose, match.index),
      target: match[1].replace(/^<|>$/g, '').replace(/\\([!-/:-@[-`{-~])/g, '$1'),
    })));
  return { anchors: anchors(withCode, prose), commands, links, unclosedFence: fence?.line };
}

function stripTags(text) {
  let current = text;
  let previous;
  do {
    previous = current;
    current = previous.replace(/<\/?[a-z][^>]*>/gi, '');
  } while (current !== previous);
  return current;
}

function headingText(raw) {
  return raw.split(/(`+[^`]*`+)/).map((part, index) => index % 2
    ? part.replaceAll('`', '')
    : stripTags(part
      .replace(/!\[[^[\]]*\]\([^()]*\)/g, '')
      .replace(/\[([^[\]]*)\](?:\([^()]*\)|\[[^[\]]*\])/g, '$1'))
      .replace(/&(?:[a-z]+|#\d+);/gi, '')
      .replace(/(?<![\p{L}\p{N}\\])(_{1,3})(\S(?:.*?\S)?)\1(?![\p{L}\p{N}])/gu, '$2')).join('');
}

export function slug(raw) {
  return headingText(raw).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
}

function anchors(withCode, prose) {
  const found = new Set();
  const lines = withCode.split('\n');
  const proseLines = prose.split('\n');
  const add = raw => {
    const base = slug(raw);
    let candidate = base;
    for (let suffix = 1; found.has(candidate); suffix++) candidate = `${base}-${suffix}`;
    found.add(candidate);
  };
  lines.forEach((line, index) => {
    if (!proseLines[index].trim() && !line.includes('`')) return;
    const atx = /^ {0,3}#{1,6}(?:[ \t](.*))?$/.exec(line);
    if (atx) add((atx[1] ?? '').trimEnd().replace(/(?:^|[ \t])#+$/, ''));
    else if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[index + 1] ?? '') && !/^(?: {4}|\s*(?:[-*+>|]|\d+[.)])(?:\s|$|\|))/.test(line)) add(line);
  });
  for (const match of prose.matchAll(HTML_ANCHOR_RE)) found.add(match[1]);
  return found;
}

function commandDrift(file, commands, { files, packages }) {
  const scriptNames = new Set(packages.flatMap(item => Object.keys(item.scripts)));
  const findings = [];
  const warn = (line, message, related) => findings.push({ level: 'warning', file, line, message, related });
  for (const { line, text } of commands) {
    const tokens = text.split('#')[0].split(/[\s;&|()"']+/).filter(Boolean);
    tokens.forEach((token, index) => {
      if (token === 'pnpm') {
        let next = index + 1;
        let filter;
        while (tokens[next]?.startsWith('-')) {
          const option = tokens[next++];
          if (option === '--filter' || option === '-F') filter = tokens[next++];
          else if (option.startsWith('--filter=')) filter = option.slice(9);
          else if (option === '-C' || option === '--dir') next++;
        }
        const explicit = tokens[next] === 'run';
        const name = tokens[explicit ? next + 1 : next];
        if (!name || !/^[a-z][\w:.-]*$/.test(name) || name.endsWith('.') || (!explicit && PNPM_BUILTINS.has(name))) return;
        const selected = packages.find(item => item.name === filter);
        if (selected ? !Object.hasOwn(selected.scripts, name) : !scriptNames.has(name)) {
          warn(line, `pnpm script "${name}" does not exist${selected ? ` in ${filter}` : ''}`, packages.map(item => item.path));
        }
      }
      const direct = token.startsWith('./');
      if (!direct && !/^(?:node|bash|sh|python3)$/.test(token)) return;
      let position = index;
      if (!direct) {
        position++;
        while (tokens[position]?.startsWith('-')) position++;
      }
      const path = SCRIPT_PATH_RE.exec(tokens[position] ?? '')?.[1];
      if (path?.includes('/dist/')) return;
      if (path && !files.has(path) && !files.has(posix.join(posix.dirname(file), path))) {
        warn(line, `command refers to a missing file: ${path}`, [path]);
      }
    });
  }
  return findings;
}

function skillFindings(file, source) {
  const findings = [];
  const fail = message => findings.push({ level: 'error', file, line: 1, message, related: [] });
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)?.[1];
  if (block === undefined) {
    fail('skill metadata must start the file between --- lines');
    return findings;
  }
  const field = key => {
    const match = new RegExp(`^${key}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, 'm').exec(block);
    return match?.[1].replace(/^[>|][+-]?(?=\s)/, '').replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2') ?? '';
  };
  const name = field('name');
  const description = field('description');
  const directory = posix.basename(posix.dirname(file));
  if (name !== directory) fail(`skill name "${name}" must match its directory "${directory}"`);
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) fail('skill name must be 1 to 64 lowercase letters, numbers and single hyphens');
  if (!description) fail('skill description is missing');
  if (description.length > 1024) fail(`skill description has ${description.length} characters; the limit is 1024`);
  return findings;
}

function instructionFindings(files, read) {
  const findings = [];
  const fail = (file, line, message, related = []) => findings.push({ level: 'error', file, line, message, related });
  const warn = (file, message, related = []) => findings.push({ level: 'warning', file, line: 1, message, related });
  const size = file => Buffer.byteLength(read(file));
  for (const file of files) {
    const directory = posix.dirname(file);
    const name = posix.basename(file);
    if (name === 'CLAUDE.md') {
      const agents = posix.join(directory, 'AGENTS.md');
      if (read(file).trim() !== '@AGENTS.md') fail(file, 1, 'must contain only @AGENTS.md', [agents]);
      if (!files.has(agents)) fail(file, 1, `import target is missing: ${agents}`, [agents]);
    }
    if (name === 'AGENTS.md') {
      const claude = posix.join(directory, 'CLAUDE.md');
      if (!files.has(claude)) fail(file, 1, `adjacent ${claude} is missing`, [claude]);
      const bytes = size(file);
      if (bytes > BYTE_BUDGETS.instructions) warn(file, `${bytes} bytes; the advisory budget is ${BYTE_BUDGETS.instructions}`);
      const chain = [];
      for (let current = directory; ; current = posix.dirname(current)) {
        const path = posix.join(current, 'AGENTS.md');
        if (files.has(path)) chain.push(path);
        if (current === '.') break;
      }
      const total = chain.reduce((sum, path) => sum + size(path), 0);
      if (chain.length > 1 && total > BYTE_BUDGETS.chain) warn(file, `${total} bytes with its parent instructions; the advisory budget is ${BYTE_BUDGETS.chain}`, chain);
    }
    const skill = /^(\.agents\/skills\/[^/]+)\//.exec(file)?.[1];
    if (!skill) continue;
    const entry = `${skill}/SKILL.md`;
    if (!files.has(entry)) fail(file, 1, `skill entry is missing: ${entry}`, [entry]);
    if (file !== entry) continue;
    findings.push(...skillFindings(file, read(file)));
    if (size(file) > BYTE_BUDGETS.skill) warn(file, `${size(file)} bytes; the advisory budget is ${BYTE_BUDGETS.skill}`);
  }
  return findings;
}

function linkFinding(file, { line, target }, { files, directories, parsed }) {
  const fail = (message, related = []) => ({ level: 'error', file, line, message, related });
  if (/^file:/i.test(target)) return fail(`link uses a local machine path: ${target}`);
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return null;
  if (!target) return fail('link has no target');
  const [, rawPath, rawFragment] = /^([^?#]*)(?:\?[^#]*)?(?:#([\s\S]*))?$/.exec(target);
  let path;
  let fragment;
  try {
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(rawFragment ?? '');
  } catch {
    return fail(`link has invalid URL encoding: ${target}`);
  }
  const joined = path.startsWith('/') ? posix.join('.', path) : posix.join(posix.dirname(file), path);
  const destination = path ? joined.replace(/\/$/, '') || '.' : file;
  if (destination === '..' || destination.startsWith('../')) return fail(`link leaves the repository: ${target}`);
  if (!files.has(destination) && !directories.has(destination)) return fail(`link target does not exist: ${target}`, [destination]);
  const document = parsed.get(destination);
  if (fragment && document && !document.anchors.has(fragment)) return fail(`anchor does not exist: ${target}`, [destination]);
  return null;
}

export function checkDocs(root) {
  const listed = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const files = new Set(listed.filter(path => existsSync(resolve(root, path)) && statSync(resolve(root, path)).isFile()).sort());
  const directories = new Set(['.']);
  for (const file of files) {
    for (let current = posix.dirname(file); !directories.has(current); current = posix.dirname(current)) directories.add(current);
  }
  const read = path => readFileSync(resolve(root, path), 'utf8');
  const documents = [...files].filter(path => path.endsWith('.md'));
  if (!documents.length) throw new Error('No Markdown files found.');
  const parsed = new Map(documents.map(path => [path, parseMarkdown(read(path))]));
  const packages = [...files].filter(path => /^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/.test(path))
    .map(path => ({ scripts: {}, ...JSON.parse(read(path)), path }));
  const context = { files, directories, parsed, packages };
  const findings = instructionFindings(files, read);
  let links = 0;
  for (const [file, document] of parsed) {
    if (document.unclosedFence) findings.push({ level: 'error', file, line: document.unclosedFence, message: 'code fence is not closed', related: [] });
    links += document.links.length;
    findings.push(...document.links.map(link => linkFinding(file, link, context)).filter(Boolean));
    findings.push(...commandDrift(file, document.commands, context));
  }
  return { documents: documents.length, links, findings };
}

export function affectedFindings(findings, paths) {
  if (paths.includes(CHECKER)) return findings;
  const changed = new Set(paths);
  return findings.filter(({ file, related }) => [file, ...related].some(path =>
    changed.has(path) || paths.some(item => item.startsWith(`${path}/`))));
}

export function main(argv = process.argv.slice(2), root = defaultRoot, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string', default: env.GYMTRACK_DIFF_BASE || 'origin/develop' },
      changed: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('node scripts/dev/check-docs.mjs [--changed [--base origin/develop]]');
    return 0;
  }
  const started = performance.now();
  const result = checkDocs(root);
  const findings = values.changed ? affectedFindings(result.findings, changedPaths(root, values.base).paths) : result.findings;
  const errors = findings.filter(({ level }) => level === 'error');
  for (const { level, file, line, message } of findings) {
    (level === 'error' ? console.error : console.warn)(`${file}:${line}: ${level}: ${message}`);
  }
  const outside = result.findings.length - findings.length;
  console.log(`Docs ${values.changed ? 'changed' : 'full'}: ${result.documents} files, ${result.links} links, ${errors.length} errors, ${findings.length - errors.length} warnings, ${Math.round(performance.now() - started)} ms.${outside ? ` ${outside} findings outside this change; run pnpm docs:check.` : ''}`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

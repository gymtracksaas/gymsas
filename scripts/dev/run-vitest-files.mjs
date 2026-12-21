import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { vitestIncludePatterns } from './vitest-files.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { parseCLI, startVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
const { filter, options } = parseCLI(['vitest', ...process.argv.slice(2)]);
if (!filter.length) throw new Error('Exact Vitest selection requires explicit test files.');
const files = filter.map(file => resolve(file));
for (const file of files) if (!statSync(file).isFile()) throw new Error(`Test file is missing: ${file}`);
const include = vitestIncludePatterns(files);
const context = await startVitest('test', [], { ...options, include, run: true, watch: false, passWithNoTests: false });
await context.close();

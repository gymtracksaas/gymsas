import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const vercel = process.argv.includes('--vercel');
const output = join(root, '.vercel/output');
const functionDirectory = join(output, 'functions/index.func');
const outfile = vercel ? join(functionDirectory, 'main.mjs') : join(root, 'dist/bundle/main.mjs');

if (vercel) rmSync(output, { recursive: true, force: true });

const inlineUnicodeData = {
  name: 'inline-unicode-data',
  setup({ onResolve }) {
    onResolve({ filter: /^#binary-trie$/ }, ({ resolveDir }) => ({ path: join(resolveDir, 'binaryTrie.browser.js') }));
  },
};

await build({
  entryPoints: [join(root, 'dist/main.js')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  splitting: false,
  keepNames: true,
  minifySyntax: true,
  minifyWhitespace: true,
  sourcemap: 'linked',
  sourcesContent: false,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [inlineUnicodeData],
  external: [
    'sharp',
    'class-validator',
    'class-transformer',
    'class-transformer/storage',
    '@nestjs/microservices',
    '@nestjs/microservices/*',
    '@nestjs/websockets',
    '@nestjs/websockets/*',
  ],
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { dirname as __pathDirname } from 'node:path';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      'const __dirname = __pathDirname(__filename);',
    ].join(''),
  },
});

function copySharp() {
  const source = realpathSync(join(root, 'node_modules/sharp'));
  const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  for (const name of ['sharp', ...Object.keys(dependencies), ...Object.keys(optionalDependencies)]) {
    const installed = name === 'sharp' ? source : join(dirname(source), name);
    if (existsSync(installed)) cpSync(realpathSync(installed), join(functionDirectory, 'node_modules', name), { recursive: true });
  }
  createRequire(outfile)('sharp');
}

function copyReportFonts() {
  const name = '@expo-google-fonts/ibm-plex-sans-arabic';
  const source = realpathSync(join(root, 'node_modules', name));
  for (const file of ['LICENSE_FONT', '400Regular/IBMPlexSansArabic_400Regular.ttf', '600SemiBold/IBMPlexSansArabic_600SemiBold.ttf']) {
    cpSync(join(source, file), join(functionDirectory, 'node_modules', name, file));
  }
}

if (vercel) {
  mkdirSync(functionDirectory, { recursive: true });
  copySharp();
  copyReportFonts();
  writeFileSync(join(output, 'config.json'), JSON.stringify({
    version: 3,
    routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/index' }],
  }, null, 2));
  writeFileSync(join(functionDirectory, '.vc-config.json'), JSON.stringify({
    runtime: 'nodejs24.x',
    handler: 'main.mjs',
    launcherType: 'Nodejs',
    framework: { slug: 'nestjs' },
    shouldAddHelpers: true,
    shouldAddSourcemapSupport: true,
    supportsResponseStreaming: true,
    shouldDisableAutomaticFetchInstrumentation: true,
    regions: ['fra1'],
  }, null, 2));
}

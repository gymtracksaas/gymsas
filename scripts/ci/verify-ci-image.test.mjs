import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserRoot, expectedBaseImage, verifyCiImage } from './verify-ci-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function currentInputs() {
  const read = path => readFileSync(join(root, path), 'utf8');
  return {
    dockerfile: read('docker/ci/Dockerfile'),
    packageJson: read('package.json'),
    circleConfig: read('.circleci/config.yml'),
    installNode: read('scripts/ci/install-node.sh'),
  };
}

function verifyChanged(file, change) {
  const inputs = currentInputs();
  const before = inputs[file];
  if (typeof change === 'function') {
    inputs[file] = change(before);
  } else if (change.replaceAll) {
    inputs[file] = before.replaceAll(change.from, change.to);
  } else {
    inputs[file] = before.replace(change.from, change.to);
  }
  assert.notEqual(inputs[file], before, `fixture must change ${file}`);
  return verifyCiImage(inputs);
}

function assertInvalid(file, change, pattern) {
  assert.throws(() => verifyChanged(file, change), pattern);
}

test('the committed CI image definition passes and reports the pinned toolchain', () => {
  const result = verifyCiImage(currentInputs());
  assert.equal(result.baseImage, expectedBaseImage);
  assert.equal(result.postgresVersion, '17.11');
  assert.equal(result.nodeVersion, '24.18.0');
  assert.equal(result.pnpmVersion, '11.15.0');
  assert.equal(result.playwrightVersion, '1.64.1');
  assert.equal(result.python3YamlVersion, '6.0');
  for (const name of ['git', 'openssh-client', 'ca-certificates', 'curl', 'xz-utils', 'openssl', 'python3-yaml']) {
    assert.ok(result.aptPackages.includes(name), `the image preinstalls ${name}`);
  }
});

test('the verifier command exits successfully for the committed definition', () => {
  const output = execFileSync(process.execPath, ['scripts/ci/verify-ci-image.mjs'], { cwd: root, encoding: 'utf8' });
  assert.match(output, /^CI image definition verified: postgres:17\.11-bookworm, node 24\.18\.0, pnpm 11\.15\.0, playwright 1\.64\.1/m);
});

test('the verifier rejects missing inputs instead of passing vacuously', () => {
  assert.throws(() => verifyCiImage({}), /requires dockerfile content/);
  assert.throws(() => verifyCiImage({ ...currentInputs(), circleConfig: '' }), /requires circleConfig content/);
});

test('a different PostgreSQL base image fails', () => {
  assertInvalid('dockerfile', { from: 'FROM postgres:17.11-bookworm', to: 'FROM postgres:16-bookworm' }, /base image/);
  assertInvalid('dockerfile', { from: 'FROM postgres:17.11-bookworm', to: 'FROM postgres:latest' }, /base image/);
  assertInvalid('circleConfig', { from: 'image: postgres:17.11-bookworm', to: 'image: postgres:16-bookworm' }, /postgres:16-bookworm/);
});

test('Node drift between package.json, install-node.sh and the Dockerfile fails', () => {
  assertInvalid('packageJson', { from: '"node": "24.18.x"', to: '"node": "24.19.x"' }, /engines\.node/);
  assertInvalid('installNode', { from: 'node-v24.18.0-linux', to: 'node-v24.19.0-linux' }, /engines\.node/);
  assertInvalid('dockerfile', { from: 'ARG NODE_VERSION=24.18.0', to: 'ARG NODE_VERSION=24.19.0' }, /NODE_VERSION/);
  assertInvalid('dockerfile', { from: 'sha256sum -c --ignore-missing SHASUMS256.txt', to: 'sha256sum SHASUMS256.txt' }, /SHA-256/);
  assertInvalid('dockerfile', { from: 'SHASUMS256.txt', to: 'SHASUMS512.txt', replaceAll: true }, /SHASUMS256/);
  assertInvalid('dockerfile', { from: 'test "$(node --version)" = "v${NODE_VERSION}"', to: 'node --version' }, /node --version/);
});

test('pnpm drift and a missing version assertion fail', () => {
  assertInvalid('packageJson', { from: 'pnpm@11.15.0', to: 'pnpm@11.16.0' }, /PNPM_VERSION/);
  assertInvalid('dockerfile', { from: 'ARG PNPM_VERSION=11.15.0', to: 'ARG PNPM_VERSION=11.16.0' }, /PNPM_VERSION/);
  assertInvalid(
    'dockerfile',
    text => text.replaceAll('test "$(pnpm --version)" = "${PNPM_VERSION}"', 'true'),
    /pnpm --version/,
  );
});

test('Playwright drift, a download without OS dependencies or a missing launch probe fails', () => {
  assertInvalid('packageJson', { from: '"@playwright/test": "1.64.1"', to: '"@playwright/test": "1.65.0"' }, /PLAYWRIGHT_VERSION/);
  assertInvalid('dockerfile', { from: 'ARG PLAYWRIGHT_VERSION=1.64.1', to: 'ARG PLAYWRIGHT_VERSION=1.65.0' }, /PLAYWRIGHT_VERSION/);
  assertInvalid('dockerfile', { from: 'playwright install --with-deps chromium', to: 'playwright install chromium' }, /with-deps/);
  assertInvalid('dockerfile', { from: 'chromium.launch()', to: 'chromium.executablePath()' }, /chromium\.launch/);
  assertInvalid(
    'dockerfile',
    { from: `ENV PLAYWRIGHT_BROWSERS_PATH=${browserRoot}`, to: 'ENV PLAYWRIGHT_BROWSERS_PATH=/tmp/playwright-browsers' },
    /PLAYWRIGHT_BROWSERS_PATH/,
  );
});

test('a browser directory that stays world-writable or uses chmod 777 fails', () => {
  assertInvalid('dockerfile', { from: 'chmod -R a+rX,go-w /opt/playwright-browsers', to: 'chmod -R 777 /opt/playwright-browsers' }, /chmod 777/);
  assertInvalid('dockerfile', { from: 'chmod -R a+rX,go-w', to: 'chmod -R a+rwX' }, /world-writable/);
  assertInvalid('dockerfile', { from: 'chmod -R a+rX,go-w /opt/playwright-browsers', to: 'chmod -R u+rwX /opt/playwright-browsers' }, /readable without world write/);
});

test('literal secrets and moving image tags fail', () => {
  assertInvalid(
    'dockerfile',
    { from: 'ENV DEBIAN_FRONTEND=noninteractive', to: 'ENV DEBIAN_FRONTEND=noninteractive\nENV NPM_TOKEN=synthetic-canary' },
    /secret/,
  );
  assertInvalid(
    'dockerfile',
    { from: 'ARG NODE_VERSION=24.18.0', to: 'ARG NODE_VERSION=24.18.0\nENV REGISTRY_PASSWORD=synthetic-canary' },
    /secret/,
  );
  assertInvalid('circleConfig', { from: 'image: node:24.18.0-bookworm', to: 'image: node:latest' }, /:latest/);
  assertInvalid('circleConfig', { from: 'image: node:24.18.0-bookworm', to: 'image: node' }, /not version-pinned/);
});

test('a missing required package, apt cleanup or version assertion fails', () => {
  assertInvalid('dockerfile', { from: 'xz-utils openssl python3-yaml', to: 'xz-utils python3-yaml' }, /preinstall openssl/);
  assertInvalid('dockerfile', { from: 'git openssh-client ca-certificates curl', to: 'git ca-certificates curl' }, /preinstall openssh-client/);
  assertInvalid('dockerfile', text => text.replaceAll('/var/lib/apt/lists/*', '/var/lib/apt/partial'), /apt cache/);
  assertInvalid(
    'dockerfile',
    { from: '/usr/lib/postgresql/${POSTGRES_VERSION%%.*}/bin/postgres --version', to: '/usr/lib/postgresql/${POSTGRES_VERSION%%.*}/bin/psql --version' },
    /PostgreSQL server version/,
  );
  assertInvalid(
    'dockerfile',
    { from: "python3 -c 'import yaml; print(yaml.__version__)'", to: "python3 -c 'print(1)'" },
    /PyYAML/,
  );
  assertInvalid('dockerfile', { from: 'dpkg -s libssl3', to: 'dpkg -s zlib1g' }, /libssl3/);
});

test('a CircleCI job that installs a package the image lacks fails', () => {
  assertInvalid(
    'circleConfig',
    {
      from: 'apt-get install -y -qq git openssh-client ca-certificates curl xz-utils',
      to: 'apt-get install -y -qq git openssh-client ca-certificates curl xz-utils libicu72',
    },
    /libicu72/,
  );
});

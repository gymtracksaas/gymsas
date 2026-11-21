import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const expectedBaseImage = 'postgres:17.11-bookworm';
export const browserRoot = '/opt/playwright-browsers';

export const requiredAptPackages = Object.freeze([
  'ca-certificates',
  'curl',
  'git',
  'openssh-client',
  'openssl',
  'python3-yaml',
  'xz-utils',
]);

export const imageFiles = Object.freeze({
  dockerfile: 'docker/ci/Dockerfile',
  packageJson: 'package.json',
  circleConfig: '.circleci/config.yml',
  installNode: 'scripts/ci/install-node.sh',
});

const secretChecks = Object.freeze([
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key block'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, 'an AWS access key identifier'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'a GitHub token'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/https?:\/\/[^/\s:@]+:[^/\s@]+@/, 'credentials embedded in a URL'],
  [/^\s*(?:ENV|ARG)\s+\w*(?:TOKEN|SECRET|PASSWORD|CREDENTIAL)\w*\s*[= ]\s*(?!\$)\S+/im, 'a literal secret value'],
]);

function fail(message) {
  throw new Error(message);
}

function assertIncludes(text, fragment, message) {
  if (!text.includes(fragment)) fail(message);
}

function dockerfileArg(dockerfile, name) {
  const match = new RegExp(`^ARG\\s+${name}=(\\S+)$`, 'm').exec(dockerfile);
  if (!match) fail(`docker/ci/Dockerfile must declare ARG ${name}=<version>.`);
  return match[1];
}

function dockerfileBaseImage(dockerfile) {
  const images = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map(match => match[1]);
  if (images.length !== 1) fail('docker/ci/Dockerfile must declare exactly one FROM instruction.');
  return images[0];
}

function assertImageReferencePinned(reference, context) {
  if (reference === 'scratch') return;
  if (/@sha256:[a-f0-9]{64}$/.test(reference)) return;
  if (/:latest$/.test(reference)) fail(`${context} uses the moving :latest tag: ${reference}`);
  const lastSegment = reference.split('/').pop();
  if (!lastSegment.includes(':')) fail(`${context} is not version-pinned: ${reference}`);
}

function installNodeVersion(installNode) {
  const match = /node-v(\d+\.\d+\.\d+)-linux-\$\{arch\}/.exec(installNode);
  if (!match) fail('scripts/ci/install-node.sh must declare a node-vX.Y.Z-linux-${arch} archive.');
  return match[1];
}

function enginesAccept(engine, version) {
  const [major, minor] = version.split('.');
  const xRange = /^(\d+)\.(\d+)\.(?:x|\*)$/.exec(engine);
  if (xRange) return xRange[1] === major && xRange[2] === minor;
  if (/^\d+\.\d+\.\d+$/.test(engine)) return engine === version;
  fail(`package.json engines.node "${engine}" is not a supported pinned range; extend the verifier before changing it.`);
}

function aptPackages(text) {
  const packages = new Set();
  const joined = text.replace(/\\\r?\n\s*/g, ' ');
  for (const line of joined.split(/\r?\n/)) {
    const installed = /apt-get\s+install\s+(?:-[^\s]+\s+)*(.*?)(?:\s+&&|\s*;|$)/.exec(line);
    if (!installed) continue;
    for (const token of installed[1].split(/\s+/)) {
      if (!token || token.startsWith('-') || token.startsWith('#') || token.includes('$')) continue;
      packages.add(token);
    }
  }
  return packages;
}

function circleJobs(circleConfig) {
  const jobs = [];
  let section = '';
  let current = null;
  for (const line of circleConfig.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      section = /^jobs:/.test(line) ? 'jobs' : '';
      current = null;
      continue;
    }
    if (section !== 'jobs') continue;
    const header = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = { name: header[1], images: [], packages: new Set() };
      jobs.push(current);
      continue;
    }
    if (!current) continue;
    const image = /^\s+-?\s*image:\s*(\S+)\s*$/.exec(line);
    if (image) current.images.push(image[1].replace(/^["']|["']$/g, ''));
    for (const name of aptPackages(line)) current.packages.add(name);
  }
  if (jobs.length === 0) fail('.circleci/config.yml declares no jobs.');
  return jobs;
}

function assertNoSecrets(dockerfile) {
  for (const [pattern, description] of secretChecks) {
    if (pattern.test(dockerfile)) fail(`docker/ci/Dockerfile contains ${description}; secrets never belong in the image definition.`);
  }
}

function symbolicAddsOthersWrite(mode) {
  for (const segment of mode.split(',')) {
    const match = /^([ugoa]*)([+\-=])([rwxXst]*)$/.exec(segment);
    if (!match) continue;
    const [, classes, operator, permissions] = match;
    if (operator !== '+' && operator !== '=') continue;
    if (!permissions.includes('w')) continue;
    if (classes === '' || classes.includes('a') || classes.includes('o')) return true;
  }
  return false;
}

function assertNoWorldWritablePaths(dockerfile) {
  for (const match of dockerfile.matchAll(/chmod[^\n]*/g)) {
    const line = match[0];
    if (/(?:^|\s)0?777(?=\s|$)/.test(line)) {
      fail(`docker/ci/Dockerfile must not use chmod 777: ${line.trim()}`);
    }
    for (const octal of line.matchAll(/(?:^|\s)([0-7]{3,4})(?=\s|$)/g)) {
      if ((parseInt(octal[1], 8) & 0o002) !== 0) {
        fail(`docker/ci/Dockerfile must not make a path world-writable: ${line.trim()}`);
      }
    }
    for (const symbolic of line.matchAll(/(?:^|\s)([ugoa]*[+\-=][rwxXst]+)(?=\s|,|$)/g)) {
      if (symbolicAddsOthersWrite(symbolic[1])) {
        fail(`docker/ci/Dockerfile must not make a path world-writable: ${line.trim()}`);
      }
    }
  }
}

export function verifyCiImage({ dockerfile, packageJson, circleConfig, installNode } = {}) {
  for (const [name, content] of Object.entries({ dockerfile, packageJson, circleConfig, installNode })) {
    if (typeof content !== 'string' || content.length === 0) {
      fail(`The CI image verifier requires ${name} content.`);
    }
  }

  const baseImage = dockerfileBaseImage(dockerfile);
  if (baseImage !== expectedBaseImage) {
    fail(`docker/ci/Dockerfile base image ${baseImage} does not match ${expectedBaseImage}.`);
  }
  assertImageReferencePinned(baseImage, 'docker/ci/Dockerfile base image');
  assertNoSecrets(dockerfile);
  assertNoWorldWritablePaths(dockerfile);

  const pkg = JSON.parse(packageJson);
  const engine = pkg.engines?.node;
  if (typeof engine !== 'string') fail('package.json must declare engines.node.');
  const nodeVersion = installNodeVersion(installNode);
  if (!enginesAccept(engine, nodeVersion)) {
    fail(`package.json engines.node "${engine}" does not accept the installed Node ${nodeVersion}.`);
  }
  if (dockerfileArg(dockerfile, 'NODE_VERSION') !== nodeVersion) {
    fail(`docker/ci/Dockerfile NODE_VERSION does not match scripts/ci/install-node.sh ${nodeVersion}.`);
  }
  assertIncludes(dockerfile, 'node-v${NODE_VERSION}-linux-', 'docker/ci/Dockerfile must build the pinned Node archive name from NODE_VERSION.');
  assertIncludes(dockerfile, 'https://nodejs.org/dist/v${NODE_VERSION}/', 'docker/ci/Dockerfile must download Node from nodejs.org for NODE_VERSION.');
  assertIncludes(dockerfile, 'SHASUMS256.txt', 'docker/ci/Dockerfile must verify Node against nodejs.org SHASUMS256.txt.');
  assertIncludes(dockerfile, 'sha256sum -c --ignore-missing SHASUMS256.txt', 'docker/ci/Dockerfile must check the Node archive SHA-256 against SHASUMS256.txt before extracting it.');
  assertIncludes(dockerfile, 'test "$(node --version)" = "v${NODE_VERSION}"', 'docker/ci/Dockerfile must assert the installed node --version.');

  const packageManager = pkg.packageManager;
  const manager = /^pnpm@(\d+\.\d+\.\d+)$/.exec(packageManager ?? '');
  if (!manager) fail('package.json must declare packageManager "pnpm@<exact version>".');
  if (dockerfileArg(dockerfile, 'PNPM_VERSION') !== manager[1]) {
    fail(`docker/ci/Dockerfile PNPM_VERSION does not match package.json packageManager ${manager[1]}.`);
  }
  assertIncludes(dockerfile, 'corepack prepare "pnpm@${PNPM_VERSION}" --activate', 'docker/ci/Dockerfile must activate pnpm through corepack at PNPM_VERSION.');
  assertIncludes(dockerfile, 'test "$(pnpm --version)" = "${PNPM_VERSION}"', 'docker/ci/Dockerfile must assert the installed pnpm --version.');

  const playwrightVersion = pkg.devDependencies?.['@playwright/test'];
  if (typeof playwrightVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(playwrightVersion)) {
    fail('package.json must pin devDependencies["@playwright/test"] to an exact version.');
  }
  if (dockerfileArg(dockerfile, 'PLAYWRIGHT_VERSION') !== playwrightVersion) {
    fail(`docker/ci/Dockerfile PLAYWRIGHT_VERSION does not match package.json @playwright/test ${playwrightVersion}.`);
  }
  assertIncludes(dockerfile, '@playwright/test@${PLAYWRIGHT_VERSION}', 'docker/ci/Dockerfile must install @playwright/test at PLAYWRIGHT_VERSION.');
  assertIncludes(dockerfile, 'playwright install --with-deps chromium', 'docker/ci/Dockerfile must install Chromium with --with-deps so its OS libraries are present.');
  assertIncludes(dockerfile, `PLAYWRIGHT_BROWSERS_PATH=${browserRoot}`, `docker/ci/Dockerfile must set PLAYWRIGHT_BROWSERS_PATH=${browserRoot}.`);
  assertIncludes(dockerfile, 'chromium.launch()', 'docker/ci/Dockerfile must run chromium.launch() during the build.');
  const installIndex = dockerfile.indexOf('playwright install --with-deps chromium');
  const chmodIndex = dockerfile.indexOf('chmod -R a+rX');
  const probeIndex = dockerfile.indexOf('chromium.launch()');
  if (chmodIndex < 0) fail(`docker/ci/Dockerfile must make ${browserRoot} readable without world write access.`);
  if (!(installIndex < chmodIndex && chmodIndex < probeIndex)) {
    fail('docker/ci/Dockerfile must install Chromium, then set its permissions, then verify the launch.');
  }
  assertIncludes(dockerfile, 'rm -rf /var/lib/apt/lists/*', 'docker/ci/Dockerfile must clean the apt cache after installing packages.');

  const packages = aptPackages(dockerfile);
  for (const name of requiredAptPackages) {
    if (!packages.has(name)) fail(`docker/ci/Dockerfile must preinstall ${name}.`);
  }

  if (dockerfileArg(dockerfile, 'POSTGRES_VERSION') !== baseImage.split(':')[1].replace('-bookworm', '')) {
    fail('docker/ci/Dockerfile POSTGRES_VERSION does not match the base image tag.');
  }
  assertIncludes(dockerfile, '/usr/lib/postgresql/${POSTGRES_VERSION%%.*}/bin/postgres --version', 'docker/ci/Dockerfile must assert the PostgreSQL server version.');
  assertIncludes(dockerfile, 'test "$(python3 -c \'import yaml; print(yaml.__version__)\')" = "${PYTHON3_YAML_VERSION}"', 'docker/ci/Dockerfile must assert the PyYAML version that python3-yaml provides.');
  assertIncludes(dockerfile, 'dpkg -s openssl', 'docker/ci/Dockerfile must assert the installed openssl package version.');
  assertIncludes(dockerfile, 'dpkg -s libssl3', 'docker/ci/Dockerfile must assert openssl matches the base image libssl3 version.');

  const jobs = circleJobs(circleConfig);
  const images = jobs.flatMap(job => job.images);
  if (images.length === 0) fail('.circleci/config.yml declares no job images.');
  for (const image of images) assertImageReferencePinned(image, 'CircleCI job image');
  const postgresImages = images.filter(image => image.startsWith('postgres:'));
  for (const image of postgresImages) {
    if (image !== baseImage) fail(`CircleCI job image ${image} does not match docker/ci/Dockerfile ${baseImage}.`);
  }
  const ciImageJobs = jobs.filter(job => job.images.some(image => image === baseImage || /@sha256:[a-f0-9]{64}$/.test(image)));
  if (ciImageJobs.length === 0) {
    fail('.circleci/config.yml has no job that runs on the CI image tag or a digest-pinned CI image.');
  }
  for (const job of ciImageJobs) {
    for (const name of job.packages) {
      if (!packages.has(name)) {
        fail(`CircleCI job ${job.name} installs ${name} at run time, but docker/ci/Dockerfile does not preinstall it.`);
      }
    }
  }

  return Object.freeze({
    baseImage,
    nodeVersion,
    pnpmVersion: manager[1],
    playwrightVersion,
    postgresVersion: dockerfileArg(dockerfile, 'POSTGRES_VERSION'),
    python3YamlVersion: dockerfileArg(dockerfile, 'PYTHON3_YAML_VERSION'),
    aptPackages: Object.freeze([...packages].sort()),
    circleImages: Object.freeze(images),
  });
}

export function loadRepositoryInputs(root = repositoryRoot) {
  const read = path => readFileSync(join(root, path), 'utf8');
  return {
    dockerfile: read(imageFiles.dockerfile),
    packageJson: read(imageFiles.packageJson),
    circleConfig: read(imageFiles.circleConfig),
    installNode: read(imageFiles.installNode),
  };
}

export function main(root = repositoryRoot) {
  return verifyCiImage(loadRepositoryInputs(root));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = main();
    process.stdout.write(
      `CI image definition verified: ${result.baseImage}, node ${result.nodeVersion}, pnpm ${result.pnpmVersion}, `
      + `playwright ${result.playwrightVersion}, python3-yaml ${result.python3YamlVersion}.\n`,
    );
  } catch (error) {
    process.stderr.write(`CI_IMAGE_INVALID: ${error.message}\n`);
    process.exitCode = 1;
  }
}

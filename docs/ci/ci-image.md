# Pinned CI image: definition, verifier and rollout

CircleCI's PostgreSQL jobs (`database-validation`, `member-browser-validation`, `candidate-catalog`) start from `postgres:17.11-bookworm` and then reinstall their toolchain on every run: apt packages, a verified Node tarball, corepack/pnpm, and for the browser journey Chromium plus its OS shared libraries. [`docker/ci/Dockerfile`](../../docker/ci/Dockerfile) bakes that toolchain into one pinned image. [`scripts/ci/verify-ci-image.mjs`](../../scripts/ci/verify-ci-image.mjs) statically cross-checks the definition against `package.json`, `scripts/ci/install-node.sh` and `.circleci/config.yml`; its tests run with the rest of the delivery suite.

Status: the definition and verifier are committed. **No image is published yet and `.circleci/config.yml` is unchanged.** The image build, registry push and digest pinning are owner actions; the follow-up diff in [Rollout](#rollout-swap-the-jobs-to-the-pinned-digest) is applied only after a digest exists.

## Why the base image is not enough

The stock `postgres:17.11-bookworm` image has PostgreSQL 17.11 but no browser runtime. `playwright install chromium` only downloads the browser binary; the binary still links against Debian shared libraries the image never installs. A job that downloads Chromium and then probes `chromium.launch()` fails immediately with a loader error such as:

```text
error while loading shared libraries: libnss3.so: cannot open shared object file
```

The missing set includes `libnss3`, `libnspr4`, `libatk-1.0-0`, `libatk-bridge2.0-0`, `libcups2`, `libdrm2`, `libgbm1`, `libxkbcommon0`, `libxcomposite1`, `libxdamage1`, `libxfixes3`, `libxrandr2`, `libpango-1.0-0`, `libcairo2`, `libasound2` and their dependencies. `playwright install --with-deps chromium` is what installs them, through apt, and it needs root. That is why the existing browser job installs the dependencies *before* its launch probe, and why a launch-first probe on the bare image cannot work: the probe fails before any test runs, regardless of whether the browser was downloaded.

The image therefore runs `playwright install --with-deps chromium` once and keeps the result in `/opt/playwright-browsers`, then proves the result with a build-time `chromium.launch()` executed as the unprivileged `postgres` account. The directory is installed as root but read for everyone and never world-writable (`chmod -R a+rX,go-w`), because the Member journey runs as the same unprivileged account while the install runs as root. A launch probe as `postgres` therefore proves both the shared libraries and the permissions.

The image does not bake application dependencies: each job still runs `pnpm install --frozen-lockfile`, so the reviewed lockfile decides the dependency set. The `/opt/playwright` package inside the image exists only for the build-time probe; jobs resolve `@playwright/test` from their own install.

## What is pinned, and where the pin comes from

| Component | Pinned value | Source of truth | Build-time enforcement |
|---|---|---|---|
| Base image | `postgres:17.11-bookworm` | the job image today | `FROM` check plus `POSTGRES_VERSION` match |
| PostgreSQL | 17.11 | base image tag | `postgres --version` must print `postgres (PostgreSQL) 17.11 …` |
| Node | 24.18.0 | `package.json` `engines.node` and `scripts/ci/install-node.sh` | tarball downloaded from nodejs.org and verified against `SHASUMS256.txt`, then `node --version` asserted |
| pnpm | 11.15.0 | `package.json` `packageManager` | `corepack prepare pnpm@${PNPM_VERSION} --activate`, then `pnpm --version` asserted |
| Playwright / Chromium | `@playwright/test` 1.64.1 | `package.json` `devDependencies` | exact package installed, version asserted, Chromium launched as `postgres` |
| PyYAML via `python3-yaml` | 6.0 (upstream) | Debian bookworm | `yaml.__version__` asserted |
| OpenSSL | base image build | `openssl` and `libssl3` packages | the installed `openssl` package must equal the base image's `libssl3` version, and `openssl version` is printed |

The apt package revisions themselves come from the base image tag. The build asserts and prints the resolved component versions, the `dpkg-query` command below records the installed apt revisions, and the published image is pinned by digest, so the whole OS layer is fixed by one digest rather than by per-package guesses.

`node scripts/ci/verify-ci-image.mjs` fails when the Dockerfile's base image, tool versions, required OS tools, `--with-deps` Chromium install, permission handling, or version assertions drift from `package.json`, `install-node.sh` and the CircleCI job definitions. It also rejects literal secrets, any `chmod 777` or world-writable mode, and unpinned `:latest` or untagged references. It does not prove that a published digest was built from this file; the owner records the build and digest in the MR.

Focused checks:

```bash
node scripts/ci/verify-ci-image.mjs
node --test scripts/ci/verify-ci-image.test.mjs
```

`pnpm test:delivery` also runs `scripts/ci/*.test.mjs`, so `delivery-validation` catches definition drift on every push once the files are merged.

## Owner: build, verify, tag and publish

Use a registry the CircleCI project can pull from. Docker credentials stay in the owner's local Docker configuration and in CircleCI project settings; never in the repository, the Dockerfile, this guide or a command output. Substitute the registry and repository for the placeholders.

```bash
export CI_IMAGE_REPOSITORY='<registry>/<namespace>/gymtrack-ci'
export CI_IMAGE_TAG='postgres17.11-node24.18.0-pnpm11.15.0-pw1.64.1'

node scripts/ci/verify-ci-image.mjs

docker build --pull \
  --file docker/ci/Dockerfile \
  --tag "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG" \
  docker/ci

docker run --rm --entrypoint /bin/bash "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG" -c '
  /usr/lib/postgresql/17/bin/postgres --version &&
  node --version &&
  pnpm --version &&
  openssl version &&
  python3 -c "import yaml; print(yaml.__version__)"
'

docker run --rm --user postgres --entrypoint /bin/bash "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG" -c '
  node -e "const {chromium}=require(\"/opt/playwright/node_modules/@playwright/test\");(async()=>{const b=await chromium.launch();await b.close();})()"
'

docker run --rm --entrypoint /bin/bash "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG" -c \
  'dpkg-query -W git openssh-client ca-certificates curl xz-utils openssl python3-yaml'

docker push "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG"

docker buildx imagetools inspect "$CI_IMAGE_REPOSITORY:$CI_IMAGE_TAG" \
  --format '{{json .Manifest.Digest}}'
```

The build needs outbound access to nodejs.org, the npm registry and the Debian mirrors; it needs no application credential. Record the emitted `sha256:` digest. The tag is a human-readable label and may be replaced; the digest is the pin.

Then grant the CircleCI project pull access in project settings (Docker credentials for the private registry). Do not put the credential in the config.

## Rollout: swap the jobs to the pinned digest

These are the only application files the rollout touches. Define `$CI_IMAGE_REF` as the digest-pinned reference, for example `registry.example/gymtrack-ci@sha256:<64-hex-digest>`, and substitute it literally before committing; CircleCI YAML has no variable interpolation for job images.

### `.circleci/config.yml`

```diff
@@ database-validation @@
     docker:
-      - image: postgres:17.11-bookworm
+      - image: $CI_IMAGE_REF
     resource_class: small
     working_directory: /workspace/gymtrack
     steps:
-      - run:
-          name: Install checkout tools
-          command: |
-            set -eu
-            apt-get update -qq
-            apt-get install -y -qq git openssh-client ca-certificates
       - checkout
       - run:
           name: Verify checkout revision
@@
       - run:
           name: Install pinned application toolchain
           command: |
             set -eu
-            apt-get update -qq
-            apt-get install -y -qq curl xz-utils ca-certificates openssl
-            bash scripts/ci/install-node.sh
-            corepack enable
-            corepack prepare pnpm@11.15.0 --activate
+            test "$(node --version)" = "v24.18.0"
             test "$(pnpm --version)" = "11.15.0"
             pnpm config set store-dir /tmp/pnpm-store
```

```diff
@@ member-browser-validation @@
-    retention:
-      caches: 7d
     parameters:
       cache_scope:
         type: enum
@@
     docker:
-      - image: postgres:17.11-bookworm
+      - image: $CI_IMAGE_REF
     resource_class: medium
     working_directory: /workspace/gymtrack
     steps:
-      - run:
-          name: Install checkout tools
-          command: |
-            set -eu
-            apt-get update -qq
-            apt-get install -y -qq git openssh-client ca-certificates curl xz-utils
       - checkout
       - run:
           name: Verify checkout revision
@@
       - run:
           name: Install pinned application toolchain
           command: |
             set -eu
-            bash scripts/ci/install-node.sh
-            corepack enable
-            corepack prepare pnpm@11.15.0 --activate
+            test "$(node --version)" = "v24.18.0"
             test "$(pnpm --version)" = "11.15.0"
             pnpm config set store-dir /tmp/pnpm-store
@@
       - run:
           name: Install frozen application dependencies
           command: pnpm install --frozen-lockfile
-      - run:
-          name: Identify browser cache version
-          command: node -p "require('@playwright/test/package.json').version" > /tmp/member-playwright-version
-      - restore_cache:
-          keys:
-            - chromium-v1-<< parameters.cache_scope >>-{{ .Branch }}-postgres17.11-bookworm-{{ arch }}-{{ checksum "/tmp/member-playwright-version" }}
       - run:
-          name: Install browser and PostgreSQL prerequisites
+          name: Verify browser and PostgreSQL prerequisites
           command: |
             set -eu
             test -x /usr/lib/postgresql/17/bin/initdb
             test -x /usr/lib/postgresql/17/bin/pg_ctl
             test -x /usr/lib/postgresql/17/bin/psql
-            timeout --signal=TERM --kill-after=30s 25m env \
-              DEBIAN_FRONTEND=noninteractive \
-              PLAYWRIGHT_BROWSERS_PATH=/tmp/playwright-browsers \
-              pnpm exec playwright install --with-deps chromium </dev/null
-            PLAYWRIGHT_BROWSERS_PATH=/tmp/playwright-browsers node -e "const {chromium}=require('@playwright/test'); (async()=>{const browser=await chromium.launch(); await browser.close();})().catch(error=>{console.error(error);process.exitCode=1;});"
+            timeout --signal=TERM --kill-after=30s 5m \
+              node -e "const {chromium}=require('@playwright/test'); (async()=>{const browser=await chromium.launch(); await browser.close();})().catch(error=>{console.error(error);process.exitCode=1;});"
-          no_output_timeout: 20m
-      - save_cache:
-          key: chromium-v1-<< parameters.cache_scope >>-{{ .Branch }}-postgres17.11-bookworm-{{ arch }}-{{ checksum "/tmp/member-playwright-version" }}
-          paths:
-            - /tmp/playwright-browsers
@@
             runuser -u postgres -- env \
               HOME=/tmp/member-browser-home \
-              PLAYWRIGHT_BROWSERS_PATH=/tmp/playwright-browsers \
+              PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers \
               E2E_ARTIFACT_ROOT=/tmp/member-browser-artifacts \
               timeout --signal=TERM --kill-after=30s 45m \
               bash tests/e2e/member-permissions/run.sh
```

```diff
@@ candidate-catalog @@
     docker:
-      - image: postgres:17.11-bookworm
+      - image: $CI_IMAGE_REF
     resource_class: small
     working_directory: /workspace/gymtrack
     steps:
-      - run:
-          name: Install checkout tools
-          command: |
-            set -eu
-            apt-get update -qq
-            apt-get install -y -qq git openssh-client ca-certificates
       - checkout
       - run:
           name: Verify checkout revision
@@
       - run:
           name: Install pinned application toolchain
           command: |
             set -eu
-            apt-get update -qq
-            apt-get install -y -qq curl xz-utils ca-certificates
-            bash scripts/ci/install-node.sh
-            corepack enable
-            corepack prepare pnpm@11.15.0 --activate
+            test "$(node --version)" = "v24.18.0"
             test "$(pnpm --version)" = "11.15.0"
             pnpm config set store-dir /tmp/pnpm-store
```

`web-validation`, `api-unit-validation`, `api-e2e-validation` and `delivery-validation` keep `node:24.18.0-bookworm`. `delivery-validation` also keeps its `apt-get install -y -qq python3-yaml` step: that job does not run on the CI image, so the package is still needed there. If the owner later moves it to `$CI_IMAGE_REF`, that one apt step is removed as well, and the `delivery-validation` assertion in `scripts/tests/ci-config.test.mjs` changes with it.

### `scripts/tests/ci-config.test.mjs`

```diff
@@ job images @@
   for (const name of ['web-validation', 'api-unit-validation', 'api-e2e-validation', 'delivery-validation']) {
     assert.equal(circle.jobs[name].docker[0].image, 'node:24.18.0-bookworm');
   }
 
+  const pinnedImage = /@sha256:[a-f0-9]{64}$/;
   const browser = circle.jobs['member-browser-validation'];
-  assert.equal(browser.docker[0].image, 'postgres:17.11-bookworm',
-    'the browser journey reuses the PostgreSQL image that supplies the runner prerequisites');
+  assert.match(browser.docker[0].image, pinnedImage,
+    'the browser journey runs on the digest-pinned CI image');
 
   const db = circle.jobs['database-validation'];
-  assert.equal(db.docker[0].image, 'postgres:17.11-bookworm');
+  assert.match(db.docker[0].image, pinnedImage);
+  assert.match(circle.jobs['candidate-catalog'].docker[0].image, pinnedImage);
   assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
-  assert.ok(db.steps.findIndex(step => step.run?.command.includes('git openssh-client')) < db.steps.indexOf('checkout'));
+  assert.doesNotMatch(JSON.stringify(db), /apt-get install/,
+    'the image supplies the checkout tools');
```

```diff
@@ member-browser prerequisites @@
-  // Prerequisites are declared and checked, not assumed from the image.
+  // The image supplies the browser runtime; the job proves it still launches.
   assert.match(commands, /\/usr\/lib\/postgresql\/17\/bin\/initdb/);
   assert.match(commands, /\/usr\/lib\/postgresql\/17\/bin\/pg_ctl/);
-  assert.match(commands, /pnpm exec playwright install --with-deps chromium/,
-    'the browser runtime is installed explicitly');
+  assert.doesNotMatch(commands, /pnpm exec playwright install/,
+    'the job must not reinstall the browser the image provides');
 
-  const prereqStep = job.steps.find(step => step.run?.command.includes('playwright install --with-deps chromium'));
+  const prereqStep = job.steps.find(step => step.run?.command.includes('await chromium.launch()'));
   assert.ok(prereqStep, 'the job has a prerequisite step');
-  assert.equal(prereqStep.run.no_output_timeout, '20m');
@@
-  assert.match(prereqStep.run.command, /timeout --signal=TERM --kill-after=30s 25m env/,
-    'the prerequisite command carries a supported 25m deadline');
-  assert.match(prereqStep.run.command, /DEBIAN_FRONTEND=noninteractive/);
-  assert.match(prereqStep.run.command, /playwright install --with-deps chromium <\/dev\/null/);
+  assert.match(prereqStep.run.command, /timeout --signal=TERM --kill-after=30s 5m/,
+    'the launch probe carries a bounded deadline');
```

```diff
@@ runner environment @@
-  assert.match(runnerStep.run.command, /PLAYWRIGHT_BROWSERS_PATH=\/tmp\/playwright-browsers/);
+  assert.match(runnerStep.run.command, /PLAYWRIGHT_BROWSERS_PATH=\/opt\/playwright-browsers/);
```

```diff
@@ cache writers @@
+-test('cache writers store only the pnpm store and versioned browser downloads', () => {
++test('the pnpm store is the only cache writer', () => {
-  assert.equal(saves.length, 2);
+  assert.equal(saves.length, 1);
@@
-  const browser = circle.jobs['member-browser-validation'];
-  const browserSave = saves.find(value => value.name === 'member-browser-validation').step.save_cache;
-  const browserRestore = browser.steps.find(item => item.restore_cache?.keys[0].startsWith('chromium-v1')).restore_cache;
-  assert.deepEqual(browserSave.paths, ['/tmp/playwright-browsers']);
-  assert.deepEqual(browserRestore.keys, [browserSave.key]);
-  assert.match(browserSave.key, /cache_scope.*\.Branch.*postgres17\.11-bookworm.*arch.*checksum "\/tmp\/member-playwright-version"/);
-  assert.match(commandsOf(browser), /require\('@playwright\/test\/package\.json'\)\.version/);
-  assert.match(commandsOf(browser), /await chromium\.launch\(\)/);
-  const readiness = browser.steps.findIndex(item => item.run?.command.includes('await chromium.launch()'));
-  assert.ok(browser.steps.findIndex(item => item.save_cache) > readiness);
-  assert.deepEqual(browser.retention, { caches: '7d' });
   for (const name of Object.keys(circle.jobs)) {
-    if (['web-validation', 'member-browser-validation'].includes(name)) continue;
+    if (name === 'web-validation') continue;
     assert.equal(circle.jobs[name].retention, undefined,
       `${name} does not write the cache, so it declares no retention`);
   }
```

### Rollout order

1. Publish the image and record its digest.
2. Apply the config diff with the digest substituted for `$CI_IMAGE_REF`.
3. Apply the test diff.
4. Run `node scripts/ci/verify-ci-image.mjs`, `node --test scripts/ci/verify-ci-image.test.mjs` and the config test, then push.
5. The branch pipeline pulls the digest-pinned image; the Member browser job's launch probe is the runtime evidence that the baked browser works on that image. A missing pull credential or a stale digest fails the job before any test, which is the intended failure mode.

## Boundaries

- The image is CI-only. It is not an application runtime, a deployment artifact or a database backup source, and it does not carry credentials, organization data or provider configuration.
- The base tag (`postgres:17.11-bookworm`) remains the source definition. Publishing a digest does not change the Dockerfile; it pins what the jobs pull.
- Do not replace the digest with a moving tag to make a pull work, and do not relax the verifier or the permission checks to obtain a green build.

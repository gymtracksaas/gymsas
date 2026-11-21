FROM postgres:17.11-bookworm

SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

ARG POSTGRES_VERSION=17.11
ARG NODE_VERSION=24.18.0
ARG PNPM_VERSION=11.15.0
ARG PLAYWRIGHT_VERSION=1.64.1
ARG PYTHON3_YAML_VERSION=6.0

ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git openssh-client ca-certificates curl xz-utils openssl python3-yaml \
 && rm -rf /var/lib/apt/lists/*

RUN set -euo pipefail; \
    case "$(dpkg --print-architecture)" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) printf 'unsupported architecture: %s\n' "$(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    work="$(mktemp -d)"; \
    trap 'rm -rf "$work"' EXIT; \
    archive="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    curl --proto '=https' --proto-redir '=https' -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${archive}" -o "$work/${archive}"; \
    curl --proto '=https' --proto-redir '=https' -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -o "$work/SHASUMS256.txt"; \
    (cd "$work"; sha256sum -c --ignore-missing SHASUMS256.txt); \
    tar -xJf "$work/${archive}" -C /usr/local --strip-components=1; \
    node --version

RUN corepack enable \
 && corepack prepare "pnpm@${PNPM_VERSION}" --activate \
 && test "$(pnpm --version)" = "${PNPM_VERSION}"

RUN set -euo pipefail; \
    mkdir -p /opt/playwright; \
    printf '{"private":true}\n' > /opt/playwright/package.json; \
    npm install --prefix /opt/playwright --no-audit --no-fund --save-exact "@playwright/test@${PLAYWRIGHT_VERSION}"; \
    test "$(node -p "require('/opt/playwright/node_modules/@playwright/test/package.json').version")" = "${PLAYWRIGHT_VERSION}"; \
    /opt/playwright/node_modules/.bin/playwright install --with-deps chromium; \
    npm cache clean --force; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb; \
    chmod -R a+rX,go-w /opt/playwright-browsers; \
    runuser -u postgres -- node -e "const { chromium } = require('/opt/playwright/node_modules/@playwright/test'); (async () => { const browser = await chromium.launch(); await browser.close(); })().catch(error => { console.error(error); process.exitCode = 1; });"

RUN set -euo pipefail; \
    postgres_version="$(/usr/lib/postgresql/${POSTGRES_VERSION%%.*}/bin/postgres --version)"; \
    case "$postgres_version" in \
      "postgres (PostgreSQL) ${POSTGRES_VERSION} "*) ;; \
      *) printf 'unexpected PostgreSQL: %s\n' "$postgres_version" >&2; exit 1 ;; \
    esac; \
    test "$(node --version)" = "v${NODE_VERSION}"; \
    test "$(pnpm --version)" = "${PNPM_VERSION}"; \
    test "$(python3 -c 'import yaml; print(yaml.__version__)')" = "${PYTHON3_YAML_VERSION}"; \
    test "$(dpkg -s openssl | grep -m1 '^Version:')" = "$(dpkg -s libssl3 | grep -m1 '^Version:')"; \
    printf 'postgres %s\nnode %s\npnpm %s\nopenssl %s\npython3-yaml %s\n' \
      "$postgres_version" "$(node --version)" "$(pnpm --version)" "$(openssl version)" "${PYTHON3_YAML_VERSION}"

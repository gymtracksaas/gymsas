#!/usr/bin/env bash
# Pinned tool installation for the future ops/delivery-policy runner.
# Versions and checksums are recorded in policy-installation.manifest.json.
# This script performs no secret, migration or publication action.
# It must run only in the reviewed policy-installation context (as root for
# /usr/local/bin), never from a candidate-controlled checkout or PATH.
set -euo pipefail
PATH=/usr/local/bin:/usr/bin:/bin
export PATH
case "$(uname -m)" in
  x86_64) arch=amd64; checksum=e5bec3346a873ae91d871550f3e698c1aad962aff462a080e40f25fde17fef6b ;;
  aarch64) arch=arm64; checksum=53b0abacd38ef1b12a66d6c100956691b9cefce018d91f81e73ddf7438b94d77 ;;
  *) echo 'Unsupported runner architecture for pinned SOPS.'; exit 1 ;;
esac
curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location \
  "https://github.com/getsops/sops/releases/download/v3.13.3/sops-v3.13.3.linux.${arch}" \
  -o /usr/local/bin/sops
printf '%s  %s\n' "$checksum" /usr/local/bin/sops | sha256sum -c -
chmod 0755 /usr/local/bin/sops
# --ignore-scripts: candidate package hooks must not run during privileged install.
npm install --global --ignore-scripts vercel@54.14.5

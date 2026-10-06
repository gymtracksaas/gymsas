#!/usr/bin/env bash
# Installs the pinned SonarQube CLI release for the current developer machine.
#
# Constraints this script deliberately keeps:
#   - no sudo, no shell-profile edits, nothing written outside a user-owned path
#   - no token of any kind is embedded, accepted, or required; `sonar auth login`
#     is the developer's own separate manual step
#   - the download is verified against the checksum published alongside the
#     asset on the official artifact server, and fails closed if that
#     checksum cannot be fetched
#
# SONAR_USER_HOME is NOT set or overridden here: the CLI's own default
# (~/.sonar) is correct and callers may rely on it.
set -euo pipefail

readonly ARTIFACT_BASE_URL='https://binaries.sonarsource.com/Distribution/sonarqube-cli'
readonly HTTPS_ONLY='=https'

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
version_file="$repo_root/.sonarqube-cli-version"

# The official standalone-install location. SONAR_CLI_HOME only exists so the
# installer can be exercised somewhere disposable during review.
install_root="${SONAR_CLI_HOME:-$HOME/.local/share/sonarqube-cli}"
install_dir="$install_root/bin"
install_path="$install_dir/sonar"

fail() {
  printf 'install-sonar: %s\n' "$1" >&2
  exit "${2:-1}"
}

cdn_platform() {
  # These names are the published asset names. `linux-x86-64` (not `linux-x64`)
  # is what exists on the artifact server; a wrong guess yields a 403.
  case "$(uname -m)" in
    aarch64 | arm64) printf 'linux-arm64' ;;
    x86_64 | amd64) printf 'linux-x86-64' ;;
    *) printf '' ;;
  esac
}

# Usage: fetch <url> [extra curl args...]
fetch() {
  local url="$1"
  shift
  curl --proto "$HTTPS_ONLY" --proto-redir "$HTTPS_ONLY" --fail --silent --show-error \
    --location --retry 3 --retry-delay 1 --retry-connrefused --connect-timeout 20 "$url" "$@"
}

# Global so the EXIT trap can always resolve it, including after `main` returns.
download_work=''

# The pinned file records the released version (what `sonar --version` prints).
# The artifact server only publishes assets under the full build id
# (1.9.0.15656), and the short form 1.9.0 is rejected with HTTP 403, so the pin
# must be resolved to a build id that still belongs to the pinned release.
resolve_build_version() {
  local pinned="$1" candidate
  candidate="${SONARQUBE_CLI_APPROVED_VERSION:-}"
  if [[ -z "$candidate" ]]; then
    candidate="$(fetch "$ARTIFACT_BASE_URL/stable.version" | tr -d '[:space:]')" \
      || fail "could not read the released version from $ARTIFACT_BASE_URL/stable.version; cannot resolve the pinned build."
  fi
  [[ "$candidate" =~ ^[0-9]+(\.[0-9]+)+$ ]] \
    || fail "resolved build version '$candidate' is not a numeric version; refusing to install."
  [[ "$candidate" == "$pinned."* ]] \
    || fail "released build '$candidate' is not a build of pinned release '$pinned'. Update .sonarqube-cli-version deliberately, or set SONARQUBE_CLI_APPROVED_VERSION to a '$pinned.*' build."
  printf '%s' "$candidate"
}

installed_version() {
  [[ -x "$install_path" ]] || return 1
  "$install_path" --version 2>/dev/null | tr -d '[:space:]'
}

pinned_version() {
  [[ -f "$version_file" ]] \
    || fail "missing $version_file; the pinned CLI release is part of the repository."
  local pinned
  pinned="$(tr -d '[:space:]' <"$version_file")"
  [[ "$pinned" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || fail ".sonarqube-cli-version holds '$pinned', which is not a released x.y.z version."
  printf '%s' "$pinned"
}

main() {
  local pinned current
  pinned="$(pinned_version)"

  if current="$(installed_version)" && [[ "$current" == "$pinned" ]]; then
    printf 'SonarQube CLI %s already installed at %s\n' "$pinned" "$install_path"
    printf 'Nothing to download.\n'
    return 0
  fi

  local platform build asset_base asset_url checksum_url checksum_file expected actual
  platform="$(cdn_platform)"
  [[ -n "$platform" ]] \
    || fail "unsupported platform '$(uname -m)'. This installer supports Linux x86_64/amd64 and aarch64/arm64 only; nothing was installed."

  build="$(resolve_build_version "$pinned")"
  asset_base="sonarqube-cli-${build}-${platform}"
  asset_url="$ARTIFACT_BASE_URL/$build/linux/$asset_base.bin"
  checksum_url="$asset_url.sha256"

  mkdir -p "$install_dir"
  # Same filesystem as the destination so the final move is an atomic rename.
  download_work="$(mktemp -d "$install_dir/.download.XXXXXX")"
  trap 'rm -rf "$download_work"' EXIT
  local work="$download_work"

  printf 'Downloading SonarQube CLI %s (build %s, %s)\n  %s\n' "$pinned" "$build" "$platform" "$asset_url"
  fetch "$asset_url" -o "$work/$asset_base.bin" \
    || fail "download failed: $asset_url. Nothing was installed."

  # Fail closed. An unverifiable download is not an installable download.
  printf 'Verifying published SHA256\n  %s\n' "$checksum_url"
  fetch "$checksum_url" -o "$work/$asset_base.bin.sha256" \
    || fail "could not fetch the published SHA256 from $checksum_url. Refusing to install an unverifiable binary."
  expected="$(awk '{print $1; exit}' "$work/$asset_base.bin.sha256")"
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] \
    || fail "the published SHA256 file does not contain a 64-character hex digest. Refusing to install an unverifiable binary."

  actual="$(sha256sum "$work/$asset_base.bin" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] \
    || fail "SHA256 mismatch for the downloaded binary (expected $expected, got $actual). Nothing was installed."
  printf 'SHA256 verified against the published checksum.\n'

  chmod 0755 "$work/$asset_base.bin"
  mv -f "$work/$asset_base.bin" "$install_path"

  current="$(installed_version)" || fail "installed binary at $install_path is not runnable."
  [[ "$current" == "$pinned" ]] \
    || fail "installed binary reports version '$current' but the pin is '$pinned'. Nothing usable was installed."

  printf '\nInstalled SonarQube CLI %s (build %s)\n' "$pinned" "$build"
  printf '  binary      %s\n' "$install_path"
  printf '  size        %s\n' "$(du -h "$install_path" | cut -f1)"
  printf '  checksum    %s (published .sha256)\n' "$actual"
  printf '  SONAR_USER_HOME  untouched; the CLI default %s is used\n' "${SONAR_USER_HOME:-$HOME/.sonar}"
  printf '\nNo credentials were supplied, read, or stored by this script.\n'
  printf 'Next step (run it yourself, it is interactive):\n  sonar auth login --org <your-org> --server <your-server>\n'
  printf 'For headless use, export SONARQUBE_CLI_TOKEN and SONARQUBE_CLI_ORG in your shell instead.\n'
}

main "$@"

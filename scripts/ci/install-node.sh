#!/usr/bin/env bash
set -euo pipefail
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) exit 1 ;; esac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
archive="node-v24.18.0-linux-${arch}.tar.xz"
curl --proto '=https' --proto-redir '=https' -fsSL "https://nodejs.org/dist/v24.18.0/$archive" -o "$work/$archive"
curl --proto '=https' --proto-redir '=https' -fsSL https://nodejs.org/dist/v24.18.0/SHASUMS256.txt -o "$work/checksums"
(cd "$work"; awk -v name="$archive" '$2 == name' checksums > selected; [[ -s selected ]]; sha256sum -c selected)
tar -xJf "$work/$archive" -C /usr/local --strip-components=1

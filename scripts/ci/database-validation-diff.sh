#!/usr/bin/env bash
set -euo pipefail
export GIT_NO_REPLACE_OBJECTS=1

head_sha="$1"
base=-
report() {
  printf '%s %s %s %s\n' "$1" "$head_sha" "$base" "$2"
  exit 0
}

[[ "$head_sha" =~ ^[0-9a-f]{40}$ ]] || exit 1
git cat-file -e "$head_sha^{commit}" || exit 1
case "$(git remote get-url origin)" in
  git@gitlab.com:trackgym101/gymsas.git|ssh://git@gitlab.com/trackgym101/gymsas.git|https://gitlab.com/trackgym101/gymsas.git|https://gitlab.com/trackgym101/gymsas) ;;
  *) report ran untrusted-origin ;;
esac

if [[ "$(git rev-parse --is-shallow-repository)" != false ]] ||
   ! fetched="$(git fetch --no-tags origin refs/heads/develop >&2 && git rev-parse --verify FETCH_HEAD)" ||
   ! merge_bases="$(git merge-base --all "$head_sha" "$fetched")" ||
   [[ ! "$merge_bases" =~ ^[0-9a-f]{40}$ ]]; then
  report ran unverifiable-base
fi
base="$merge_bases"

diff_file="$(mktemp)"
trap 'rm -f -- "$diff_file"' EXIT
if ! git diff --raw -z --no-renames --no-ext-diff --no-textconv --ignore-submodules=none "$base" "$head_sha" -- > "$diff_file"; then
  report ran unreadable-diff
fi
[[ -s "$diff_file" ]] || report ran empty-diff
while IFS= read -r -d '' metadata; do
  IFS= read -r -d '' path || report ran unreadable-diff
  read -r old_mode new_mode _old_blob _new_blob status <<< "${metadata#:}"
  case "$old_mode:$new_mode:$status" in
    100644:100644:M|100644:000000:D|000000:100644:A) ;;
    *) report ran ineligible-diff ;;
  esac
  case "$path" in
    apps/web/src/app/page.module.css|docs/UI-UX.md|docs/ci-cd.md|docs/agents/testing.md) ;;
    *) report ran ineligible-diff ;;
  esac
done < "$diff_file"

report skipped eligible-diff

# Trusted execution isolation (MR05)

MR05 implements offline isolation for issue #5. It prepares the execution
boundary later delivery work (#6, #8) may use; it enables no live merge,
migration, publication or unattended execution. The guarded manual premerge DEV
procedure remains authoritative until the exclusive MR12 handoff. Nothing in
this package verifies live CircleCI account settings; that remains an
activation blocker (see "Account restrictions" below).

## Execution model

Three roots plus private output are verified by
[`helper-input-contract.mjs`](../scripts/delivery/helper-input-contract.mjs)
`verifyHelperSnapshot` on every privileged call (read-only approved executable
root, read-only candidate data root, approved tool/dependency root, private
output directory). Private output must contain no entries at verification time:
its approved manifest must be empty and inspection rejects every file, symlink
or directory, including empty directories the manifest cannot see. Candidate
files are data only: `noRuntimeRewiring: true`, and imports/subprocesses listed
in the inventory may resolve only through approved executable/tool roots. The
snapshot is an offline check, not a race-proof sandbox; read-only mounting and
account isolation below are required before any activation.

Known residual gaps in this layer:

- Module resolution: the snapshot proves the contents of the approved roots,
  not the parents of those roots. A `node_modules` directory sitting in a
  parent of the approved executable root could shadow a bare import. Policy
  installation must place approved roots where no candidate-writable ancestor
  exists (or prove the ancestors trusted); this code cannot prove that itself.
- `runPrivileged` re-verifies the snapshot on every call, but a file changed
  between verification and `exec` inside the same process is a race the
  snapshot cannot close. Read-only roots are the activation-time answer.
- Subprocess paths outside `runTrustedProcess` are not hardened by this
  package: `scripts/ci/assert-current-head.mjs` and
  `scripts/delivery/assert-current-main.mjs` use raw `execFileSync('git', …)`,
  and `.circleci/config.yml` runs raw `git fetch` in unprivileged validation
  jobs. When the coordinator runs `assert-current-head.mjs` as a `ci-context`
  child, that inner git inherits the sanitized child environment (forced git
  config, no `HOME`) but not the command-line `-c` overrides; run directly in
  CI, it inherits the full job environment. Those are unprivileged validation
  paths, not privileged children, and must not be promoted to privileged use
  without routing them through the same boundary.
- Command-line overrides cannot reset every repository-local git setting.
  `url.*.insteadOf`/`pushInsteadOf` rewrites and other non-reset local config
  are still read by commands that discover a repository, so a credentialed git
  operation must never run inside a candidate-writable checkout. Caller
  `-c url.*` and `-c include*` values are denied, but that does not neutralize
  config already in a candidate's `.git/config`.
- The retained coordinator process is not itself isolated. It reads the full
  parent environment, calls the GitLab API with `GITLAB_API_TOKEN`, dynamically
  imports candidate config scripts with that environment, and its migration
  callback runs candidate `scripts/db/migrate.sh` with the `sql` capability.
  Only its `runTrustedProcess` children receive the narrow environment. It is
  disabled machinery, not an activation-ready trusted controller.
- Node runtime provenance: `runTrustedProcess` uses `process.execPath` as the
  `node` executable. It is absolute, but not an independently approved path:
  nothing verifies which install produced it or that its bytes match the
  pinned installer checksum, so a candidate-influenced starting PATH or a
  replaced installation can change the code that runs as a privileged child.
  The gap is recorded in the installation manifest (`nodeBinary`) and must be
  closed with an approved absolute path and binary digest before activation.

## Environment and executable boundary

[`trusted-process.mjs`](../scripts/ci/trusted-process.mjs) no longer inherits
`process.env`. Each child receives PATH (forced to the trusted system path)
plus only the allowlist for one capability:

| Capability | Keys beyond base (locale, `TZ`, `TMPDIR`) |
| --- | --- |
| `default` | none (credential-free git reads) |
| `git-remote` | `GITLAB_CONFIG_READ_TOKEN` (askpass is explicit-only, below) |
| `sops` | `SOPS_AGE_KEY` |
| `ci-context` | `CI_*` identity keys only |
| `sql` | `MIGRATION_DATABASE_URL`/`DATABASE_URL`, `GYMTRACK_*` control keys, `CI_JOB_NAME`, `CI_COMMIT_REF_PROTECTED`, `CI_COMMIT_TAG`, `CI_MERGE_REQUEST_SOURCE_*` identity keys |
| `hosting` | `VERCEL_TOKEN` |

There is no union capability. `NODE_*`, `NPM_*`, `PNPM_*`, `COREPACK_*`,
`LD_*`/`DYLD_*`, git-config redirections (`GIT_CONFIG_COUNT`,
`GIT_CONFIG_KEY_*`, `GIT_CONFIG`, `GIT_CONFIG_PARAMETERS`), SSH/editor/pager
command overrides (`GIT_SSH_COMMAND`, `GIT_PAGER`, …) and repo-identity
redirections (`GIT_DIR`, `GIT_WORK_TREE`, …) are never inherited and are
denied when supplied explicitly. All subprocesses use absolute approved
executables (`git`, `node`, `sops`, `bash`) with `shell: false`. The legacy
coordinator ([`coordinator.mjs`](../scripts/delivery/coordinator.mjs)) selects
a capability per program (sops→`sops`, bash→`sql`, node→`ci-context`, git
clone→`git-remote`, other git→`default`) instead of spreading the parent
environment; its clone and migrate calls now pass only their explicit keys
(`GIT_ASKPASS`; `GYMTRACK_TARGET_ENV`/`GYMTRACK_RELEASE_AUTHORIZED`) and rely
on the allowlist parent fallback for the token, CI identity and database URL.

### Credential-stripped legacy git paths

The existing migration-history fetches and reads use `runTrustedProcess` with
the `default` capability, so their children receive no token, no `HOME` and the
forced git config: `scripts/db/assert-current-develop.mjs` fetches the fixed
`develop` ref; `scripts/db/check-history.mjs` fetches the requested
`main`/`develop` ref unless `--prefetched` is supplied; and
`scripts/db/regenerate-candidate-catalogs.mjs` reads `origin/develop` and
`origin/main` trees. Those reads are credential-stripped, but they still run
against the candidate repository, so local config execution risks above apply.
Fetches that need a credential are not routed through them.

Raw git outside `runTrustedProcess` remains unprivileged and is not covered by
the command-line overrides: `scripts/ci/assert-current-head.mjs` (also used by
the coordinator as a `ci-context` child), `scripts/delivery/assert-current-main.mjs`,
and direct git in `.circleci/config.yml` validation jobs. They receive no
privileged capability and must not be promoted without the same boundary.

The retained coordinator's `command()` helper routes the GitLab config clone
through `git-remote` (explicit askpass, token from the allowlist parent
fallback) and everything else through `default`; the clone URL is fixed and a
clone does not read the candidate working tree's repository config. Its
`node`, `sops`, `bash` and git children still execute candidate repository or
candidate config files, and the coordinator process around them keeps the full
parent environment (including `GITLAB_API_TOKEN` and decrypted values after
`deliver()` starts). That legacy path is documented as an activation blocker,
not as isolated execution.

### Git config and `HOME` hardening

`HOME` is never passed to a child: in CI it is candidate-writable, and git —
or grandchildren such as `assert-current-head.mjs`'s own git fetch — would
read `~/.gitconfig` from it, including `credential.helper` and
`core.fsmonitor` hooks that execute with the capability token in the
environment. Every child is forced
`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`,
`GIT_CONFIG_SYSTEM=/dev/null` and `GIT_TERMINAL_PROMPT=0`, so no global or
system config file is read and no terminal prompt is attempted (the passwd
fallback for a missing `HOME` is inert because the global file is `/dev/null`).

Local-repo config (`.git/config`, `include.path` chains) is not covered by
the environment, so every `git` invocation additionally gets prepended
`-c credential.helper= -c core.fsmonitor= -c core.hooksPath=/dev/null
-c core.pager=cat -c protocol.ext.allow=never -c commit.gpgsign=false`, which
resets those vectors after all file configs are read while preserving the
askpass credential flow. Signing is program execution — `commit.gpgsign=true`
starts `gpg.program` with the capability environment — so signing is forced off
for every call rather than left to config. Callers cannot re-enable those
vectors through arguments. `-c` is allowlisted to identity-only keys
(`user.name`, `user.email`, `init.defaultBranch`); every other key is denied,
including `commit.gpgsign`, `tag.gpgsign`, `gpg.program`, `credential.*`,
`core.*`, `filter.*`, `http.*`, `protocol.*`, `alias.*`, `include.*` and
`includeIf.*`. This replaced the earlier key denylist, which
missed `includeIf` (it matches `include.` but not `includeIf.`) and let a
caller include a file that restored `credential.helper` after the neutralized
override. Both `git --config-env` spellings are denied, as are attached `-c`
config and execution-redirection options (`--exec-path`, `--upload-pack`,
`--receive-pack`, `--git-dir`, `--work-tree`). `GIT_ASKPASS` is explicit-only:
a parent-supplied value naming a candidate-planted script is dropped, never
executed; only a caller-supplied absolute path is used.

**Activation blocker:** These overrides reset only the listed keys. Repository-local `filter.*`, `core.sshCommand`, `core.askPass`, `url.*` rewrites and other config remain effective, and raw Git grandchildren do not inherit the command-line overrides. Candidate-writable repositories must not be used with privileged credentials. The legacy coordinator migration path also runs candidate-controlled scripts, candidate config imports and PostgreSQL dependencies with the migration credential; it is not isolated and must not be treated as the trusted execution path.

Legacy compatibility note: HTTPS remotes with a token embedded in the URL
keep working (no helper involved). Fetch/clone flows that relied on a
runner-configured credential helper, SSH agent/config in `~/.ssh`, or
`http.extraHeader` from global config will now fail closed. Callers needing
credentialed remotes must use `git-remote` with an explicit askpass, as the
coordinator clone does. Direct `git` in CI job scripts (outside
`runTrustedProcess`) is unaffected.

[`privileged-entry.mjs`](../scripts/delivery/privileged-entry.mjs) is the
fresh entry for later adapters. `runPrivileged({ input, files, program,
args, capability, env, cwd })` verifies the snapshot before creating any
subprocess, rejects loader env values, and requires `cwd` to be the private
output root itself: the snapshot verifies that root empty, so no child
directory can exist, and candidate roots, traversal escapes, subdirectories
and symlinked paths are denied. After the snapshot it also enforces an
approved execution identity for `node` and `bash`: a script argument must
resolve below `approvedExecutableRoot` or `approvedToolDependencyRoot` and be
listed by root-relative path in the validated `privilegedImports` or
`subprocesses` inventory. Candidate data-root scripts, relative escapes,
unlisted approved-root files, `bash -c`/stdin and node module-loading options
(`--require`, `--import`, `--loader`, `--experimental-policy`, `--env-file`,
`--test`, `--watch`) are denied. Node arguments are scanned in full, not up to
the first script or `-e`: `node -e 0 --import <file>` executes the import, so
every argument is checked. A `node` invocation must carry inline `-e`/`-p` code
from the trusted caller or an inventory-approved script; stdin execution
(`node`, `node -`, `node --`) and flag-only invocations are denied.
The entry rejects all credential-bearing capabilities (`git-remote`, `sql`,
`sops`, and `hosting`) until isolation is implemented and verified. This
restriction does not change the legacy manual coordinator.

### Entry identity and platform scope

`entryConfigDigest` hashes only `ENTRY_CONFIG` (entryVersion 4): enabled
capabilities, the per-capability allowlists, trusted PATH, forced git
environment, git `-c` overrides and `approvedExecutionRoots`. It is an
entry-configuration identity, not a controller or tool-closure digest. It does
not cover the absolute `executables` paths, module bytes, the Node/pnpm/SOPS/
Vercel closure, policy roots/SHAs, or CircleCI account restrictions; those are
recorded separately as the policy SHA, lockfile digest and installation
manifest. The Node executable is `process.execPath`, so its provenance is not
independently pinned either; that gap is recorded separately in the manifest.
The code that computes the digest is not itself sealed by it.

The reviewed and tested platform is Linux: the absolute paths
`/usr/bin/git`, `/usr/bin/bash`, `/usr/local/bin/sops`, `/dev/null`, POSIX
paths and `#!/bin/sh` fixtures, and the manifest's Linux Node installer. The
Windows branches in `trusted-process.mjs` are unverified and untested; the
helper contract additionally requires canonical POSIX absolute roots, so
Windows is not a supported target of this package. Do not claim Linux
isolation proof for another OS.

## Pinned closure and policy installation

[`policy-installation.manifest.json`](../scripts/delivery/policy-installation.manifest.json)
records node 24.18.0, pnpm 11.15.0 with the lockfile digest, sops v3.13.3
per-architecture checksums, vercel 54.14.5, and the recorded
`entryConfigDigest`. [`policy-installation.test.mjs`](../scripts/delivery/policy-installation.test.mjs)
re-derives those values from the repository (lockfile sha256, `package.json`
pins, the node installer, `install-tools.sh` and the entry digest), so the
manifest cannot drift silently and its recorded gaps and disabled activation
cannot be dropped without a test failure. Recomputing and comparing the same
values inside the policy-installation context is still an owner action.
`install-tools.sh` forces a trusted PATH, runs with `--ignore-scripts` so
candidate hooks cannot execute during install, and must run only in the
reviewed policy-installation context (as root for `/usr/local/bin`), never
from a candidate checkout. Three gaps are recorded in the manifest, not papered
over: the vercel install resolves from the npm registry with no integrity
hash, no approved PostgreSQL client path is pinned yet, and the privileged
Node executable is `process.execPath` rather than an approved absolute path
with a recorded binary digest. All must be closed before activation;
privileged PostgreSQL clients must resolve from the approved tool/dependency
root, never candidate app dependencies.

The reviewed `ops/delivery-policy` installation is separate from ordinary
application merges and is not created in this package. Before activation,
application install, build and test jobs must share no writable files,
dependency directories, credentials or surviving processes with privileged
jobs. Policy/state branches must be excluded from ordinary app workflows.

## Account restrictions and owner-run fallback

The focused tests below cover parts of the code boundary; they do not prove
end-to-end isolation or verify CircleCI account settings. Before activation,
the owner must complete the recorded pending actions: install the reviewed
policy revision, restrict CircleCI contexts so candidate branches, reruns and
config overrides cannot obtain protected contexts, and record the approved
controller SHA, lockfile digest and entry-config identity against a
disposable rehearsal.

If account-level restrictions are unsupported, unattended execution stays
disabled. An owner-run alternative must prove equivalent isolation and use the
same controller/state; exporting secrets after candidate code ran under the
same user is insufficient. No live migration or publishing credential is
attached to any rehearsal in this package.

## Tests

```bash
node --test scripts/delivery/privileged-entry.test.mjs scripts/delivery/policy-installation.test.mjs scripts/ci/trusted-process.test.mjs
pnpm test:delivery
```

Tests use synthetic canaries only, set in the real parent environment (the
child assertions cannot pass vacuously): a malicious `HOME` gitconfig
credential helper, local-repo credential helper and fsmonitor, local-repo
`commit.gpgsign`/`gpg.program`, inherited `GIT_ASKPASS`, credential env vars per
capability, cwd escapes from the private root, unmanifested candidate bytes,
private output files and empty directories, PATH/loader injection, unknown
programs/capabilities, denied `-c` keys (including a live `includeIf`
credential-helper reproduction and `url.*.insteadOf`), both `--config-env`
spellings, shell metacharacters, candidate and unlisted approved-root script
arguments, node loader options after inline code (`node -e 0 --import …`),
node stdin and flag-only invocations, legacy git caller flows
(init/add/commit/clone), and manifest digest/version drift. Snapshot-denial
tests pass a valid private `cwd` and assert the `HELPER_INPUT_DENIED` code, so
they cannot pass on the cwd check alone; execution-identity tests refresh the
policy digests so only that check can deny. They cannot close the
effective-permissions criterion; that remains a pending owner action.

## Handoff to #6 and #8

- #6 must not use the entry for credentialed state pushes until isolation is proved. Its eventual implementation must verify the snapshot, use an explicit private-root `cwd`, and persist each transition before external writes.
- #8 must implement and prove isolated SQL and decryption execution before enabling their capabilities, and pin the PostgreSQL client from the approved tool root rather than candidate app dependencies.

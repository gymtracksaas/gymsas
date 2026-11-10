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
output directory). Candidate files are data only: `noRuntimeRewiring: true`,
and imports/subprocesses listed in the inventory may resolve only through
approved executable/tool roots. The snapshot is an offline check, not a
race-proof sandbox; read-only mounting and account isolation below are
required before any activation.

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
  package: `scripts/ci/assert-current-head.mjs` uses raw `execFileSync('git',
  …)`, and `.circleci/config.yml` runs raw `git fetch` in unprivileged
  validation jobs. When the coordinator runs `assert-current-head.mjs` as a
  `ci-context` child, that inner git inherits the sanitized child
  environment (forced git config, no `HOME`); run directly in CI, it
  inherits the full job environment. Those are unprivileged validation
  paths, not privileged children, and must not be promoted to privileged
  use without routing them through the same boundary.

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
-c core.pager=cat -c protocol.ext.allow=never`, which resets those vectors
after all file configs are read while preserving the askpass credential
flow. Callers cannot re-enable them: `-c` overrides of the neutralized keys
and both `git --config-env` spellings (`--config-env <key>=<var>` and
`--config-env=<key>=<var>`) are denied. `GIT_ASKPASS` is explicit-only: a
parent-supplied value naming a candidate-planted script is dropped, never
executed; only a caller-supplied absolute path is used.

**Activation blocker:** These overrides do not neutralize all local Git configuration, including filters, `core.sshCommand` and `core.askPass`; raw Git grandchildren do not inherit the command-line overrides. Candidate-writable repositories must not be used with privileged credentials. The legacy coordinator migration path also runs candidate-controlled scripts and PostgreSQL dependencies with the migration credential; it is not isolated and must not be treated as the trusted execution path.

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
subprocess, rejects loader env values, requires and confines `cwd` to the
private output root (candidate roots, traversal escapes and symlinked
components are denied — this is what stops relative node/bash script
resolution from picking up candidate files), and exports
`ENTRY_CONFIG`/`entryConfigDigest` (entryVersion 3: capabilities, enabled capabilities, PATH,
forced git env and git `-c` overrides) as the entry-configuration identity.
An omitted `cwd` is rejected. The entry rejects all credential-bearing capabilities (`git-remote`, `sql`, `sops`, and `hosting`) until isolation is implemented and verified. This restriction does not change the legacy manual coordinator.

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
from a candidate checkout. Two gaps are recorded in the manifest, not papered
over: the vercel install resolves from the npm registry with no integrity
hash, and no approved PostgreSQL client path is pinned yet. Both must be
closed before activation; privileged PostgreSQL clients must resolve from
the approved tool/dependency root, never candidate app dependencies.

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
credential helper, local-repo credential helper and fsmonitor, inherited
`GIT_ASKPASS`, credential env vars per capability, cwd escapes from the
private root, unmanifested candidate bytes, PATH/loader injection, unknown
programs/capabilities, `-c` and both `--config-env` spellings, shell
metacharacters, legacy git caller flows (init/add/commit/clone), and manifest
digest/version drift. Snapshot-denial tests pass a valid private `cwd` and
assert the `HELPER_INPUT_DENIED` code, so they cannot pass on the cwd check
alone. They cannot close the effective-permissions criterion; that remains a
pending owner action.

## Handoff to #6 and #8

- #6 must not use the entry for credentialed state pushes until isolation is proved. Its eventual implementation must verify the snapshot, use an explicit private-root `cwd`, and persist each transition before external writes.
- #8 must implement and prove isolated SQL and decryption execution before enabling their capabilities, and pin the PostgreSQL client from the approved tool root rather than candidate app dependencies.

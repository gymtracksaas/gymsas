# Trusted execution isolation (MR05)

MR05 implements offline isolation for issue #5. It prepares the execution
boundary later delivery work (#6, #8) may use; it enables no live merge,
migration, publication or unattended execution. The guarded manual premerge DEV
procedure remains authoritative until the exclusive MR12 handoff.

## Execution model

Three roots plus private output are verified by
[`helper-input-contract.mjs`](../scripts/delivery/helper-input-contract.mjs)
`verifyHelperSnapshot` on every privileged call (read-only approved executable
root, read-only candidate data root, approved tool/dependency root, private
output directory). Candidate files are data only: `noRuntimeRewiring: true`,
and imports/subprocesses may resolve only through approved executable/tool
roots. The snapshot is an offline check, not a race-proof sandbox; read-only
mounting and account isolation below are required before any activation.

## Environment and executable boundary

[`trusted-process.mjs`](../scripts/ci/trusted-process.mjs) no longer inherits
`process.env`. Each child receives PATH (forced to the trusted system path)
plus only the allowlist for one capability:

| Capability | Keys beyond base (`HOME`, locale, `TZ`, `TMPDIR`) |
| --- | --- |
| `default` | none (credential-free git reads) |
| `git-remote` | `GIT_ASKPASS`, `GIT_TERMINAL_PROMPT`, `GITLAB_CONFIG_READ_TOKEN` |
| `sops` | `SOPS_AGE_KEY` |
| `ci-context` | `CI_*` identity keys only |
| `sql` | `MIGRATION_DATABASE_URL`/`DATABASE_URL`, `GYMTRACK_*` control keys |
| `hosting` | `VERCEL_TOKEN` |

There is no union capability. `NODE_*`, `NPM_*`, `PNPM_*`, `COREPACK_*`,
`LD_*`/`DYLD_*` and git-config redirections are never inherited and are denied
when supplied explicitly; `GIT_TERMINAL_PROMPT=0` is forced for git
capabilities, and `GIT_ASKPASS` must be an absolute path. All subprocesses use
absolute approved executables (`git`, `node`, `sops`, `bash`) with
`shell: false`. The legacy coordinator
([`coordinator.mjs`](../scripts/delivery/coordinator.mjs)) now selects a
capability per program (sops→`sops`, bash→`sql`, node→`ci-context`, git
clone→`git-remote`, other git→`default`) instead of spreading the parent
environment.

[`privileged-entry.mjs`](../scripts/delivery/privileged-entry.mjs) is the
fresh entry for later adapters. `runPrivileged({ input, files, program,
args, capability, env, cwd? })` verifies the snapshot before creating any
subprocess, rejects loader env values, and exports
`ENTRY_CONFIG`/`entryConfigDigest` as the entry-configuration identity.

## Pinned closure and policy installation

[`policy-installation.manifest.json`](../scripts/delivery/policy-installation.manifest.json)
records node 24.18.0, pnpm 11.15.0 with the lockfile digest, sops v3.13.3
per-architecture checksums, and vercel 54.14.5. `install-tools.sh` runs with
`--ignore-scripts` so candidate hooks cannot execute during install.

The reviewed `ops/delivery-policy` installation is separate from ordinary
application merges and is not created in this package. Application install,
build and test jobs share no writable files, dependency directories,
credentials or surviving processes with privileged jobs. Policy/state branches
must be excluded from ordinary app workflows.

## Account restrictions and owner-run fallback

This package proves code-level isolation only (focused tests below). It does
not verify CircleCI account settings. Before any activation the owner must, as
recorded pending actions: install the reviewed policy revision, restrict
CircleCI contexts so candidate branches, reruns and config overrides cannot
obtain protected contexts, and record the approved controller SHA, lockfile
digest and entry-config identity against a disposable rehearsal.

If account-level restrictions are unsupported, unattended execution stays
disabled. An owner-run alternative must prove equivalent isolation and use the
same controller/state; exporting secrets after candidate code ran under the
same user is insufficient. No live migration or publishing credential is
attached to any rehearsal in this package.

## Tests

```bash
node --test scripts/delivery/privileged-entry.test.mjs scripts/ci/trusted-process.test.mjs
pnpm test:delivery
```

Tests use synthetic canaries only: tampered candidate bytes and
`node_modules`, credential env vars, PATH/loader injection, unknown programs
and capabilities, and shell metacharacters. They cannot close the
effective-permissions criterion; that remains a pending owner action.

## Handoff to #6 and #8

- #6 consumes `runPrivileged` with capability `default` for state pushes and
  the same snapshot verification; it must persist each transition before any
  external write (its own requirement).
- #8 must route privileged SQL subprocesses through `sql` and decryption
  through `sops`, keeping credentials in separate narrow environments, and
  must pin the PostgreSQL client path from the approved tool root (recorded
  gap in the manifest) instead of candidate app dependencies.

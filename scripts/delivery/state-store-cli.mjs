#!/usr/bin/env node
// MR06 state-store CLI: DISABLED outside authorized rehearsals.
//
// This CLI performs no credential handling and no external mutation beyond
// exact-parent fast-forward pushes to the state branch in --repo (whose
// remote must be reachable without candidate-supplied credentials). It is
// not wired to CI or any publisher. Commands:
//
//   read              Read and validate committed state; print a summary.
//   bootstrap         Create the absent state branch (root commit) under an
//                     explicit owner-authorized, writers-disabled procedure.
//   apply-transition  Apply one lifecycle event (event + full receipt JSON
//                     files); confirmed only by remote read-back. Reconcile
//                     and transfer-hotfix also require --verification-file
//                     with workersStoppedEvidence and providerInspection
//                     full receipt records.
//   apply-history     Persist one complete GitLab observationUpdate (also
//                     on collector denial). First use needs --initialize
//                     with owner + initialization receipt + reason.
//   resolve-uncertain Read-back only: is --proposed-commit the remote tip?
//
// Flags accept `--name value` or `--name=value`. Boolean flags
// (--writers-disabled, --initialize) also accept an explicit true/false,
// with or without `=`, so `--writers-disabled true` and `--initialize=true`
// behave like the bare flag.
//
// Every command prints one JSON object and exits 0 on success, 1 on a
// fail-closed denial/outage. Error messages never echo file contents,
// tokens, or receipt payloads.

import { readFileSync } from 'node:fs';
import { createGitCliTransport, createStateStore, STATE_BRANCH } from './state-store.mjs';

// Boolean flags are normalized so a first-use invocation can use the
// explicit `--flag true` / `--flag=true` forms as well as the bare flag.
// Without this, `--initialize true` silently disables initialization and
// `--writers-disabled true` denies bootstrap with a misleading message.
const BOOLEAN_FLAGS = new Set(['writers-disabled', 'initialize']);

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const args = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error('STATE_DENIED: CLI arguments must be --name value pairs.');
    const eq = token.indexOf('=');
    const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
    if (name.length === 0) throw new Error('STATE_DENIED: CLI arguments must be --name value pairs.');
    let value;
    if (eq !== -1) {
      value = token.slice(eq + 1);
    } else if (rest[i + 1] === undefined || rest[i + 1].startsWith('--')) {
      value = true;
    } else {
      value = rest[i + 1];
      i += 1;
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (value === 'true') value = true;
      else if (value === 'false') value = false;
      else if (value !== true) {
        throw new Error(`STATE_DENIED: --${name} must be a boolean flag (true or false).`);
      }
    }
    args[name] = value;
  }
  return { command, args };
}

function readJsonFile(path, label) {
  if (typeof path !== 'string' || path.length === 0) throw new Error(`STATE_DENIED: ${label} file path is required.`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`STATE_DENIED: ${label} file could not be read as JSON.`);
  }
}

function committerFrom(args) {
  return { name: args['committer-name'], email: args['committer-email'] };
}

function summarize(claim) {
  return {
    stateCommit: claim.stateCommit,
    parentSha: claim.parentSha ?? null,
    hold: claim.hold,
    attemptId: claim.attemptId,
    payloadDigest: claim.payloadDigest,
    phase: claim.phase,
    durableIntent: claim.durableIntent,
    evidenceHistoryRevision: claim.evidenceHistoryRevision,
    historyKey: claim.historyKey ?? null,
    historyRevision: claim.historyRevision ?? null,
    authority: claim.authority,
  };
}

const { command, args } = parseArgs(process.argv.slice(2));

try {
  if (!command) throw new Error('STATE_DENIED: A command is required (read, bootstrap, apply-transition, apply-history, resolve-uncertain).');
  if (!args.repo) throw new Error('STATE_DENIED: --repo <trusted state checkout> is required.');
  const transport = createGitCliTransport({
    repoDir: args.repo,
    remote: args.remote ?? 'origin',
    branch: args.branch ?? STATE_BRANCH,
  });
  const store = createStateStore({ transport, branch: args.branch ?? STATE_BRANCH });
  let output;
  if (command === 'read') {
    const { commitSha, bundle } = await store.readState();
    output = {
      stateCommit: commitSha,
      schemaVersion: bundle.lifecycle.schemaVersion,
      hold: bundle.lifecycle.hold,
      attempts: bundle.lifecycle.activeAttempts.map((a) => ({ id: a.id, kind: a.kind, target: a.target, phase: a.phase, payloadDigest: a.payloadDigest })),
      publishedTuples: bundle.lifecycle.publishedTuples,
      reconciliationObligation: bundle.lifecycle.reconciliationObligation,
      historyRecords: bundle.history.records.map((r) => ({ key: r.key, revision: r.revision })),
      receipts: bundle.receipts.records.length,
      authority: 'state-only',
    };
  } else if (command === 'bootstrap') {
    const claim = await store.bootstrap({
      ownerId: Number(args['owner-id']),
      initializationReceipt: readJsonFile(args['receipt-file'], 'Initialization receipt'),
      writersDisabled: args['writers-disabled'] === true,
      committer: committerFrom(args),
      message: args.message,
    });
    output = summarize(claim);
  } else if (command === 'apply-transition') {
    const event = readJsonFile(args['event-file'], 'Lifecycle event');
    if (['reconcile', 'transfer-hotfix'].includes(event.type) && args['verification-file'] === undefined) {
      throw new Error('STATE_DENIED: --verification-file <workersStoppedEvidence + providerInspection receipts> is required for reconcile and transfer-hotfix events.');
    }
    const claim = await store.applyTransition({
      event,
      receipt: readJsonFile(args['receipt-file'], 'Full receipt'),
      extraReceipts: args['extra-receipts-file'] ? readJsonFile(args['extra-receipts-file'], 'Extra receipts') : [],
      reconciliationVerification: args['verification-file'] ? readJsonFile(args['verification-file'], 'Reconciliation verification') : null,
      committer: committerFrom(args),
      message: args.message,
    });
    output = summarize(claim);
  } else if (command === 'apply-history') {
    const initialization = args.initialize === true
      ? {
          ownerId: Number(args['owner-id']),
          receipt: readJsonFile(args['receipt-file'], 'Initialization receipt'),
          reason: args.reason,
        }
      : null;
    const claim = await store.applyHistoryUpdate({
      service: args.service ?? 'gitlab',
      projectId: Number(args['project-id']),
      mrId: Number(args['mr-id']),
      kind: args.kind ?? 'review',
      subject: args.subject,
      observationUpdate: readJsonFile(args['update-file'], 'Observation update'),
      initialization,
      committer: committerFrom(args),
      message: args.message,
    });
    output = summarize(claim);
  } else if (command === 'resolve-uncertain') {
    output = await store.resolveUncertain({ proposedCommitSha: args['proposed-commit'] });
    if (!output.confirmed) process.exitCode = 1;
  } else {
    throw new Error(`STATE_DENIED: Unknown command ${command}.`);
  }
  console.log(JSON.stringify(output));
} catch (error) {
  const code = error.code ?? 'STATE_DENIED';
  console.log(JSON.stringify({ accepted: false, code, message: error.message, proposedCommitSha: error.proposedCommitSha, expectedParentSha: error.expectedParentSha }));
  process.exitCode = 1;
}

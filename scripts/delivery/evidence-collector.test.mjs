import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectEvidence } from './evidence-collector.mjs';
import { validateCiEvidence, validateReviewEvidence } from './evidence-contract.mjs';

// Synthetic identities only; never verified owner identities or service facts.
const APP_SHA = 'a'.repeat(40);
const CONFIG_DIGEST = 'b'.repeat(64);
const POLICY = {
  schemaVersion: 1,
  policyVersion: 'owner-fixture-2026-11-09-1',
  reviewerIds: [101, 102],
  releaserIds: [201, 202, 203],
  reconcilerIds: [301],
  botIds: [555],
};
const NOW = '2026-11-09T10:00:00Z';

const inertClient = Object.freeze({ get() { throw new Error('inert client must not be called'); } });

function envelope({ accepted, evidence = null, code = 'OK', message = 'ok', observationUpdate = null } = {}) {
  return {
    accepted,
    evidence,
    reason: { code, message },
    provenance: { synthetic: true },
    ...(observationUpdate !== null ? { observationUpdate } : {}),
  };
}

const EMPTY_HISTORY = { complete: true, approvals: [], revocations: [] };
const OBS_UPDATE = {
  complete: true,
  approvals: [
    { noteId: 5001, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: 'f'.repeat(64) },
  ],
  revocations: [],
};

function baseArgs(overrides = {}) {
  return {
    ciClient: inertClient,
    ciExpected: { synthetic: 'ci-expected' },
    ciSelection: { synthetic: 'ci-selection', projectSlug: 'trackgym101/gymsas', workflowInstanceId: 'instance-1001' },
    gitlabClient: inertClient,
    gitlabProjectId: 86933795,
    gitlabMrIid: 12,
    gitlabKind: 'review',
    gitlabExpected: { synthetic: 'review-expected' },
    gitlabPolicy: { synthetic: 'policy' },
    gitlabPriorObserved: EMPTY_HISTORY,
    now: NOW,
    ...overrides,
  };
}

function collectorsFrom({ ci, gitlab, seen } = {}) {
  const make = (name, spec) => async (args) => {
    seen?.push({ name, args });
    if (spec?.throws) throw new Error('raw downstream failure with token=synthetic-secret-12345 and stack');
    if (typeof spec === 'function') return spec(args);
    return spec;
  };
  return {
    collectCiEvidence: make('ci', ci),
    collectGitLabEvidence: make('gitlab', gitlab),
  };
}

// ---------- fixture-driven matrix ----------

const fixturesDir = join(fileURLToPath(new URL('./fixtures/evidence-collection/composition/', import.meta.url)));

function readFixtures() {
  return readdirSync(fixturesDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name, fixture: JSON.parse(readFileSync(join(fixturesDir, name), 'utf8')) }));
}

test('composition fixtures carry the expected overall decisions', async () => {
  const fixtures = readFixtures();
  assert.ok(fixtures.length >= 4, 'composition fixtures must cover the required scenarios');
  for (const { name, fixture } of fixtures) {
    assert.equal(fixture.synthetic, true, `${name} must be labeled synthetic`);
    const seen = [];
    const collectors = collectorsFrom({
      ci: fixture.input.collectors.ci,
      gitlab: fixture.input.collectors.gitlab,
      seen,
    });
    const result = await collectEvidence({
      ...fixture.input.collectEvidence,
      ciClient: fixture.input.collectEvidence.ciClient ?? inertClient,
      gitlabClient: fixture.input.collectEvidence.gitlabClient ?? inertClient,
      // Fixture clients are inert sentinels; only `.get` presence is checked.
      collectors,
    });
    assert.equal(result.accepted, fixture.expected.accepted, `${name} accepted`);
    assert.equal(result.reason.code, fixture.expected.reasonCode, `${name} reason code`);
    assert.equal(
      result.observationUpdate != null,
      fixture.expected.observationUpdateAvailable,
      `${name} observationUpdate availability`,
    );
    if (fixture.expected.observationUpdateAvailable) {
      assert.deepEqual(result.observationUpdate, fixture.input.collectors.gitlab.observationUpdate ?? result.observationUpdate);
    }
    if (fixture.id === 'composition/invalid-arguments') {
      assert.equal(seen.length, 0, 'invalid arguments must deny before any collector runs');
    }
  }
});

// ---------- failure and identity cases ----------

test('CI denial still surfaces the GitLab history update', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: envelope({ accepted: false, code: 'CI_CONFIG_DIGEST_MISMATCH', message: 'Executed config digest mismatch.' }),
      gitlab: envelope({
        accepted: false,
        code: 'REVIEW_REVOKED',
        message: 'Latest reviewer action is a revocation.',
        observationUpdate: { ...OBS_UPDATE, revocations: [{ noteId: 5009, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: 'e'.repeat(64) }] },
      }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.evidence, null);
  assert.equal(result.decisions.ci.accepted, false);
  assert.equal(result.decisions.gitlab.accepted, false);
  assert.equal(result.observationUpdate.revocations.length, 1, 'revocation observation survives denial');
  assert.equal(result.history.observationUpdateAvailable, true);
});

test('head identity mismatch denies overall even when CI accepts', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }),
      gitlab: envelope({
        accepted: false,
        code: 'HEAD_CHANGED_DURING_COLLECTION',
        message: 'MR head changed between before/after observations.',
        observationUpdate: EMPTY_HISTORY,
      }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'SUBDECISION_DENIED');
  assert.equal(result.decisions.gitlab.reason.message, 'GitLab evidence was denied.');
  assert.equal(result.decisions.ci.accepted, true, 'per-decision results stay visible');
  assert.equal(result.evidence, null, 'overall denies as a whole, never partially');
});

test('a throwing collector fails closed and leaks no raw exception text', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: { throws: true },
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.decisions.ci.reason.code, 'COLLECTOR_ERROR');
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('synthetic-secret-12345'), 'raw error text must be sanitized');
  assert.ok(!serialized.includes('raw downstream failure'), 'raw error text must be sanitized');
  assert.equal(result.observationUpdate?.complete, true, 'surviving history update is still surfaced');
});

test('acceptance without a history update denies for handoff', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }),
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' } }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'HISTORY_HANDOFF_REQUIRED');
  assert.equal(result.evidence, null);
});

test('accepted sub-decision with null evidence is quarantined', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: { accepted: true, evidence: null, reason: { code: 'OK', message: 'ok' }, provenance: {} },
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.decisions.ci.reason.code, 'COLLECTOR_ERROR');
});

test('denied sub-decision carrying evidence is sanitized to null', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: { accepted: false, evidence: { synthetic: 'unverified' }, reason: { code: 'DENIED', message: 'no' }, provenance: {} },
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
    }),
  }));
  assert.equal(result.accepted, false);
  assert.equal(result.decisions.ci.evidence, null);
});

test('collector arguments pass through the exact shared interface shapes', async () => {
  const seen = [];
  const result = await collectEvidence(baseArgs({
    limits: { gitlab: { maxPages: 5 } },
    collectors: collectorsFrom({
      ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }),
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
      seen,
    }),
  }));
  assert.equal(result.accepted, true);
  const ciArgs = seen.find((entry) => entry.name === 'ci').args;
  assert.deepEqual(Object.keys(ciArgs).sort(), ['client', 'expected', 'limits', 'now', 'selection']);
  const gitlabArgs = seen.find((entry) => entry.name === 'gitlab').args;
  assert.deepEqual(
    Object.keys(gitlabArgs).sort(),
    ['client', 'expected', 'kind', 'limits', 'mrIid', 'now', 'policy', 'priorObserved', 'projectId'],
  );
  assert.equal(gitlabArgs.kind, 'review');
  assert.equal(gitlabArgs.now, NOW);
  assert.deepEqual(gitlabArgs.limits, { maxPages: 5 });
});

test('partial request (CI only) accepts on CI alone and labels provenance', async () => {
  const args = baseArgs();
  delete args.gitlabClient;
  delete args.gitlabProjectId;
  delete args.gitlabMrIid;
  delete args.gitlabKind;
  delete args.gitlabExpected;
  delete args.gitlabPolicy;
  delete args.gitlabPriorObserved;
  const result = await collectEvidence({
    ...args,
    collectors: collectorsFrom({ ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }) }),
  });
  assert.equal(result.accepted, true);
  assert.deepEqual(result.provenance.requested, ['ci']);
  assert.equal(result.decisions.gitlab, null);
  assert.equal(result.observationUpdate, null);
  assert.equal(result.history.handoffRequired, true);
  assert.equal(result.history.committed, false);
});

test('empty request denies without touching collectors', async () => {
  const seen = [];
  const result = await collectEvidence({ collectors: collectorsFrom({ seen }) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'INVALID_ARGUMENT');
  assert.equal(seen.length, 0);
});

test('unknown gitlabKind denies', async () => {
  const result = await collectEvidence(baseArgs({ gitlabKind: 'merge' }));
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'INVALID_ARGUMENT');
});

test('missing sibling modules fail closed when collectors are not injected', async () => {
  // Sibling splits may not exist yet in a given checkout; either way, no
  // implicit network may occur and the result must deny-or-delegate cleanly.
  // With inert clients the lazy-loaded (or absent) collectors cannot succeed.
  const result = await collectEvidence(baseArgs());
  assert.equal(result.accepted, false, 'un-injected collection with inert clients must not accept');
  assert.ok(
    ['COLLECTOR_UNAVAILABLE', 'COLLECTOR_ERROR', 'SUBDECISION_DENIED'].includes(result.reason.code),
    `stable denial code, got ${result.reason.code}`,
  );
});

test('import and injected orchestration perform no network access', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('network must not be attempted');
  };
  try {
    const result = await collectEvidence(baseArgs({
      collectors: collectorsFrom({
        ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }),
        gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
      }),
    }));
    assert.equal(result.accepted, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, 'composition must never touch the global fetch');
});

test('provenance records the history handoff and never echoes clients or tokens', async () => {
  const result = await collectEvidence(baseArgs({
    collectors: collectorsFrom({
      ci: envelope({ accepted: true, evidence: { synthetic: 'ci' } }),
      gitlab: envelope({ accepted: true, evidence: { synthetic: 'review' }, observationUpdate: EMPTY_HISTORY }),
    }),
  }));
  assert.equal(result.accepted, true);
  assert.equal(result.history.handoffRequired, true);
  assert.equal(result.history.committed, false);
  assert.equal(result.provenance.history.handoffRequired, true);
  assert.equal(result.provenance.history.committed, false);
  assert.equal(result.provenance.authority, 'none');
  assert.match(result.provenance.history.note, /MR06/);
  const serialized = JSON.stringify(result.provenance);
  assert.ok(!serialized.includes('token'), 'provenance must not carry token material');
  assert.ok(!serialized.includes('get('), 'provenance must not carry client internals');
});

test('end-to-end through the real MR03 validators (synthetic normalized payloads)', async () => {
  // Injected collectors that run the actual MR03 validators on synthetic
  // normalized evidence, proving composition preserves real validator outcomes
  // without inventing any raw->normalized service mapping (sibling splits own
  // that mapping).
  const ci = async ({ expected }) => {
    const { requiredJobsForWorkflow } = await import('../ci/circleci-evidence.mjs');
    const workflow = 'pilot-validation';
    const evidence = {
      schemaVersion: 1,
      projectId: 'project-fixture',
      ref: 'refs/heads/main',
      appSha: APP_SHA,
      pipelineId: 'pipeline-1001',
      workflow,
      workflowInstanceId: 'instance-1001',
      configDigest: CONFIG_DIGEST,
      jobSetVersion: 'owner-fixture-jobset-1',
      jobs: requiredJobsForWorkflow(workflow).map((name) => ({
        name,
        serviceId: `svc-fixture-${name}`,
        status: 'success',
        pipelineId: 'pipeline-1001',
        workflowInstanceId: 'instance-1001',
        projectId: 'project-fixture',
      })),
      supersededRuns: null,
      startedAtUtc: '2026-11-09T09:00:00Z',
      relatedRunsComplete: true,
      paginationComplete: true,
      observedAtUtc: NOW,
      sourceApiRef: 'circleci fixture pipeline-1001 (synthetic)',
    };
    try {
      const validated = validateCiEvidence({ evidence, expected });
      return envelope({ accepted: true, evidence: validated, code: 'OK', message: 'CircleCI decision accepted.' });
    } catch (error) {
      return envelope({ accepted: false, code: error.code ?? 'COLLECTOR_ERROR', message: 'CircleCI evidence denied.' });
    }
  };
  const gitlab = async ({ policy, expected }) => {
    const evidence = {
      schemaVersion: 1,
      mrId: 12,
      subjectSha: APP_SHA,
      nativeApproval: { reviewerId: 101, active: true, observedHeadSha: APP_SHA },
      notes: [
        { noteId: 5001, authorId: 101, body: `review-approve ${APP_SHA}`, createdAtUtc: '2026-11-09T09:00:00Z', edited: false, bot: false },
      ],
      discussions: [],
      paginationComplete: true,
      priorObserved: EMPTY_HISTORY,
      observedAtUtc: NOW,
      sourceApiRef: 'gitlab fixture MR !12 (synthetic)',
    };
    try {
      const validated = validateReviewEvidence({ evidence, policy, expected });
      return envelope({ accepted: true, evidence: validated, code: 'OK', message: 'GitLab decision accepted.', observationUpdate: EMPTY_HISTORY });
    } catch (error) {
      return envelope({ accepted: false, code: error.code ?? 'COLLECTOR_ERROR', message: 'GitLab evidence denied.', observationUpdate: EMPTY_HISTORY });
    }
  };
  const result = await collectEvidence(baseArgs({
    ciExpected: {
      appSha: APP_SHA,
      ref: 'refs/heads/main',
      pipelineId: 'pipeline-1001',
      projectId: 'project-fixture',
      workflow: 'pilot-validation',
      jobSetVersion: 'owner-fixture-jobset-1',
      configDigest: CONFIG_DIGEST,
    },
    gitlabPolicy: POLICY,
    gitlabExpected: { subjectSha: APP_SHA, authorId: 404, mrId: 12 },
    collectors: { collectCiEvidence: ci, collectGitLabEvidence: gitlab },
  }));
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
  assert.equal(result.evidence.ci.workflowInstanceId, 'instance-1001');
  assert.equal(result.evidence.gitlab.subjectSha, APP_SHA);
});

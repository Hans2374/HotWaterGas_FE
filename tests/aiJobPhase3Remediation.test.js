import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  AI_JOB_STATUSES,
  applyJobNotification,
  createAiJobState,
  hasEditedAiJobDraft,
  isAiJobDraftApplicableToProduct,
  isAiJobScopedToProduct,
  resolveAiJobGenerationActionForProduct,
  succeedAiJobFetch,
  succeedAiJobSubmission
} from '../src/utils/aiJobState.js';

import {
  describeAiJobError as describeAiJobErrorFromRequest
} from '../src/utils/aiJobRequest.js';

import {
  describeAiJobError as describeAiJobErrorFromMessages
} from '../src/utils/aiJobErrorMessages.js';

/**
 * Focused regression tests for the bounded Phase 3 remediation
 * (findings F-01 to F-06).
 *
 * Run with:
 *   node --test tests/
 *
 * ── What this file covers ───────────────────────────────────────────────────
 *   * **F-01** — the notification path is terminal-monotone, and the
 *     job-id correlation is fail-closed;
 *   * **F-02** — the polling safety net is independent of the hub's
 *     connectivity;
 *   * **F-03** — a failed *initial* connection is retried, with a
 *     bounded sequence that is cancelled on unmount;
 *   * **F-04** — a draft is scoped to the product it was generated for;
 *   * **F-05** — the error map has exactly one implementation;
 *   * **F-06** — the draft-edit predicate has exactly one
 *     implementation, and it handles the empty draft correctly.
 *
 * The behavioural rules are exercised through the real, pure state
 * machine. The wiring rules — the ones that live in a component — are
 * pinned against the **source text**, which is the technique the rest
 * of this suite already uses for `ProductForm.jsx` and
 * `AiJobProvider.jsx`.
 *
 * No live backend, no SignalR hub, no Steam and no Ollama is ever
 * contacted.
 */

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** A representative translation result, matching the backend's shape. */
const translation = {
  schemaVersion: '3',
  description: { text: 'Aurora Echo là một trò chơi phiêu lưu.', language: 'vi', wordCount: 6 },
  platforms: { values: ['Windows', 'macOS'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: { minimum: { os: { value: 'Windows 10' } }, recommended: {} }
};

/** The tracked job's id, used across the notification tests. */
const TRACKED_ID = '11111111-1111-1111-1111-111111111111';

/** Another job's id. */
const OTHER_ID = '33333333-3333-3333-3333-333333333333';

/**
 * Build a job payload, as the backend's `AiGenerationJobResponse`
 * returns it after camel-casing.
 *
 * @param {object} overrides
 * @returns {object}
 */
const job = (overrides = {}) => ({
  id: TRACKED_ID,
  operationType: 'Create',
  steamAppId: 620,
  productId: null,
  productName: 'Aurora Echo',
  status: 'Queued',
  stage: null,
  progressMessage: null,
  attemptCount: 0,
  cancelRequested: false,
  createdAt: '2024-01-16T10:00:00Z',
  startedAt: null,
  updatedAt: '2024-01-16T10:00:00Z',
  completedAt: null,
  nextAttemptAt: null,
  errorCode: null,
  errorMessage: null,
  editedDraft: null,
  translation: null,
  ...overrides
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-01 — The notification path is terminal-monotone, and fails closed
 * ═══════════════════════════════════════════════════════════════════════════ */

/* ── Scenario 1: a notification matching the active job ─────────────────── */

test('F-01 a notification for the tracked job is applied', () => {
  const state = succeedAiJobSubmission(createAiJobState(), job());

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Processing,
    stage: 'FetchingData',
    attemptCount: 1
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Processing, 'the status advances');
  assert.equal(notified.stage, 'FetchingData', 'the stage advances');
  assert.equal(notified.attemptCount, 1, 'the attempt count advances');
});

test('F-01 a notification for the tracked job may carry a terminal status', () => {
  const state = succeedAiJobSubmission(createAiJobState(), job());

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Completed
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Completed,
    'the terminal status is applied — the guard only forbids a regression');
});

/* ── Scenario 2: a notification for a different job ─────────────────────── */

test('F-01 a notification for another job is ignored', () => {
  const state = succeedAiJobSubmission(createAiJobState(), job());

  const notified = applyJobNotification(state, {
    jobId: OTHER_ID,
    status: AI_JOB_STATUSES.Failed
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Queued, 'the tracked job is unchanged');
});

test('F-01 a notification for another job cannot reactivate a terminal job', () => {
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    translation
  }));

  const notified = applyJobNotification(state, {
    jobId: OTHER_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Completed, 'the terminal status survives');
});

/* ── Scenario 3: a notification arriving when no job is tracked ─────────── */

test('F-01 a notification with no job id cannot install a status on an empty state', () => {
  // This is the case the Phase 3 report's §3.4 and its F-01/F-09
  // disagreed about. The verified behaviour is that the correlation
  // check is **fail-closed**: without a usable job id on both sides,
  // the notification is discarded.
  const state = createAiJobState();

  const notified = applyJobNotification(state, {
    status: AI_JOB_STATUSES.Processing,
    stage: 'FetchingData'
  });

  assert.equal(notified.status, null, 'no status is installed on an empty state');
  assert.equal(notified.stage, null, 'no stage is installed on an empty state');
});

test('F-01 a notification for another job cannot install a status on an empty state', () => {
  const state = createAiJobState();

  const notified = applyJobNotification(state, {
    jobId: OTHER_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(notified.status, null, 'no status is installed on an empty state');
  assert.equal(notified.stage, null, 'no stage is installed on an empty state');
});

test('F-01 a notification without a job id leaves an empty state completely untouched', () => {
  const state = createAiJobState();

  const notified = applyJobNotification(state, {
    status: AI_JOB_STATUSES.Processing,
    stage: 'FetchingData',
    progressMessage: 'Retrieving the Steam store description.',
    attemptCount: 3,
    completedAt: '2024-01-16T10:05:00Z',
    updatedAt: '2024-01-16T10:05:00Z',
    errorCode: 'UpstreamUnavailable'
  });

  assert.deepEqual(notified, state, 'the state is not mutated at all');
});

/* ── Scenario 4: a late notification for an already-terminal job ────────── */

test('F-01 a late notification cannot reactivate a completed job', () => {
  // The defect: the notification path wrote `payload.status`
  // unconditionally, so an out-of-order notification carrying
  // `Processing` moved a finished job back to an active status. The
  // protocol carries no sequence number, so the client has no ordering
  // guarantee.
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    translation
  }));

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Completed,
    'the completed job stays completed');
});

test('F-01 a late notification cannot reactivate a failed job', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({ status: AI_JOB_STATUSES.Failed }));

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Queued
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Failed, 'the failed job stays failed');
});

test('F-01 a late notification cannot reactivate a cancelled job', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({ status: AI_JOB_STATUSES.Cancelled }));

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(notified.status, AI_JOB_STATUSES.Cancelled,
    'the cancelled job stays cancelled');
});

test('F-01 the terminal guard matches the REST path exactly', () => {
  // Both paths must agree on the invariant: a terminal status is never
  // replaced by an active one.
  const terminal = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    translation
  }));

  const viaRest = succeedAiJobFetch(terminal, job({
    status: AI_JOB_STATUSES.Processing,
    translation
  }));

  const viaNotification = applyJobNotification(terminal, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(viaRest.status, AI_JOB_STATUSES.Completed, 'the REST path is terminal-monotone');
  assert.equal(viaNotification.status, viaRest.status,
    'the notification path agrees with the REST path');
});

test('F-01 an active job may still advance through a notification', () => {
  // The guard must not block the legitimate progression.
  const state = succeedAiJobSubmission(createAiJobState(), job());

  const queued = applyJobNotification(state, { jobId: TRACKED_ID, status: AI_JOB_STATUSES.Queued });
  const processing = applyJobNotification(queued, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(processing.status, AI_JOB_STATUSES.Processing, 'the job advances');
});

test('F-01 a notification still never touches the draft', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    translation
  }));
  state = { ...state, editedDraft: 'Bản dịch đã sửa.', editedDraftDirty: true };

  const notified = applyJobNotification(state, {
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Completed
  });

  assert.equal(notified.editedDraft, 'Bản dịch đã sửa.', 'the draft survives');
  assert.equal(notified.editedDraftDirty, true, 'the dirty flag survives');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-02 — The polling safety net is independent of the hub
 * ═══════════════════════════════════════════════════════════════════════════ */

test('F-02 the poll runs while a job is active, connected or not', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // The condition must no longer be gated on the hub's connectivity.
  const shouldPollIndex = source.indexOf('const shouldPoll = useCallback');
  const pollBlock = source.slice(shouldPollIndex, shouldPollIndex + 600);

  assert.ok(shouldPollIndex !== -1, 'the poll condition exists');
  assert.ok(!/hubConnectedRef\.current/.test(pollBlock),
    'the hub\'s connectivity is not part of the poll condition');
  assert.ok(pollBlock.includes('AI_JOB_STATUSES.Queued'),
    'a queued job keeps the poll running');
  assert.ok(pollBlock.includes('AI_JOB_STATUSES.Processing'),
    'a processing job keeps the poll running');
});

test('F-02 the poll has a slower safety-net interval while the hub is connected', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('AI_JOB_POLL_INTERVAL_CONNECTED_MS'),
    'the connected safety-net interval is used');
  assert.ok(/const pollIntervalMs = hubConnected\s*\? AI_JOB_POLL_INTERVAL_CONNECTED_MS\s*: AI_JOB_POLL_INTERVAL_MS;/.test(source),
    'the interval depends on the hub\'s connectivity');
});

test('F-02 the connected safety-net interval is slower than the disconnected one', () => {
  const source = readSource('src', 'context', 'aiJobContextObject.js');

  const connected = Number(source.match(/AI_JOB_POLL_INTERVAL_CONNECTED_MS = (\d+)/)?.[1]);
  const disconnected = Number(source.match(/AI_JOB_POLL_INTERVAL_MS = (\d+)/)?.[1]);

  assert.ok(Number.isFinite(connected) && Number.isFinite(disconnected),
    'both intervals are declared');
  assert.ok(connected > disconnected,
    'the safety-net interval is slower than the fallback interval');
});

test('F-02 the poll interval is part of the effect\'s dependencies', () => {
  // The interval changes when the hub's connectivity changes, so the
  // effect has to re-run. A missing dependency would leave the old
  // interval running.
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  const start = source.indexOf('const interval = setInterval');
  const effect = source.slice(start, start + 900);

  assert.ok(effect.includes('pollIntervalMs'), 'the interval is used');
  assert.ok(/\[hubConnected,[^\]]*pollIntervalMs/.test(effect),
    'the interval is in the dependency list');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-03 — A failed initial connection is retried
 * ═══════════════════════════════════════════════════════════════════════════ */

test('F-03 a failed initial connection schedules a retry', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS'),
    'the retry delays are used');
  assert.ok(source.includes('scheduleRetry()'),
    'the failure path schedules a retry');
  assert.ok(source.includes('connectRetryTimerRef'),
    'the retry timer is held in a ref');
});

test('F-03 the initial-connect retry sequence is bounded', () => {
  const source = readSource('src', 'context', 'aiJobContextObject.js');

  const match = source.match(/AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS = \[([\s\S]*?)\]/);
  assert.ok(match, 'the retry sequence is declared');

  const delays = match[1]
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value));

  assert.ok(delays.length > 0, 'the sequence has at least one delay');
  assert.ok(delays.length <= 10, 'the sequence is bounded — it is not unbounded');

  // The delays grow, so a server that is down is not hammered.
  for (let i = 1; i < delays.length; i += 1) {
    assert.ok(delays[i] >= delays[i - 1], `the delay at ${i} does not shrink`);
  }
});

test('F-03 a retry never fires after the provider unmounted', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // The cleanup must cancel the pending retry, and the scheduled attempt
  // must check the disposed flag before it starts a connection.
  assert.ok(source.includes('clearConnectRetryTimer()'),
    'the cleanup cancels the pending retry');
  assert.ok(source.includes('if (disposed) return;'),
    'the attempt refuses to run once the effect is disposed');
});

test('F-03 a failed attempt releases its connection before the next one', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // A `HubConnection` cannot be restarted after a failed `start()`, so
  // the failed one must be released. Otherwise the guard that prevents a
  // second connection would block every retry.
  const catchIndex = source.indexOf('The hub is unavailable, or the handshake failed.');
  const catchBlock = source.slice(catchIndex, catchIndex + 2000);

  assert.ok(catchIndex !== -1, 'the failure path exists');
  assert.ok(catchBlock.includes('connectionRef.current = null'),
    'the failed connection is released');
  assert.ok(catchBlock.includes('failed.stop()'),
    'the failed connection is stopped');
});

test('F-03 the automatic-reconnect claim in the comment is corrected', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // The old comment claimed that the automatic reconnect "retries on the
  // next attempt" after a failed `start()`. That is inaccurate: the
  // policy covers an *established* connection.
  assert.ok(!/the automatic reconnect retries on the next attempt/.test(source),
    'the inaccurate automatic-reconnect claim is gone');
  assert.ok(/withAutomaticReconnect` applies to an \*\*established\*\*/.test(source),
    'the corrected explanation is present');});

test('F-03 the established-connection reconnect path is preserved', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('onReconnected: handleReconnected'),
    'the reconnect hook is still wired');
  assert.ok(source.includes('handleReconnected'),
    'the reconnect reconciliation is still present');
});

test('F-03 a session expiry cancels a pending connection retry', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  const authIndex = source.indexOf('const handleAuthExpired = () => {');
  const authBlock = source.slice(authIndex, authIndex + 600);

  assert.ok(authIndex !== -1, 'the auth-expired handler exists');
  assert.ok(authBlock.includes('clearConnectRetryTimer()'),
    'the pending retry is cancelled');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-04 — The job context is scoped to the product
 * ═══════════════════════════════════════════════════════════════════════════ */

/** The product the Edit form is editing. */
const PRODUCT_A = 'aaaaaaaa-0000-0000-0000-00000000000a';
/** Another product. */
const PRODUCT_B = 'bbbbbbbb-0000-0000-0000-00000000000b';

test('F-04 an Edit job belongs to the product it was created for', () => {
  assert.equal(
    isAiJobScopedToProduct({ operationType: 'Edit', productId: PRODUCT_A }, PRODUCT_A),
    true,
    'the job is scoped to its own product'
  );
});

test('F-04 an Edit job does not belong to another product', () => {
  assert.equal(
    isAiJobScopedToProduct({ operationType: 'Edit', productId: PRODUCT_A }, PRODUCT_B),
    false,
    'the job is not scoped to a different product'
  );
});

test('F-04 a Create job is never scoped to a product', () => {
  assert.equal(
    isAiJobScopedToProduct({ operationType: 'Create', productId: null }, PRODUCT_A),
    false,
    'a Create job is not bound to any product'
  );
});

test('F-04 an unknown job identity fails closed', () => {
  assert.equal(
    isAiJobScopedToProduct({ operationType: null, productId: null }, PRODUCT_A),
    false,
    'a job with no operation type is not scoped to anything'
  );
  assert.equal(
    isAiJobScopedToProduct({ operationType: 'Something', productId: PRODUCT_A }, PRODUCT_A),
    false,
    'a job with an unknown operation type is not scoped to anything'
  );
  assert.equal(
    isAiJobScopedToProduct({ operationType: 'Edit', productId: null }, PRODUCT_A),
    false,
    'an Edit job with no product is not scoped to anything'
  );
});

test('F-04 the product identity is compared case-insensitively', () => {
  assert.equal(
    isAiJobScopedToProduct(
      { operationType: 'Edit', productId: PRODUCT_A.toUpperCase() },
      PRODUCT_A
    ),
    true,
    'a differently-cased GUID still names the same product'
  );
});

test('F-04 an Edit job\'s draft applies only to its own product', () => {
  const jobA = { operationType: 'Edit', productId: PRODUCT_A };

  assert.equal(
    isAiJobDraftApplicableToProduct(jobA, PRODUCT_A, 'Edit'),
    true,
    'the draft applies to its own product'
  );
  assert.equal(
    isAiJobDraftApplicableToProduct(jobA, PRODUCT_B, 'Edit'),
    false,
    'the draft does not apply to another product'
  );
});

test('F-04 a Create job\'s draft applies to the Create form but not to an Edit form', () => {
  const createJob = { operationType: 'Create', productId: null };

  assert.equal(
    isAiJobDraftApplicableToProduct(createJob, null, 'Create'),
    true,
    'the draft applies to the form that creates the product'
  );
  assert.equal(
    isAiJobDraftApplicableToProduct(createJob, PRODUCT_A, 'Edit'),
    false,
    'the draft does not apply to the form that edits a product'
  );
});

test('F-04 an Edit job\'s draft does not apply to the Create form', () => {
  assert.equal(
    isAiJobDraftApplicableToProduct({ operationType: 'Edit', productId: PRODUCT_A }, null, 'Create'),
    false,
    'the draft describes a product that already exists'
  );
});

test('F-04 a completed job of another product is replaced by a create, not a retry', () => {
  // The retry endpoint creates a replacement that inherits the replaced
  // job's product identity. Retrying another product's job while
  // editing this one would create a replacement bound to the *other*
  // product.
  const otherProductJob = {
    ...succeedAiJobFetch(createAiJobState(), job({
      status: AI_JOB_STATUSES.Completed,
      operationType: 'Edit',
      productId: PRODUCT_A,
      translation
    }))
  };

  assert.equal(
    resolveAiJobGenerationActionForProduct(otherProductJob, PRODUCT_B, 'Edit'),
    'create',
    'the replacement is created for this product'
  );
});

test('F-04 a completed job of this product is still replaced by a retry', () => {
  const ownProductJob = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    operationType: 'Edit',
    productId: PRODUCT_A,
    translation
  }));

  assert.equal(
    resolveAiJobGenerationActionForProduct(ownProductJob, PRODUCT_A, 'Edit'),
    'retry',
    'the retry path is preserved for the product\'s own job'
  );
});

test('F-04 the form reads the job\'s identity and scopes the draft with it', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.ok(source.includes('isAiJobDraftApplicableToProduct'),
    'the form uses the shared scoping predicate');
  assert.ok(source.includes('operationType: jobOperationType'),
    'the form reads the job\'s own operation type');
  assert.ok(source.includes('productId: jobProductId'),
    'the form reads the job\'s own product id');
});

test('F-04 the apply handler refuses a draft that belongs to another product', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const applyIndex = source.indexOf('const handleApplyAiDescription = (platform) => {');
  const applyBlock = source.slice(applyIndex, applyIndex + 2500);

  assert.ok(applyIndex !== -1, 'the apply handler exists');
  assert.ok(applyBlock.includes('jobDraftAppliesToThisProduct'),
    'the apply handler checks the product scope');
});

test('F-04 the product switch never discards the saved draft on the server', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The `initialData` effect is the product-switch path. It must clear
  // the **local** state and the Steam selection, and it must NOT call
  // `discardDraftPermanently` — that is the destructive server
  // operation that deletes the saved draft.
  const effectIndex = source.indexOf('const fresh = createInitialData(initialData);');
  const effectBlock = source.slice(effectIndex, effectIndex + 1600);

  assert.ok(effectIndex !== -1, 'the product-switch effect exists');
  assert.ok(effectBlock.includes('setSteamSearch(resetSteamSearch)'),
    'the Steam selection is reset');
  assert.ok(!effectBlock.includes('discardDraftPermanently'),
    'the product switch never performs a destructive server discard');
  assert.ok(!effectBlock.includes('discardAiGenerationJobDraft'),
    'the product switch never performs a destructive server discard');
});

test('F-04 the provider never discards the draft on a product change', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // The provider is product-agnostic; it must not tear the job down when
  // the form's product changes.
  assert.ok(!/discardDraftPermanently\(\)/.test(
    source.slice(source.indexOf('const generateJob'), source.indexOf('const generateJob') + 3000)
  ), 'the generation path never discards the draft');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-05 — The error map has exactly one implementation
 * ═══════════════════════════════════════════════════════════════════════════ */

test('F-05 the error map is one implementation, re-exported by both modules', () => {
  assert.equal(describeAiJobErrorFromMessages, describeAiJobErrorFromRequest,
    'the request module re-exports the shared map');
});

test('F-05 the shared map describes a 202 acknowledgement as a success', () => {
  // The `aiJobState.js` copy used to fall through to the generic
  // default here. The shared map keeps the `202` branch.
  assert.match(describeAiJobErrorFromMessages(202, ''), /accepted/i,
    'a 202 is described as an acceptance, not an error');
});

test('F-05 the shared map keeps the whole status vocabulary', () => {
  assert.match(describeAiJobErrorFromMessages(400, ''), /rejected/i, '400 is an invalid request');
  assert.match(describeAiJobErrorFromMessages(401, ''), /session/i, '401 is an authentication failure');
  assert.match(describeAiJobErrorFromMessages(403, ''), /permission/i, '403 is an authorization failure');
  assert.match(describeAiJobErrorFromMessages(404, ''), /could not be found/i, '404 is a missing job');
  assert.match(describeAiJobErrorFromMessages(409, ''), /already have|progress/i, '409 is a conflict');
  assert.match(describeAiJobErrorFromMessages(413, ''), /too large/i, '413 is a size error');
  assert.match(describeAiJobErrorFromMessages(422, ''), /invalid/i, '422 is an invalid request');
  assert.match(describeAiJobErrorFromMessages(429, ''), /busy/i, '429 is rate-limited');
  assert.match(describeAiJobErrorFromMessages(500, ''), /unexpected problem/i, '500 is a server problem');
  assert.match(describeAiJobErrorFromMessages(502, ''), /could not be reached|try again/i, '502 is an upstream failure');
  assert.match(describeAiJobErrorFromMessages(503, ''), /unavailable|disabled/i, '503 is unavailable');
  assert.match(describeAiJobErrorFromMessages(504, ''), /too long|try again/i, '504 is a retryable timeout');
  assert.match(describeAiJobErrorFromMessages(0, ''), /network/i, 'a network failure is reported');
});

test('F-05 the state module no longer carries its own copy of the map', () => {
  const source = readSource('src', 'utils', 'aiJobState.js');

  // The state module must import the map, never define it.
  assert.ok(source.includes("import { describeAiJobError } from './aiJobErrorMessages.js'"),
    'the state module imports the shared map');
  assert.ok(!/export const describeAiJobError = \(status, fallbackMessage\) => \{/.test(source),
    'the state module does not define its own copy');
});

test('F-05 the request module no longer carries its own copy of the map', () => {
  const source = readSource('src', 'utils', 'aiJobRequest.js');

  assert.ok(source.includes("import { describeAiJobError } from './aiJobErrorMessages.js'"),
    'the request module imports the shared map');
  assert.ok(!/export const describeAiJobError = \(status, fallbackMessage\) => \{/.test(source),
    'the request module does not define its own copy');
});

test('F-05 the shared map module is dependency-free', () => {
  const source = readSource('src', 'utils', 'aiJobErrorMessages.js');

  // A dependency-free module can be imported by both dependency-free
  // consumers without breaking their offline-test guarantee.
  assert.ok(!/^import /m.test(source), 'the shared map module imports nothing');
});

/* ═══════════════════════════════════════════════════════════════════════════
 * F-06 — The draft-edit predicate has exactly one implementation
 * ═══════════════════════════════════════════════════════════════════════════ */

test('F-06 an edited draft is detected against the generated text', () => {
  const state = {
    ...createAiJobState(),
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Completed,
    translation,
    editedDraft: 'Bản dịch đã sửa.'
  };

  assert.equal(hasEditedAiJobDraft(state), true, 'the edited draft is detected');
});

test('F-06 an unedited draft is not reported as an edit', () => {
  const state = {
    ...createAiJobState(),
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Completed,
    translation,
    editedDraft: translation.description.text
  };

  assert.equal(hasEditedAiJobDraft(state), false, 'an unedited draft is not an edit');
});

test('F-06 an empty draft is never an edit', () => {
  // The behaviour discrepancy the Phase 3 report identified: the
  // production copy in `ProductForm.jsx` compared `''` against the
  // generated text and therefore reported an empty draft as "edited",
  // which raised a spurious confirmation dialog.
  const state = {
    ...createAiJobState(),
    jobId: TRACKED_ID,
    status: AI_JOB_STATUSES.Completed,
    translation,
    editedDraft: ''
  };

  assert.equal(hasEditedAiJobDraft(state), false,
    'an empty draft is not an edit, even when a translation exists');
  assert.equal(hasEditedAiJobDraft({ editedDraft: '   ', translation }), false,
    'a whitespace-only draft is not an edit');
});

test('F-06 the form uses the shared predicate instead of its own copy', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.ok(source.includes('hasEditedAiJobDraft'), 'the form uses the shared predicate');
  assert.ok(source.includes('hasEditedAiJobDraft({ editedDraft: jobEditedDraft, translation: jobTranslation })'),
    'the job branch calls the shared predicate');
  assert.ok(!/jobEditedDraft\.trim\(\) !== extractAiDescriptionText/.test(source),
    'the inline duplicate is gone');
});

test('F-06 the shared predicate is exported by the state module', () => {
  const source = readSource('src', 'utils', 'aiJobState.js');

  assert.ok(source.includes('export const hasEditedAiJobDraft = (state) => {'),
    'the state module is the single implementation');
});

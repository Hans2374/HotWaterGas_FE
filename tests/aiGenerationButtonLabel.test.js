import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_GENERATION_BUTTON_LABELS,
  AI_JOB_STATUSES,
  createAiJobState,
  failAiJobCancel,
  hasSuccessfulAiJobTranslation,
  isAiJobCancellationPending,
  isStaleAiJobResponse,
  resolveAiJobGenerationButton,
  startAiJobCancel,
  succeedAiJobCancel,
  succeedAiJobFetch,
  succeedAiJobRetry,
  succeedAiJobSubmission
} from '../src/utils/aiJobState.js';

/**
 * Offline tests for the single generation control's label.
 *
 * Run with:
 *   node --test tests/
 *
 * ── What is being pinned ────────────────────────────────────────────────
 * The admin UI exposes exactly **one** generation action. Its label is
 * derived from two genuinely independent facts:
 *
 *   * whether a **successful translation exists**, and
 *   * whether a job is **running**, **being cancelled**, or at rest.
 *
 * The label must never be inferred from the *latest* job's status alone.
 * A failed or cancelled **regeneration** leaves the previous successful
 * translation in place, so the label must still say "Regenerate"; a
 * failed or cancelled **first** generation leaves nothing behind, so it
 * must say "Generate".
 *
 * The eight documented states are covered one by one below, plus the
 * cancellation-pending / cancellation-completed distinction and the
 * late-response guards.
 */

/* ── Fixtures ──────────────────────────────────────────────────────────── */

/**
 * A representative successful translation, matching the backend's shape.
 */
const translation = {
  schemaVersion: '3',
  description: { text: 'Aurora Echo là một trò chơi phiêu lưu.', language: 'vi', wordCount: 6 },
  platforms: { values: ['Windows', 'macOS'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: { minimum: { os: { value: 'Windows 10' } }, recommended: {} }
};

/**
 * Build a job payload, as the backend's `AiGenerationJobResponse`
 * returns it.
 *
 * @param {object} overrides
 * @returns {object}
 */
const job = (overrides = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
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

/**
 * Build a state that already remembers a successful translation.
 *
 * It models the situation the label matrix calls "a successful
 * translation exists": the last completed job produced a translation,
 * and that translation survived whatever came afterwards.
 *
 * @param {object} [overrides]
 * @returns {object}
 */
const stateWithSuccessfulTranslation = (overrides = {}) => {
  let state = createAiJobState();
  state = succeedAiJobFetch(state, job({
    status: AI_JOB_STATUSES.Completed,
    translation,
    completedAt: '2024-01-16T10:05:00Z'
  }));

  return { ...state, ...overrides };
};

/* ── The label vocabulary ──────────────────────────────────────────────── */

test('the four labels are the documented ones', () => {
  assert.equal(AI_GENERATION_BUTTON_LABELS.Generate, 'Generate Translation');
  assert.equal(AI_GENERATION_BUTTON_LABELS.Regenerate, 'Regenerate Translation');
  assert.equal(AI_GENERATION_BUTTON_LABELS.Translating, 'Translating...');
  assert.equal(AI_GENERATION_BUTTON_LABELS.Cancelling, 'Cancelling...');
});

/* ── The eight documented states ───────────────────────────────────────── */

test('state 1 — no successful translation and idle reads Generate Translation', () => {
  const state = createAiJobState();
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Generate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, false, 'no translation is known');
  assert.equal(button.running, false, 'nothing is running');
  assert.equal(button.cancellationPending, false, 'no cancellation is pending');
});

test('state 2 — a successful translation exists reads Regenerate Translation', () => {
  const state = stateWithSuccessfulTranslation();
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Regenerate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, true, 'the translation is known');
});

test('state 3 — a running generation reads Translating and is disabled', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing,
    cancelRequested: false
  };
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Translating...', 'the label');
  assert.equal(button.disabled, true, 'the control is disabled');
  assert.equal(button.running, true, 'the job is running');
  assert.equal(button.cancellationPending, false, 'no cancellation is pending');
});

test('state 3 — a queued generation also reads Translating and is disabled', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Queued,
    cancelRequested: false
  };
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Translating...', 'the label');
  assert.equal(button.disabled, true, 'the control is disabled');
});

test('state 4 — a pending cancellation reads Cancelling and is disabled', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing,
    cancelRequested: true
  };
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Cancelling...', 'the label');
  assert.equal(button.disabled, true, 'the control is disabled');
  assert.equal(button.cancellationPending, true, 'the cancellation is pending');
});

test('state 5 — a failed first generation reads Generate Translation', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Failed,
    cancelRequested: false,
    translation: null,
    lastSuccessfulTranslation: null
  };
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Generate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, false, 'nothing succeeded');
});

test('state 6 — a cancelled first generation reads Generate Translation', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Cancelled,
    cancelRequested: true,
    translation: null,
    lastSuccessfulTranslation: null
  };
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Generate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, false, 'nothing succeeded');
});

test('state 7 — a failed regeneration keeps the previous translation and reads Regenerate', () => {
  // The previous successful translation survives the failed attempt.
  const state = stateWithSuccessfulTranslation({
    status: AI_JOB_STATUSES.Failed,
    translation: null
  });
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Regenerate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, true, 'the previous translation survived');
});

test('state 8 — a cancelled regeneration keeps the previous translation and reads Regenerate', () => {
  const state = stateWithSuccessfulTranslation({
    status: AI_JOB_STATUSES.Cancelled,
    cancelRequested: true,
    translation: null
  });
  const button = resolveAiJobGenerationButton(state);

  assert.equal(button.label, 'Regenerate Translation', 'the label');
  assert.equal(button.disabled, false, 'the control is enabled');
  assert.equal(button.hasSuccessfulTranslation, true, 'the previous translation survived');
});

/* ── The label is not inferred from the latest job's status ────────────── */

test('a failed job with no remembered translation does not read Regenerate', () => {
  // The regression this guards: the label was derived from the job's
  // status, so a *failed* job always read "Regenerate" — even when no
  // successful translation had ever existed.
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Failed,
    translation: null,
    lastSuccessfulTranslation: null
  };

  assert.equal(resolveAiJobGenerationButton(state).label, 'Generate Translation');
});

test('a cancelled job with no remembered translation does not read Regenerate', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Cancelled,
    cancelRequested: true,
    translation: null,
    lastSuccessfulTranslation: null
  };

  assert.equal(resolveAiJobGenerationButton(state).label, 'Generate Translation');
});

test('the existence of a translation is reported independently of the status', () => {
  const withTranslation = stateWithSuccessfulTranslation();
  const withoutTranslation = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Completed,
    translation: null,
    lastSuccessfulTranslation: null
  };

  assert.equal(hasSuccessfulAiJobTranslation(withTranslation), true);
  assert.equal(hasSuccessfulAiJobTranslation(withoutTranslation), false);
});

/* ── A cancellation pending is not a cancellation completed ────────────── */

test('a durable cancel flag on a terminal job is not a pending cancellation', () => {
  // The backend's `CancelRequested` flag is durable: it stays set on the
  // row even after the job reached the terminal `Cancelled` state. It
  // therefore answers "was a cancellation ever requested?", never "is a
  // cancellation in flight right now?".
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Cancelled,
    cancelRequested: true
  };

  assert.equal(isAiJobCancellationPending(state), false, 'nothing is pending any more');
  assert.equal(resolveAiJobGenerationButton(state).cancellationPending, false);
});

test('a durable cancel flag on a running job is a pending cancellation', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing,
    cancelRequested: true
  };

  assert.equal(isAiJobCancellationPending(state), true, 'the cancellation is pending');
  assert.equal(resolveAiJobGenerationButton(state).cancellationPending, true);
});

test('clicking Cancel changes the label to Cancelling immediately', () => {
  // The click must not wait for a round-trip: the state changes before
  // the request is even issued.
  const state = startAiJobCancel({
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing
  });

  assert.equal(state.isCancelling, true, 'the request is in flight');
  assert.equal(state.cancelRequested, true, 'the cancellation was requested optimistically');
  assert.equal(resolveAiJobGenerationButton(state).label, 'Cancelling...');
  assert.equal(resolveAiJobGenerationButton(state).disabled, true);
});

test('a 202 acknowledgement does not claim the cancellation is complete', () => {
  // A processing job is only cancel-*requested*: the upstream request is
  // still in flight, so the label must still say "Cancelling...".
  let state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing
  };
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, {
    id: '11111111-1111-1111-1111-111111111111',
    status: 'Processing',
    cancelRequested: true,
    alreadyCancelled: false
  });

  assert.equal(state.isCancelling, false, 'the request finished');
  assert.equal(state.status, 'Processing', 'the job is still processing');
  assert.equal(resolveAiJobGenerationButton(state).label, 'Cancelling...');
  assert.equal(resolveAiJobGenerationButton(state).cancellationPending, true);
});

test('a confirmed terminal cancellation restores the correct label', () => {
  let state = stateWithSuccessfulTranslation({ status: AI_JOB_STATUSES.Processing });
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, {
    id: '11111111-1111-1111-1111-111111111111',
    status: 'Cancelled',
    cancelRequested: true,
    alreadyCancelled: true
  });

  assert.equal(resolveAiJobGenerationButton(state).label, 'Regenerate Translation',
    'the previous successful translation is still there');
  assert.equal(resolveAiJobGenerationButton(state).disabled, false);
  assert.equal(resolveAiJobGenerationButton(state).cancellationPending, false);
});

test('a confirmed terminal cancellation of a first generation restores Generate', () => {
  let state = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, {
    id: '11111111-1111-1111-1111-111111111111',
    status: 'Cancelled',
    cancelRequested: true,
    alreadyCancelled: true
  });

  assert.equal(resolveAiJobGenerationButton(state).label, 'Generate Translation');
  assert.equal(resolveAiJobGenerationButton(state).disabled, false);
});

test('a failed cancel request withdraws the optimistic flag', () => {
  let state = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };
  state = startAiJobCancel(state);
  state = failAiJobCancel(state, { status: 500, message: 'Boom.' });

  assert.equal(state.cancelRequested, false, 'the flag is withdrawn');
  assert.equal(resolveAiJobGenerationButton(state).label, 'Translating...',
    'the control reflects the job that is still running');
});

/* ── Late responses ────────────────────────────────────────────────────── */

test('a response for an older job is recognised as stale', () => {
  const state = {
    ...createAiJobState(),
    jobId: '22222222-2222-2222-2222-222222222222',
    createdAt: '2024-01-16T11:00:00Z'
  };

  const older = job({
    id: '11111111-1111-1111-1111-111111111111',
    createdAt: '2024-01-16T10:00:00Z',
    status: AI_JOB_STATUSES.Completed,
    translation
  });

  assert.equal(isStaleAiJobResponse(state, older), true,
    'the older job is stale against the newer one');
});

test('a response for the same job is never stale', () => {
  const state = {
    ...createAiJobState(),
    jobId: '11111111-1111-1111-1111-111111111111',
    createdAt: '2024-01-16T10:00:00Z'
  };

  const same = job({ id: '11111111-1111-1111-1111-111111111111' });

  assert.equal(isStaleAiJobResponse(state, same), false,
    'an ordinary polling tick is never stale');
});

test('a late response from an older job does not overwrite a newer draft', () => {
  let state = createAiJobState();
  state = succeedAiJobFetch(state, job({
    id: '22222222-2222-2222-2222-222222222222',
    status: AI_JOB_STATUSES.Completed,
    translation,
    createdAt: '2024-01-16T11:00:00Z'
  }));

  const older = job({
    id: '11111111-1111-1111-1111-111111111111',
    status: AI_JOB_STATUSES.Completed,
    translation: { description: { text: 'Bản dịch cũ.' } },
    createdAt: '2024-01-16T10:00:00Z'
  });

  const next = succeedAiJobFetch(state, older);

  assert.equal(next.jobId, '22222222-2222-2222-2222-222222222222',
    'the newer job is still tracked');
  assert.equal(next.translation.description.text, translation.description.text,
    'the newer draft was not overwritten');
});

test('a newer job replaces the older one and becomes the current draft', () => {
  let state = createAiJobState();
  state = succeedAiJobFetch(state, job({
    id: '11111111-1111-1111-1111-111111111111',
    status: AI_JOB_STATUSES.Completed,
    translation,
    createdAt: '2024-01-16T10:00:00Z'
  }));

  const newer = job({
    id: '22222222-2222-2222-2222-222222222222',
    status: AI_JOB_STATUSES.Completed,
    translation: { description: { text: 'Bản dịch mới.' } },
    createdAt: '2024-01-16T11:00:00Z'
  });

  const next = succeedAiJobFetch(state, newer);

  assert.equal(next.jobId, '22222222-2222-2222-2222-222222222222', 'the newer job is tracked');
  assert.equal(next.translation.description.text, 'Bản dịch mới.', 'the newer draft is current');
});

test('a response with an unreadable timestamp is accepted rather than discarded', () => {
  const state = {
    ...createAiJobState(),
    jobId: '22222222-2222-2222-2222-222222222222',
    createdAt: '2024-01-16T11:00:00Z'
  };

  const undated = job({
    id: '11111111-1111-1111-1111-111111111111',
    createdAt: null
  });

  assert.equal(isStaleAiJobResponse(state, undated), false,
    'a timestamp that cannot be read is not evidence of staleness');
});

/* ── The draft-preservation rules ──────────────────────────────────────── */

test('a successful translation is remembered when a new job starts', () => {
  let state = stateWithSuccessfulTranslation();
  state = succeedAiJobSubmission(state, job({ id: '33333333-3333-3333-3333-333333333333' }));

  assert.equal(state.translation, null, 'the current draft is cleared');
  assert.notEqual(state.lastSuccessfulTranslation, null,
    'the last successful translation is remembered');

  // The new job is running, so the control reports the running state.
  assert.equal(resolveAiJobGenerationButton(state).label, 'Translating...');

  // Once the new attempt fails, the remembered translation is what the
  // label describes again — a *replacement* is still what the control
  // would do.
  const failed = succeedAiJobFetch(state, job({
    id: '33333333-3333-3333-3333-333333333333',
    status: AI_JOB_STATUSES.Failed,
    translation: null,
    createdAt: '2024-01-16T11:00:00Z'
  }));

  assert.equal(resolveAiJobGenerationButton(failed).label, 'Regenerate Translation',
    'the label still describes a replacement, not a first translation');
});

test('a successful translation is remembered when a retry starts', () => {
  let state = stateWithSuccessfulTranslation();
  state = succeedAiJobRetry(state, job({ id: '33333333-3333-3333-3333-333333333333' }));

  assert.notEqual(state.lastSuccessfulTranslation, null,
    'the last successful translation is remembered');

  // The replacement job is running, so the control reports that.
  assert.equal(resolveAiJobGenerationButton(state).label, 'Translating...');

  const failed = succeedAiJobFetch(state, job({
    id: '33333333-3333-3333-3333-333333333333',
    status: AI_JOB_STATUSES.Failed,
    translation: null,
    createdAt: '2024-01-16T11:00:00Z'
  }));

  assert.equal(resolveAiJobGenerationButton(failed).label, 'Regenerate Translation',
    'the previous successful translation survives the failed replacement');
});

test('a failed attempt does not erase the remembered translation', () => {
  let state = stateWithSuccessfulTranslation();

  // A failed fetch for a *different* job leaves the remembered
  // translation alone.
  state = succeedAiJobFetch(state, job({
    id: '33333333-3333-3333-3333-333333333333',
    status: AI_JOB_STATUSES.Failed,
    translation: null,
    createdAt: '2024-01-16T11:00:00Z'
  }));

  assert.notEqual(state.lastSuccessfulTranslation, null,
    'the previous successful translation survives');
  assert.equal(resolveAiJobGenerationButton(state).label, 'Regenerate Translation');
});

test('a cancelled first generation creates no applicable draft', () => {
  let state = createAiJobState();
  state = succeedAiJobSubmission(state, job());
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, {
    id: '11111111-1111-1111-1111-111111111111',
    status: 'Cancelled',
    cancelRequested: true,
    alreadyCancelled: true
  });

  assert.equal(state.translation, null, 'there is no draft');
  assert.equal(state.lastSuccessfulTranslation, null, 'nothing succeeded');
  assert.equal(resolveAiJobGenerationButton(state).label, 'Generate Translation');
});

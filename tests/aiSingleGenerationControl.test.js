import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  AI_JOB_STATUSES,
  createAiJobState,
  failAiJobRetry,
  failAiJobSubmission,
  resolveAiJobGenerationAction,
  startAiJobSubmission,
  succeedAiJobFetch,
  succeedAiJobRetry,
  succeedAiJobSubmission
} from '../src/utils/aiJobState.js';

/**
 * Offline tests for the single generation control and the
 * new-generation-replaces-the-previous-draft lifecycle.
 *
 * ── The desired experience ─────────────────────────────────────────────────
 *
 *   **One generation button and one active translation draft.**
 *
 * A new successful generation replaces the previous active translation
 * automatically. The administrator is never asked to discard the
 * previous translation first, and the previous translation is never
 * left behind as a second, competing active version.
 *
 * ── The two operations behind the one button ───────────────────────────────
 *
 *   * a **completed** job is replaced through the backend's *retry*
 *     endpoint, which creates a new job pointing back at the one it
 *     replaces — so the attempt chain stays readable while the old row
 *     is never reset, revived or reactivated;
 *   * a **failed** or **cancelled** job has no result to replace, so a
 *     fresh *create* is the honest operation.
 *
 * ── The failure rule ───────────────────────────────────────────────────────
 *
 * A failed generation must **never** destroy a valid existing draft.
 * The last successful translation stays on screen and stays applicable.
 */

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** A translation carrying the fields the UI reads. */
const translation = {
  description: {
    text: 'Aurora Echo là một trò chơi phiêu lưu.',
    language: 'vi',
    wordCount: 7
  },
  platforms: { values: ['Windows'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: { minimum: {}, recommended: {} }
};

/** A completed job, as the backend returned it. */
const completedJob = {
  id: 'job-1',
  operationType: 'Create',
  steamAppId: 620,
  productId: null,
  productName: 'Aurora Echo',
  status: AI_JOB_STATUSES.Completed,
  stage: null,
  progressMessage: '',
  attemptCount: 1,
  cancelRequested: false,
  createdAt: '2026-01-01T10:00:00Z',
  startedAt: '2026-01-01T10:00:01Z',
  updatedAt: '2026-01-01T10:00:30Z',
  completedAt: '2026-01-01T10:00:30Z',
  nextAttemptAt: null,
  errorCode: null,
  errorMessage: null,
  editedDraft: null,
  translation,
  replacementJobId: null
};

/** The state of a client that is showing a completed translation. */
const stateWithCompletedJob = () => succeedAiJobFetch(createAiJobState(), completedJob);

/* ── 1. Exactly one generation action is rendered ────────────────────────── */

test('the panel renders exactly one generation control', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  // One button starts a generation. The two former controls are gone.
  assert.ok(!source.includes('Try again'), 'the "Try again" label is gone');
  assert.ok(!source.includes('Translate Steam Description'),
    'the separate first-translation label is gone');
  assert.ok(!source.includes('onRetryJob'), 'the separate retry handler prop is gone');
  assert.ok(!source.includes('canRetry'), 'the separate retry eligibility prop is gone');
});

test('the panel has no second control that starts an equivalent generation', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  // The single control is the only thing wired to the generation
  // callback.
  const generationHandlers = source.match(/onRegenerate\(\)/g) || [];
  assert.equal(generationHandlers.length, 1,
    'exactly one call site starts a generation');
});

test('the legacy retry confirmation is gone from the state module', () => {
  const source = readSource('src', 'utils', 'aiDescriptionState.js');

  assert.ok(!source.includes('isConfirmingRetry'), 'the retry confirmation flag is gone');
  assert.ok(!source.includes('requestAiDescriptionRetryConfirmation'),
    'the retry confirmation request is gone');
  assert.ok(!source.includes('confirmAiDescriptionRetry'),
    'the retry confirmation is gone');
});

/* ── 2 & 3. A new generation replaces the previous active draft ──────────── */

test('a new job submission clears the previous translation', () => {
  const before = stateWithCompletedJob();
  assert.equal(before.translation, translation, 'the old translation is on screen');

  const after = succeedAiJobSubmission(before, {
    id: 'job-2',
    status: AI_JOB_STATUSES.Queued,
    steamAppId: 620,
    productName: 'Aurora Echo',
    translation: null,
    editedDraft: null
  });

  assert.equal(after.translation, null,
    'the previous translation is no longer the current draft');
  assert.equal(after.editedDraft, '', 'the previous draft text is cleared');
  assert.equal(after.jobId, 'job-2', 'the client tracks the new job');
});

test('a successful new generation installs the new translation', () => {
  const newTranslation = {
    ...translation,
    description: { ...translation.description, text: 'Aurora Echo là trò chơi mới.' }
  };

  const after = succeedAiJobFetch(
    succeedAiJobSubmission(stateWithCompletedJob(), {
      id: 'job-2',
      status: AI_JOB_STATUSES.Queued,
      steamAppId: 620,
      productName: 'Aurora Echo'
    }),
    {
      id: 'job-2',
      status: AI_JOB_STATUSES.Completed,
      steamAppId: 620,
      productName: 'Aurora Echo',
      translation: newTranslation,
      editedDraft: null
    }
  );

  assert.equal(after.translation, newTranslation,
    'the new translation is the current result');
  assert.equal(after.editedDraft, 'Aurora Echo là trò chơi mới.',
    'the new text is the working copy');
  assert.equal(after.jobId, 'job-2', 'the new job is tracked');
});

test('the previous draft is dropped when a different job is fetched', () => {
  // The client is showing job-1 with unsaved edits, and the server
  // reports job-2. Job-2 is the replacement, so job-1's draft is gone.
  const before = {
    ...stateWithCompletedJob(),
    editedDraft: 'Bản dịch đã sửa.',
    editedDraftDirty: true
  };

  const after = succeedAiJobFetch(before, {
    id: 'job-2',
    status: AI_JOB_STATUSES.Completed,
    steamAppId: 620,
    productName: 'Aurora Echo',
    translation,
    editedDraft: null
  });

  assert.equal(after.editedDraft, translation.description.text,
    'the replacement job\'s own text is the working copy');
  assert.equal(after.editedDraftDirty, false,
    'the replaced draft\'s unsaved edits are no longer dirty');
});

test('the same job keeps the local draft when it is refetched', () => {
  // An ordinary polling tick must never fight the administrator's
  // unsaved edits.
  const before = {
    ...stateWithCompletedJob(),
    editedDraft: 'Bản dịch đã sửa.',
    editedDraftDirty: true
  };

  const after = succeedAiJobFetch(before, completedJob);

  assert.equal(after.editedDraft, 'Bản dịch đã sửa.',
    'the unsaved edit survives a refetch of the same job');
  assert.equal(after.editedDraftDirty, true, 'the draft is still dirty');
});

/* ── 4. The previous draft cannot be applied after replacement ──────────── */

test('the previous translation is not applicable after a replacement', () => {
  const after = succeedAiJobSubmission(stateWithCompletedJob(), {
    id: 'job-2',
    status: AI_JOB_STATUSES.Queued,
    steamAppId: 620,
    productName: 'Aurora Echo',
    translation: null,
    editedDraft: null
  });

  // The panel shows the translation and offers "Apply to Form" only
  // when there is one. A cleared translation means neither.
  assert.equal(after.translation, null, 'there is no translation to apply');
  assert.ok(!after.translation, 'the apply action has nothing to apply');
});

test('the retry transition also replaces the previous translation', () => {
  const after = succeedAiJobRetry(stateWithCompletedJob(), {
    id: 'job-3',
    status: AI_JOB_STATUSES.Queued,
    steamAppId: 620,
    productName: 'Aurora Echo',
    translation: null,
    editedDraft: null
  });

  assert.equal(after.translation, null,
    'the replaced translation is no longer the current result');
  assert.equal(after.jobId, 'job-3', 'the replacement job is tracked');
});

/* ── 5. A failed regeneration preserves the previous draft ───────────────── */

test('a failed submission preserves the previous draft', () => {
  const before = stateWithCompletedJob();

  const after = failAiJobSubmission(startAiJobSubmission(before), {
    status: 502,
    message: 'The AI description service could not be reached.'
  });

  assert.equal(after.translation, translation,
    'the last successful translation is still on screen');
  assert.equal(after.editedDraft, translation.description.text,
    'the draft text is intact');
  assert.equal(after.error.status, 502, 'the failure is reported');
});

test('a failed retry preserves the previous draft', () => {
  const before = stateWithCompletedJob();

  const after = failAiJobRetry(startAiJobSubmission(before), {
    status: 502,
    message: 'The AI description service could not be reached.'
  });

  assert.equal(after.translation, translation,
    'the last successful translation is still on screen');
  assert.equal(after.editedDraft, translation.description.text,
    'the draft text is intact');
  assert.equal(after.error.status, 502, 'the failure is reported');
});

test('starting a generation preserves the previous draft', () => {
  // The draft must survive the *start* of a generation, so that a
  // failure leaves the administrator with their last good text.
  const after = startAiJobSubmission(stateWithCompletedJob());

  assert.equal(after.translation, translation,
    'the previous translation survives while the new one is produced');
  assert.equal(after.editedDraft, translation.description.text,
    'the previous draft text survives');
  assert.equal(after.error, null, 'the stale error is cleared');
});

/* ── 6. Another attempt can be started after a failure ──────────────────── */

test('a failed job can be attempted again through the same control', () => {
  const failed = {
    ...stateWithCompletedJob(),
    status: AI_JOB_STATUSES.Failed,
    errorCode: 'provider_unavailable',
    errorMessage: 'The provider did not respond.'
  };

  assert.equal(resolveAiJobGenerationAction(failed), 'create',
    'the single control starts a fresh attempt after a failure');
});

test('the action is a create for a cancelled job', () => {
  const cancelled = {
    ...stateWithCompletedJob(),
    status: AI_JOB_STATUSES.Cancelled
  };

  assert.equal(resolveAiJobGenerationAction(cancelled), 'create',
    'the single control starts a fresh attempt after a cancellation');
});

test('the action is a create when there is no job at all', () => {
  assert.equal(resolveAiJobGenerationAction(createAiJobState()), 'create',
    'the first translation is a create');
});

test('the action is a retry for a completed job', () => {
  // A completed job has a result to replace, so the replacement goes
  // through the retry endpoint, which keeps the attempt chain.
  assert.equal(resolveAiJobGenerationAction(stateWithCompletedJob()), 'retry',
    'a completed result is replaced through the retry endpoint');
});

test('the action is nothing while a job is running', () => {
  const running = {
    ...stateWithCompletedJob(),
    status: AI_JOB_STATUSES.Processing
  };

  assert.equal(resolveAiJobGenerationAction(running), null,
    'no generation starts while a job occupies the slot');
});

test('the action is nothing while a cancellation is unconfirmed', () => {
  const cancelling = {
    ...stateWithCompletedJob(),
    status: AI_JOB_STATUSES.Processing,
    cancelRequested: true
  };

  assert.equal(resolveAiJobGenerationAction(cancelling), null,
    'no generation starts while the cancellation awaits confirmation');
});

/* ── 7. Duplicate generation submissions remain prevented ───────────────── */

test('the form refuses a duplicate generation submission', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The guard is a ref, so two clicks in the same tick are caught.
  assert.ok(source.includes('aiDescriptionInFlightRef.current'),
    'the in-flight guard is present');
  assert.ok(source.includes('if (aiDescriptionInFlightRef.current) return;'),
    'the duplicate submission is refused');
});

test('the generation control is disabled while a job is running', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  // The control is disabled while it is busy, while the lifecycle says
  // so, while the form is disabled, or while no generation may start.
  assert.match(
    source,
    /disabled=\{isBusy \|\| buttonDisabledByState \|\| isDisabled \|\| !canGenerate\}/,
    'the control is disabled while busy or while no generation may start');
});

test('the backend one-active-job rule is still honoured by the client', () => {
  const source = readSource('src', 'utils', 'aiJobState.js');

  assert.ok(source.includes('hasActiveAiJob(state)'),
    'an active job blocks a new generation');
});

/* ── 8. Cancellation and terminal reconciliation still work ─────────────── */

test('a terminal job is reconciled from the recent-jobs list by id', () => {
  const state = readSource('src', 'utils', 'aiJobState.js');

  assert.ok(state.includes('selectReconciledAiJob'),
    'the reconciliation selector still exists');
  assert.ok(state.includes("candidate?.id ?? candidate?.jobId) === currentJobId"),
    'the terminal job is still matched by its id');
});

test('the terminal-monotone rule survives', () => {
  const source = readSource('src', 'utils', 'aiJobState.js');

  assert.ok(source.includes('isTerminalAiJobStatus(state.status) && isActiveAiJobStatus(next.status)'),
    'a terminal job is never reactivated');
});

test('the cancellation control and its safeguards are untouched', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(source.includes('onCancelJob'), 'the cancel control is still wired');
  assert.ok(source.includes('jobCancelRequested'), 'the cancel-requested state is still honoured');
  assert.ok(source.includes('isCancelling'), 'the in-flight cancellation is still honoured');
});

test('the discard confirmation is still a separate confirmation', () => {
  const source = readSource('src', 'utils', 'aiDescriptionState.js');

  assert.ok(source.includes('isConfirmingDiscard'), 'the discard confirmation still exists');
  assert.ok(source.includes('isConfirmingReplace'), 'the replace confirmation still exists');
});

/* ── 9. Apply to Form styling and the removed instruction ───────────────── */

test('the Apply control keeps the primary styling with a black label', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(source.includes('btn btn-primary ai-draft-apply-button'),
    'the apply control keeps the primary-button styling');
});

test('the apply row has no instruction text', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  const row = source.slice(
    source.indexOf('ai-draft-apply-row'),
    source.indexOf('ai-draft-apply-row') + 900
  );

  assert.ok(!row.includes('ai-draft-hint'), 'the apply row carries no hint element');
  assert.ok(!row.includes('Save the product separately'),
    'the save instruction is gone');
});

/* ── 10 & 11. The product name mapping and the form are unchanged ────────── */

test('the empty-only product name mapping is unchanged', () => {
  const source = readSource('src', 'utils', 'aiDescriptionMapping.js');

  assert.ok(source.includes('currentProductName'), 'the current name is still read');
  assert.ok(source.includes('steamTitle'), 'the Steam title is still used');
  assert.ok(source.includes("if (existingName.length === 0 && candidateTitle.length > 0)"),
    'the empty-only rule is intact');
});

test('the apply still writes the product name into the form', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.ok(source.includes('next.name = patch.name;'),
    'the applied name is written into the form field');
  assert.ok(source.includes('currentProductName: formData.name'),
    'the form supplies its own name');
  assert.ok(source.includes('steamTitle: draftSteamTitle'),
    'the form supplies the draft\'s own source title');
});

test('the product save payload is unchanged', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.ok(source.includes('name: formData.name.trim()'), 'the name still reaches the payload');
  assert.ok(source.includes('description: formData.description.trim()'),
    'the description still reaches the payload');
  assert.ok(source.includes('platform: formData.platform.trim()'),
    'the platform still reaches the payload');
});

test('the generation handler never writes to the product form', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const generateIndex = source.indexOf('const handleGenerateAiDescription = async () => {');
  const applyIndex = source.indexOf('const handleApplyAiDescription = (platform) => {');
  assert.ok(generateIndex !== -1 && applyIndex !== -1, 'both handlers exist');

  const generateBlock = source.slice(generateIndex, applyIndex);
  assert.ok(!generateBlock.includes('setFormData'),
    'the generation handler never writes to the product form');
});

/* ── The provider exposes the unified action ────────────────────────────── */

test('the provider exposes the unified generation action', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('generateJob'), 'the unified action is exposed');
  assert.ok(source.includes('resolveAiJobGenerationAction'),
    'the provider uses the shared decision');
});

test('the unified action uses the retry endpoint for a completed job', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes("if (action === 'retry')"),
    'a completed result is replaced through the retry endpoint');
  assert.ok(source.includes('retryJob({'),
    'the retry path is taken and it carries the Steam identity');
});

test('the retry path forwards the current Steam selection', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // The replacement job is generated for the game the administrator
  // currently has selected, so the identity travels with the retry.
  assert.ok(source.includes('AI_JOB_RETRY_IDENTITY_PRESENT'),
    'the retry branch states the identity-present intent');
  assert.ok(/retryJob\(\{\s*productName,\s*steamAppId\s*\}\)/.test(source),
    'the retry call carries the selected App ID and title');
});

test('the retry path does not fall back to the replaced job\'s identity', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  // A retry call that omits the identity would let the backend reuse the
  // replaced job's game — the defect this change exists to fix.
  assert.ok(!/retryJob\(\s*\)/.test(source),
    'no retry call omits the identity');
  assert.ok(!source.includes('return retryJob();'),
    'the retry call always carries the identity');
});

test('the unified action uses the create endpoint otherwise', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('createAiGenerationJob('),
    'a first attempt and a post-failure attempt both create a job');
});

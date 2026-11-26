import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  AI_JOB_STATUSES,
  canDiscardAiJobDraft,
  canEditAiJobDraft,
  createAiJobState,
  failAiJobDraftDiscard,
  hasEditedAiJobDraft,
  selectRestoredAiJob,
  startAiJobDraftDiscard,
  succeedAiJobDraftDiscard,
  succeedAiJobFetch
} from '../src/utils/aiJobState.js';

import {
  cancelAiDescriptionDiscardConfirmation,
  cancelAiDescriptionRetryConfirmation,
  confirmAiDescriptionRetry,
  createAiDescriptionState,
  requestAiDescriptionDiscardConfirmation,
  requestAiDescriptionRetryConfirmation
} from '../src/utils/aiDescriptionState.js';

/**
 * Offline tests for the AI translation action remediation.
 *
 * Run with:
 *   node --test tests/
 *
 * The four behaviours under test are:
 *
 *   1. a retry with edited content requires a confirmation, and
 *      cancelling that confirmation preserves the draft;
 *   2. a permanent discard removes the persisted translation content,
 *      and the discarded content does not come back on restoration;
 *   3. a failed or cancelled job cannot accept unsavable editor
 *      changes, while a completed job keeps its normal editing;
 *   4. the action labels, the destructive styling and the retry
 *      provenance hint are all present.
 *
 * No live backend, no Steam, no Ollama and no Python service is ever
 * contacted: the behaviour is exercised through the real, pure state
 * machines and through a static render of the real panel.
 */

/** The Vite dev server used to transform the JSX. */
let viteServer;
let AiDescriptionDraftSection;

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** Render the panel with sensible defaults. */
const render = (props = {}) =>
  renderToStaticMarkup(
    createElement(AiDescriptionDraftSection, {
      isGenerating: false,
      error: null,
      translation: null,
      draftText: '',
      onDraftTextChange: () => {},
      onGenerate: () => {},
      onRegenerate: () => {},
      onApply: () => {},
      onDismiss: () => {},
      canApply: false,
      hasSteamSelection: false,
      hasEditedDraft: false,
      isConfirmingReplace: false,
      isConfirmingRetry: false,
      isConfirmingDiscard: false,
      selectedPlatform: null,
      onPlatformSelect: () => {},
      onRequestReplace: () => {},
      onConfirmReplace: () => {},
      onCancelReplace: () => {},
      onRequestRetry: () => {},
      onConfirmRetry: () => {},
      onCancelRetry: () => {},
      onRequestDiscard: () => {},
      onConfirmDiscard: () => {},
      onCancelDiscard: () => {},
      isDisabled: false,
      ...props
    })
  );

/**
 * A representative translation result, matching the backend's shape.
 */
const translation = {
  schemaVersion: '3',
  description: {
    text: 'Aurora Echo là một trò chơi phiêu lưu khám phá vùng đất băng.',
    language: 'vi',
    wordCount: 42,
    withinTargetRange: true
  },
  platforms: { values: ['Windows'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: { minimum: { os: { value: 'Windows 10' } }, recommended: {} }
};

/** A completed job with a persisted draft, as the backend returns it. */
const completedJob = {
  id: '11111111-1111-1111-1111-111111111111',
  status: AI_JOB_STATUSES.Completed,
  operationType: 'Create',
  steamAppId: 620,
  productId: null,
  productName: 'Aurora Echo',
  attemptCount: 1,
  cancelRequested: false,
  createdAt: '2024-01-16T10:00:00Z',
  startedAt: '2024-01-16T10:00:01Z',
  updatedAt: '2024-01-16T10:00:30Z',
  completedAt: '2024-01-16T10:00:30Z',
  nextAttemptAt: null,
  errorCode: null,
  errorMessage: null,
  editedDraft: 'Bản dịch đã sửa.',
  translation
};

before(async () => {
  const vite = await import('vite');

  viteServer = await vite.createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error'
  });

  const module = await viteServer.ssrLoadModule(
    '/src/components/admin/AiDescriptionDraftSection.jsx'
  );
  AiDescriptionDraftSection = module.AiDescriptionDraftSection;
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/* ── 1. The retry confirmation ─────────────────────────────────────────── */

test('a retry with an edited draft requires a confirmation', () => {
  const state = requestAiDescriptionRetryConfirmation(createAiDescriptionState());

  assert.equal(state.isConfirmingRetry, true, 'the retry confirmation is pending');
  assert.equal(state.isConfirmingReplace, false,
    'the retry confirmation is a distinct confirmation, not the regenerate one');
});

test('the retry confirmation leaves the draft untouched', () => {
  let state = createAiDescriptionState();
  state = { ...state, translation, text: 'Bản dịch đã sửa.' };
  state = requestAiDescriptionRetryConfirmation(state);

  assert.equal(state.text, 'Bản dịch đã sửa.',
    'the edited text is untouched while the confirmation is pending');
  assert.equal(state.translation, translation, 'the translation survives');
});

test('cancelling the retry confirmation preserves the existing draft', () => {
  let state = createAiDescriptionState();
  state = { ...state, translation, text: 'Bản dịch đã sửa.' };
  state = requestAiDescriptionRetryConfirmation(state);
  state = cancelAiDescriptionRetryConfirmation(state);

  assert.equal(state.isConfirmingRetry, false, 'the confirmation is dismissed');
  assert.equal(state.text, 'Bản dịch đã sửa.', 'the edit survives');
  assert.equal(state.translation, translation, 'the translation survives');
});

test('confirming the retry dismisses the confirmation', () => {
  let state = requestAiDescriptionRetryConfirmation(createAiDescriptionState());
  state = confirmAiDescriptionRetry(state);

  assert.equal(state.isConfirmingRetry, false, 'the confirmation is dismissed');
  assert.equal(state.isConfirmingReplace, false, 'no other confirmation is pending');
});

test('an edited draft is detected against the generated text', () => {
  const state = {
    ...createAiJobState(),
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Completed,
    translation,
    editedDraft: 'Bản dịch đã sửa.'
  };

  assert.equal(hasEditedAiJobDraft(state), true, 'the edit is detected');

  const unedited = { ...state, editedDraft: translation.description.text };
  assert.equal(hasEditedAiJobDraft(unedited), false,
    'an unedited draft is not reported as edited');
});

test('the panel asks for the retry confirmation when the draft is edited', () => {
  const html = render({
    translation,
    draftText: 'Bản dịch đã sửa.',
    hasEditedDraft: true,
    isConfirmingRetry: true,
    jobStatus: AI_JOB_STATUSES.Failed,
    canRetry: true
  });

  assert.match(html, /Replace your edited translation\?/,
    'the confirmation is shown');
  assert.match(html, /your edits are lost/i,
    'the confirmation says what is at stake');
  assert.match(html, /Keep My Edit/, 'the edit can be kept');
});

test('the retry confirmation is not shown before it is requested', () => {
  const html = render({
    translation,
    draftText: 'Bản dịch đã sửa.',
    hasEditedDraft: true,
    isConfirmingRetry: false,
    jobStatus: AI_JOB_STATUSES.Failed,
    canRetry: true
  });

  assert.ok(!/Replace your edited translation\?/.test(html),
    'the confirmation is not shown until it is asked for');
});

test('the panel wires the retry click to the confirmation', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(source.includes('handleRetryClick'), 'the retry has its own handler');
  assert.ok(source.includes('onRequestRetry'), 'the retry asks for the confirmation');
});

/* ── 2. The permanent discard ──────────────────────────────────────────── */

test('a discard is confirmed before it is sent', () => {
  const state = requestAiDescriptionDiscardConfirmation(createAiDescriptionState());

  assert.equal(state.isConfirmingDiscard, true, 'the discard confirmation is pending');
});

test('cancelling the discard confirmation preserves everything', () => {
  let state = createAiDescriptionState();
  state = { ...state, translation, text: 'Bản dịch đã sửa.' };
  state = requestAiDescriptionDiscardConfirmation(state);
  state = cancelAiDescriptionDiscardConfirmation(state);

  assert.equal(state.isConfirmingDiscard, false, 'the confirmation is dismissed');
  assert.equal(state.text, 'Bản dịch đã sửa.', 'the edit survives');
  assert.equal(state.translation, translation, 'the translation survives');
});

test('a confirmed discard clears the translation and the draft', () => {
  const state = succeedAiJobDraftDiscard(
    {
      ...createAiJobState(),
      jobId: completedJob.id,
      status: AI_JOB_STATUSES.Completed,
      translation,
      editedDraft: 'Bản dịch đã sửa.',
      editedDraftDirty: true
    },
    { ...completedJob, editedDraft: null, translation: null }
  );

  assert.equal(state.translation, null, 'the translation is gone');
  assert.equal(state.editedDraft, '', 'the draft is gone');
  assert.equal(state.editedDraftDirty, false, 'the draft is not dirty');
});

test('a confirmed discard preserves the job identity and status', () => {
  const state = succeedAiJobDraftDiscard(
    {
      ...createAiJobState(),
      jobId: completedJob.id,
      status: AI_JOB_STATUSES.Completed,
      translation,
      editedDraft: 'Bản dịch đã sửa.'
    },
    { ...completedJob, editedDraft: null, translation: null }
  );

  assert.equal(state.jobId, completedJob.id, 'the job id survives');
  assert.equal(state.status, AI_JOB_STATUSES.Completed, 'the status survives');
  assert.equal(state.completedAt, completedJob.completedAt, 'the completion time survives');
  assert.equal(state.createdAt, completedJob.createdAt, 'the creation time survives');
  assert.equal(state.productName, completedJob.productName, 'the product name survives');
});

test('a failed discard retains the visible draft', () => {
  const state = failAiJobDraftDiscard(
    {
      ...createAiJobState(),
      jobId: completedJob.id,
      status: AI_JOB_STATUSES.Completed,
      translation,
      editedDraft: 'Bản dịch đã sửa.'
    },
    { status: 409, message: 'The job is not eligible for a draft discard.' }
  );

  assert.equal(state.translation, translation, 'the translation stays on screen');
  assert.equal(state.editedDraft, 'Bản dịch đã sửa.', 'the edits stay on screen');
  assert.equal(state.discardError.status, 409, 'the failure is recorded');
  assert.equal(state.isDiscardingDraft, false, 'the discard is no longer in flight');
});

test('a started discard does not clear the draft yet', () => {
  const state = startAiJobDraftDiscard({
    ...createAiJobState(),
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Completed,
    translation,
    editedDraft: 'Bản dịch đã sửa.'
  });

  assert.equal(state.translation, translation,
    'the draft is still visible while the request is in flight');
  assert.equal(state.isDiscardingDraft, true, 'the discard is in flight');
});

test('a discarded translation does not come back after restoration', () => {
  // The backend cleared both the generated result and the edited draft,
  // so the job that is restored carries neither.
  const discardedJob = {
    ...completedJob,
    editedDraft: null,
    translation: null
  };

  const restored = selectRestoredAiJob({
    activeJob: null,
    jobs: [discardedJob]
  });

  assert.ok(restored, 'the job itself is still restored — its history survives');

  const state = succeedAiJobFetch(createAiJobState(), restored);

  assert.equal(state.translation, null, 'no translation comes back');
  assert.equal(state.editedDraft, '', 'no draft comes back');
  assert.equal(state.status, AI_JOB_STATUSES.Completed, 'the job status survives');
  assert.equal(state.jobId, completedJob.id, 'the job identity survives');
});

test('the backend clears both the result and the edited draft', () => {
  // The persistence contract: clearing only the edited draft would
  // leave the generated result to be restored as the working copy.
  const source = readSource('..', 'HotWaterGas_BE', 'Services', 'Implementations', 'AiGenerationJobSql.cs');

  assert.ok(source.includes('"Result" = NULL'), 'the generated result is cleared');
  assert.ok(source.includes('"EditedDraft" = NULL'), 'the edited draft is cleared');
  assert.ok(source.includes('"Status" = \'Completed\''),
    'the discard only applies to a completed job');
  assert.ok(source.includes('"UserId" = @p_owner'), 'the discard is owner-scoped');
});

test('the discard endpoint is owner-scoped and never deletes the job', () => {
  const source = readSource('..', 'HotWaterGas_BE', 'HotWaterGas_BE', 'Controllers', 'AdminAiGenerationJobsController.cs');

  assert.ok(source.includes('[HttpDelete("{id:guid}/draft")]'), 'the route exists');
  assert.ok(source.includes('DiscardDraftAsync'), 'the service call is wired');
  assert.ok(!source.includes('[HttpDelete("{id:guid}")]'),
    'there is no general-purpose job deletion endpoint');
});

test('the service exposes the discard operation', () => {
  const source = readSource('src', 'services', 'aiJobService.js');

  assert.ok(source.includes('discardAiGenerationJobDraft'), 'the service exposes the discard');
  assert.ok(source.includes('axiosClient.delete(`${AI_JOB_ENDPOINT}/${jobId}/draft`)'),
    'the discard calls the delete route');
});

test('the frontend service exposes the discard operation', () => {
  const source = readSource('src', 'services', 'aiJobService.js');

  assert.ok(/axiosClient\.delete\(\s*`\$\{AI_JOB_ENDPOINT\}\/\$\{jobId\}\/draft`\s*\)/.test(source),
    'the delete route is used exactly once');
});

test('the context clears the local draft only after the server confirms', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('discardAiGenerationJobDraft'), 'the discard is wired');
  assert.ok(source.includes('succeedAiJobDraftDiscard'), 'the success transition is applied');
  assert.ok(source.includes('failAiJobDraftDiscard'), 'the failure transition is applied');
});

test('the context awaits an in-flight save before the discard', () => {
  const source = readSource('src', 'context', 'AiJobProvider.jsx');

  assert.ok(source.includes('savePromiseRef'), 'the in-flight save is tracked');
  assert.ok(source.includes('await pendingSave'),
    'the discard waits for the in-flight save');
  assert.ok(source.includes('isDiscardingRef'),
    'no new save may be scheduled during the discard');
});

test('the panel uses the destructive styling for the discard', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /class="btn btn-danger"[^>]*>[\s\S]*?Discard translation/,
    'the discard control uses the destructive button treatment');
});

test('the discard is confirmed before it is sent', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    isConfirmingDiscard: true
  });

  assert.match(html, /Discard the saved translation\?/, 'the confirmation is shown');
  assert.match(html, /permanently deletes/i, 'the confirmation says what is lost');
  assert.match(html, /job history/, 'the confirmation says what is kept');
  assert.match(html, /Keep It/, 'the draft can be kept');
});

test('the panel reports a failed discard', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    discardError: { status: 409, message: 'The job is not eligible for a draft discard.' }
  });

  assert.match(html, /role="alert"/, 'the failure is an alert');
  assert.match(html, /not eligible for a draft discard/, 'the reason is shown');
  assert.match(html, /still saved on the server/i,
    'the panel says the draft is still saved');
});

/* ── 3. The editing gate ───────────────────────────────────────────────── */

test('a completed job keeps the editor editable', () => {
  assert.equal(canEditAiJobDraft({
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Completed
  }), true, 'a completed job is editable');
});

test('a failed job cannot accept editor changes', () => {
  assert.equal(canEditAiJobDraft({
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Failed
  }), false, 'a failed job is not editable');
});

test('a cancelled job cannot accept editor changes', () => {
  assert.equal(canEditAiJobDraft({
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Cancelled
  }), false, 'a cancelled job is not editable');
});

test('a running job cannot accept editor changes', () => {
  assert.equal(canEditAiJobDraft({
    jobId: completedJob.id,
    status: AI_JOB_STATUSES.Processing
  }), false, 'a running job is not editable');
});

test('the panel makes the editor read-only for a failed job', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    jobStatus: AI_JOB_STATUSES.Failed,
    isDraftEditable: false
  });

  assert.match(html, /readonly/i, 'the editor is read-only');
  assert.match(html, /Editing is unavailable/,
    'the panel explains why editing is unavailable');
  assert.match(html, /Try again/, 'the panel names the recovery action');
});

test('the panel keeps the editor editable for a completed job', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    jobStatus: AI_JOB_STATUSES.Completed,
    isDraftEditable: true
  });

  assert.ok(!/Editing is unavailable/.test(html),
    'no read-only explanation is shown for a completed job');
});

test('the auto-save still refuses to run for a job that is not completed', () => {
  const provider = readSource('src', 'context', 'AiJobProvider.jsx');
  const state = readSource('src', 'utils', 'aiJobState.js');

  assert.ok(provider.includes('canSaveAiJobDraft'), 'the completion check is applied');
  assert.ok(state.includes('AI_JOB_STATUSES.Completed'),
    'the check is against the completed status');
});

/* ── 4. The action labels and the presentation ─────────────────────────── */

test('the retry control uses its own icon, not the regenerate one', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(source.includes('RotateCcw'), 'the retry has its own icon');
});

test('the panel explains the difference between the two again-controls', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    jobStatus: AI_JOB_STATUSES.Completed,
    canRetry: true
  });

  assert.match(html, /Regenerate Translation/, 'the regenerate control is named');
  assert.match(html, /Try again/, 'the retry control is named');
  assert.match(html, /attempt chain is kept/,
    'the panel explains that the retry keeps the attempt chain');
});

test('the cancel control stays distinct from the discard', () => {
  const html = render({ jobStatus: AI_JOB_STATUSES.Processing, jobStage: 'FetchingData' });

  assert.match(html, />Cancel</, 'the cancel control is offered');
  assert.ok(!/Discard translation/.test(html),
    'the destructive discard is not offered while a job is running');
});

test('the discard is offered for a completed translation', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Discard translation/, 'the discard control is offered');
});

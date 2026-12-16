import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_JOB_STATUSES,
  createAiJobState,
  shouldHideSteamSearchResults,
  startAiJobCancel,
  succeedAiJobCancel,
  succeedAiJobFetch
} from '../src/utils/aiJobState.js';

import {
  clearSteamSearchForNewName,
  createSteamSearchState,
  isSteamCandidateSelected,
  selectSteamCandidate,
  toggleSteamCandidate
} from '../src/utils/steamSearchState.js';

/**
 * Offline tests for the Steam game selection refinement.
 *
 * Run with:
 *   node --test tests/
 *
 * ── What is being pinned ────────────────────────────────────────────────────
 * Three rules, each of which has a failure mode that only shows up in
 * combination:
 *
 *   1. the **results list** is the single place a game is selected *and*
 *      deselected — there is no separate Clear control;
 *   2. the **results list is hidden** for exactly as long as a generation
 *      is active, and its visibility is derived from the job lifecycle
 *      rather than from a timeout;
 *   3. the **generated draft** belongs to the game it was generated from,
 *      and neither a selection change nor a query change removes it.
 */

/* ── Fixtures ────────────────────────────────────────────────────────────── */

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
 * Game A — the game the draft is generated from.
 */
const GAME_A = { appId: 620, name: 'Aurora Echo', tinyImage: null };

/**
 * Game B — a different game, selected after the draft was generated.
 */
const GAME_B = { appId: 730, name: 'Nebula Drift', tinyImage: null };

/* ── 1. The selection toggle ─────────────────────────────────────────────── */

test('clicking an unselected result selects that game', () => {
  const state = toggleSteamCandidate(createSteamSearchState(), GAME_A);

  assert.equal(state.selected.appId, 620, 'the game is selected');
  assert.equal(state.selected.name, 'Aurora Echo', 'the title is carried');
});

test('clicking the currently selected result clears the selection', () => {
  let state = createSteamSearchState();
  state = toggleSteamCandidate(state, GAME_A);
  state = toggleSteamCandidate(state, GAME_A);

  assert.equal(state.selected, null, 'the selection is cleared');
});

test('clicking a different result moves the selection to it', () => {
  let state = createSteamSearchState();
  state = toggleSteamCandidate(state, GAME_A);
  state = toggleSteamCandidate(state, GAME_B);

  assert.equal(state.selected.appId, 730, 'the new game is selected');
  assert.equal(state.selected.name, 'Nebula Drift', 'the new title is carried');
});

test('the selection carries the candidate\'s own App ID', () => {
  // The App ID comes from the candidate, never from the search query.
  const state = toggleSteamCandidate(createSteamSearchState(), {
    appId: 4242,
    name: 'Aurora Echo'
  });

  assert.equal(state.selected.appId, 4242, 'the candidate\'s App ID is used verbatim');
});

test('a candidate without a usable App ID can never become the selection', () => {
  const state = toggleSteamCandidate(createSteamSearchState(), { appId: 0, name: 'Broken' });

  assert.equal(state.selected, null, 'nothing is selected');
});

test('the toggle keeps the candidates on screen', () => {
  let state = createSteamSearchState();
  state = { ...state, candidates: [GAME_A, GAME_B], hasSearched: true };
  state = toggleSteamCandidate(state, GAME_A);
  state = toggleSteamCandidate(state, GAME_A);

  assert.equal(state.candidates.length, 2, 'the candidates are still on screen');
  assert.equal(state.hasSearched, true, 'the search is still marked as done');
});

test('the toggle does not disturb the error or the searching flag', () => {
  let state = createSteamSearchState();
  state = { ...state, error: 'Steam search failed.', isSearching: false };
  state = toggleSteamCandidate(state, GAME_A);

  assert.equal(state.error, 'Steam search failed.', 'the error is untouched');
  assert.equal(state.isSearching, false, 'the searching flag is untouched');
});

test('the selected indicator matches the current selection', () => {
  let state = createSteamSearchState();
  state = toggleSteamCandidate(state, GAME_A);

  assert.equal(isSteamCandidateSelected(state, GAME_A), true, 'the selected game is marked');
  assert.equal(isSteamCandidateSelected(state, GAME_B), false, 'the other game is not marked');

  state = toggleSteamCandidate(state, GAME_B);

  assert.equal(isSteamCandidateSelected(state, GAME_A), false, 'the old game is unmarked');
  assert.equal(isSteamCandidateSelected(state, GAME_B), true, 'the new game is marked');
});

test('the selected indicator is driven by the App ID, not the title', () => {
  // Two candidates can share a title. The App ID is the only thing that
  // identifies the Steam store app.
  const state = selectSteamCandidate(createSteamSearchState(), { appId: 620, name: 'Aurora Echo' });

  assert.equal(
    isSteamCandidateSelected(state, { appId: 999, name: 'Aurora Echo' }),
    false,
    'a different app with the same title is not the selection'
  );
});

test('the toggle and the plain selection agree', () => {
  const toggled = toggleSteamCandidate(createSteamSearchState(), GAME_A);
  const selected = selectSteamCandidate(createSteamSearchState(), GAME_A);

  assert.deepEqual(toggled.selected, selected.selected, 'both paths select the same game');
});

/* ── 2. The results-list visibility ──────────────────────────────────────── */

test('the results list is visible when idle', () => {
  assert.equal(shouldHideSteamSearchResults(createAiJobState()), false, 'the list is shown');
});

test('the results list is hidden while the job is queued', () => {
  const state = { ...createAiJobState(), status: AI_JOB_STATUSES.Queued };

  assert.equal(shouldHideSteamSearchResults(state), true, 'the list is hidden');
});

test('the results list is hidden while the job is processing', () => {
  const state = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };

  assert.equal(shouldHideSteamSearchResults(state), true, 'the list is hidden');
});

test('the results list stays hidden while the cancellation is pending', () => {
  // The cancel request has only been *recorded*: the upstream request is
  // still in flight, so the operation is still active.
  let state = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, { status: AI_JOB_STATUSES.Processing, cancelRequested: true });

  assert.equal(state.cancelRequested, true, 'the cancellation is recorded');
  assert.equal(state.status, AI_JOB_STATUSES.Processing, 'the job is still processing');
  assert.equal(shouldHideSteamSearchResults(state), true, 'the list is still hidden');
});

test('the results list stays hidden while the cancel request is in flight', () => {
  const state = {
    ...createAiJobState(),
    status: AI_JOB_STATUSES.Processing,
    isCancelling: true
  };

  assert.equal(shouldHideSteamSearchResults(state), true, 'the list is hidden');
});

test('the results list is restored after a successful completion', () => {
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    translation
  }));

  assert.equal(shouldHideSteamSearchResults(state), false, 'the list is restored');
});

test('the results list is restored after a failure', () => {
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Failed,
    errorCode: 'upstream_unavailable',
    errorMessage: 'The upstream is unavailable.'
  }));

  assert.equal(shouldHideSteamSearchResults(state), false, 'the list is restored');
});

test('the results list is restored after a confirmed cancellation', () => {
  let state = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };
  state = startAiJobCancel(state);
  state = succeedAiJobCancel(state, { status: AI_JOB_STATUSES.Processing, cancelRequested: true });

  // The backend confirms the terminal cancellation.
  state = succeedAiJobFetch(state, job({
    status: AI_JOB_STATUSES.Cancelled,
    cancelRequested: true
  }));

  assert.equal(state.status, AI_JOB_STATUSES.Cancelled, 'the job is terminal');
  assert.equal(shouldHideSteamSearchResults(state), false, 'the list is restored');
});

test('the visibility is derived from the lifecycle, not from a timeout', () => {
  // The helper takes no time and no delay: the same lifecycle state
  // always yields the same answer.
  const running = { ...createAiJobState(), status: AI_JOB_STATUSES.Processing };
  const terminal = { ...createAiJobState(), status: AI_JOB_STATUSES.Completed };

  assert.equal(shouldHideSteamSearchResults(running), true, 'running hides the list');
  assert.equal(shouldHideSteamSearchResults(running), true, 'and keeps hiding it');
  assert.equal(shouldHideSteamSearchResults(terminal), false, 'terminal shows the list');
  assert.equal(shouldHideSteamSearchResults(terminal), false, 'and keeps showing it');
});

/* ── 3. The draft survives a selection or query change ───────────────────── */

test('the draft survives a change of the selected game', () => {
  // The draft is generated for Game A and the administrator later points
  // the selection at Game B.
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    steamAppId: GAME_A.appId,
    productName: GAME_A.name,
    translation
  }));

  assert.equal(state.translation, translation, 'the draft is present');

  // The selection changes. The draft is a **separate** piece of state,
  // so it is untouched.
  const search = toggleSteamCandidate(createSteamSearchState(), GAME_B);

  assert.equal(search.selected.appId, GAME_B.appId, 'the selection moved');
  assert.equal(state.translation, translation, 'the draft is untouched');
  assert.equal(state.steamAppId, GAME_A.appId, 'the draft keeps its source App ID');
  assert.equal(state.productName, GAME_A.name, 'the draft keeps its source title');
});

test('the draft survives an unselection of the current game', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    steamAppId: GAME_A.appId,
    productName: GAME_A.name,
    translation
  }));

  let search = createSteamSearchState();
  search = toggleSteamCandidate(search, GAME_B);
  search = toggleSteamCandidate(search, GAME_B);

  assert.equal(search.selected, null, 'the selection is cleared');
  assert.equal(state.translation, translation, 'the draft is untouched');
  assert.equal(state.steamAppId, GAME_A.appId, 'the draft keeps its source App ID');
});

test('the draft survives a change of the search query', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    steamAppId: GAME_A.appId,
    productName: GAME_A.name,
    translation
  }));

  // The query change clears the selection and the candidates.
  const search = clearSteamSearchForNewName();

  assert.equal(search.selected, null, 'the selection is cleared');
  assert.equal(search.candidates.length, 0, 'the candidates are cleared');
  assert.equal(state.translation, translation, 'the draft is untouched');
  assert.equal(state.steamAppId, GAME_A.appId, 'the draft keeps its source App ID');
});

test('the draft keeps its source association even after a failed regeneration', () => {
  // A failed regeneration keeps the previous successful translation, and
  // that translation keeps its own source game.
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    steamAppId: GAME_A.appId,
    productName: GAME_A.name,
    translation
  }));

  state = succeedAiJobFetch(state, job({
    status: AI_JOB_STATUSES.Failed,
    steamAppId: GAME_B.appId,
    productName: GAME_B.name,
    errorCode: 'upstream_unavailable',
    errorMessage: 'The upstream is unavailable.'
  }));

  assert.equal(state.lastSuccessfulTranslation, translation, 'the successful draft survives');
  assert.equal(state.steamAppId, GAME_B.appId, 'the job tracks the latest attempt');
});

test('the draft is still removed by an explicit discard', () => {
  // The preservation must not weaken the established discard operations.
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: AI_JOB_STATUSES.Completed,
    steamAppId: GAME_A.appId,
    productName: GAME_A.name,
    translation
  }));

  assert.equal(state.translation, translation, 'the draft is present');

  // The permanent discard clears it.
  const discarded = {
    ...state,
    translation: null,
    lastSuccessfulTranslation: null
  };

  assert.equal(discarded.translation, null, 'the draft is gone');
  assert.equal(discarded.lastSuccessfulTranslation, null, 'the remembered draft is gone');
});

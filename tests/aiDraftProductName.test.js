import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createAiJobState,
  discardAiJob,
  invalidateAiJobApplicability,
  readAiJobProductName,
  succeedAiJobFetch,
  succeedAiJobRetry,
  succeedAiJobSubmission
} from '../src/utils/aiJobState.js';

import {
  buildAiDescriptionApplyPatch,
  extractAiDescriptionPlatformValues,
  joinAiDescriptionPlatformValues
} from '../src/utils/aiDescriptionMapping.js';

/**
 * Offline tests for the product name that belongs to an AI draft.
 *
 * ── The root cause this fixes ───────────────────────────────────────────────
 * The product name used to live **only** in the browser's transient Steam
 * selection. The persisted draft payload carried the translated
 * description and the deterministic Steam facts, but no name at all, so
 * the name was gone after a refresh, a navigation, or a logout and a
 * later login — and "Apply to Form" had nothing to fill the product's
 * name field with.
 *
 * The name now travels **inside the draft's own payload**, so it is
 * persisted with the description it belongs to. That makes the two one
 * indivisible snapshot: they always describe the same game, and the
 * name survives wherever the draft itself survives.
 *
 * ── The rules this file pins ────────────────────────────────────────────────
 *   * a successful draft's name is read from the draft's payload;
 *   * the remembered (last successful) name is carried along with the
 *     remembered translation, so a failed or cancelled regeneration can
 *     never overwrite it;
 *   * a legacy draft with no name restores safely, with no invented name;
 *   * the current Steam selection never influences the draft's name.
 */

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** The Steam title the administrator explicitly selected. */
const STEAM_TITLE = 'Aurora Echo';

/** A different game, used to prove the selection cannot leak in. */
const OTHER_TITLE = 'Boreal Ascent';

/**
 * A translation as the backend returns it, carrying the draft's name.
 *
 * @param {string} [productName] The draft's stored name.
 * @returns {object}
 */
const translationWithName = (productName = STEAM_TITLE) => {
  const translation = {
    schemaVersion: '3',
    description: {
      text: 'Aurora Echo là một trò chơi phiêu lưu.',
      language: 'vi',
      wordCount: 7
    }
  };

  // A `null` name means "this draft carries no name", which is the
  // legacy shape.
  if (productName !== null) {
    translation.productName = productName;
  }

  return translation;
};

/**
 * Build a job payload, as the backend's `AiGenerationJobResponse`
 * returns it after camel-casing.
 *
 * @param {object} overrides
 * @returns {object}
 */
const job = (overrides = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
  operationType: 'Create',
  steamAppId: 620,
  productId: null,
  productName: STEAM_TITLE,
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

/* ── Reading the name out of a draft ─────────────────────────────────────── */

test('the draft\'s product name is read from the draft\'s own payload', () => {
  assert.equal(readAiJobProductName(translationWithName(STEAM_TITLE)), STEAM_TITLE,
    'the stored name is read verbatim');
});

test('a draft with no name reads as an empty name', () => {
  assert.equal(readAiJobProductName({ description: { text: 'x' } }), '',
    'a legacy draft carries no name');
});

test('a missing draft reads as an empty name', () => {
  assert.equal(readAiJobProductName(null), '', 'no draft, no name');
  assert.equal(readAiJobProductName(undefined), '', 'no draft, no name');
});

test('a non-string name reads as an empty name', () => {
  assert.equal(readAiJobProductName({ productName: 42 }), '',
    'a number is not a name');
});

test('a blank stored name reads as an empty name', () => {
  assert.equal(readAiJobProductName({ productName: '   ' }), '',
    'whitespace is not a name');
});

test('the stored name is trimmed but otherwise preserved exactly', () => {
  assert.equal(readAiJobProductName({ productName: '  Aurora Echo  ' }), STEAM_TITLE,
    'the surrounding whitespace is dropped and the title is kept verbatim');
});

/* ── Draft creation ──────────────────────────────────────────────────────── */

test('a successful generation stores the selected title in the draft', () => {
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  assert.equal(readAiJobProductName(state.translation), STEAM_TITLE,
    'the draft carries the selected title');
  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the remembered name is the selected title');
});

test('the search query is never substituted for the selected title', () => {
  // The query is what was typed to find the game; the title is the
  // game's actual name. Only the title is stored.
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    productName: 'aurora echo',
    translation: translationWithName(STEAM_TITLE)
  }));

  assert.equal(readAiJobProductName(state.translation), STEAM_TITLE,
    'the stored name is the title, not the query');
  assert.notEqual(readAiJobProductName(state.translation), 'aurora echo',
    'the query is never what is stored');
});

test('the Steam App ID stays correct alongside the name', () => {
  const state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    steamAppId: 620,
    translation: translationWithName(STEAM_TITLE)
  }));

  assert.equal(state.steamAppId, 620, 'the App ID is the draft\'s source game');
});

/* ── Restoration ─────────────────────────────────────────────────────────── */

test('the product name survives a draft restoration', () => {
  // A restoration is a plain fetch of the persisted job: the client
  // holds no state of its own beforehand.
  const restored = job({
    status: 'Completed',
    steamAppId: 620,
    editedDraft: 'Aurora Echo là một trò chơi phiêu lưu.',
    translation: translationWithName(STEAM_TITLE)
  });

  const state = succeedAiJobFetch(createAiJobState(), restored);

  assert.equal(readAiJobProductName(state.translation), STEAM_TITLE,
    'the restored draft carries its name');
  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the remembered name is restored too');
});

test('a legacy draft without a name restores without errors', () => {
  const legacy = job({
    status: 'Completed',
    steamAppId: 620,
    translation: {
      schemaVersion: '3',
      description: { text: 'Aurora Echo là một trò chơi.', language: 'vi', wordCount: 6 }
    }
  });

  const state = succeedAiJobFetch(createAiJobState(), legacy);

  assert.equal(readAiJobProductName(state.translation), '',
    'the legacy draft carries no name');
  assert.equal(state.lastSuccessfulProductName, '',
    'no name is invented for the legacy draft');
  assert.equal(state.translation.description.text, 'Aurora Echo là một trò chơi.',
    'the legacy draft still restores its description');
});

/* ── A failed or cancelled regeneration preserves the previous name ──────── */

test('a failed regeneration preserves the previous successful name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = succeedAiJobFetch(state, job({
    id: '22222222-2222-2222-2222-222222222222',
    status: 'Failed',
    translation: null
  }));

  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the previous successful name survives the failure');
});

test('a cancelled regeneration preserves the previous successful name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = succeedAiJobFetch(state, job({
    id: '22222222-2222-2222-2222-222222222222',
    status: 'Cancelled',
    cancelRequested: true,
    translation: null
  }));

  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the previous successful name survives the cancellation');
});

test('a new submission preserves the previous successful name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = succeedAiJobSubmission(state, job({
    id: '22222222-2222-2222-2222-222222222222'
  }));

  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the previous successful name survives the new submission');
});

test('a retry preserves the previous successful name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = succeedAiJobRetry(state, job({
    id: '22222222-2222-2222-2222-222222222222'
  }));

  assert.equal(state.lastSuccessfulProductName, STEAM_TITLE,
    'the previous successful name survives the retry');
});

test('a completed replacement replaces the remembered name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = succeedAiJobFetch(state, job({
    id: '22222222-2222-2222-2222-222222222222',
    status: 'Completed',
    translation: translationWithName(OTHER_TITLE)
  }));

  assert.equal(state.lastSuccessfulProductName, OTHER_TITLE,
    'the newest successful draft supplies the name');
});

/* ── The discard and the invalidation ────────────────────────────────────── */

test('an explicit discard clears the remembered name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = discardAiJob(state);

  assert.equal(state.lastSuccessfulProductName, '',
    'there is no draft left, so there is no name to remember');
});

test('an invalidation clears the remembered name', () => {
  let state = succeedAiJobFetch(createAiJobState(), job({
    status: 'Completed',
    translation: translationWithName(STEAM_TITLE)
  }));

  state = invalidateAiJobApplicability(state);

  assert.equal(state.lastSuccessfulProductName, '',
    'the draft no longer describes this product, so its name is forgotten');
});

/* ── Apply to Form ───────────────────────────────────────────────────────── */

/**
 * Run the apply the way the product form does, taking the name from a
 * **restored** draft rather than from a Steam selection.
 *
 * @param {object} options
 * @returns {object} The sparse patch of form fields.
 */
const applyRestoredDraft = ({
  currentProductName = '',
  draftName = STEAM_TITLE,
  draftDescription = 'Aurora Echo là một trò chơi phiêu lưu.',
  hasName = true
} = {}) => {
  const translation = translationWithName(hasName ? draftName : null);
  translation.description.text = draftDescription;

  return buildAiDescriptionApplyPatch(translation, {
    descriptionText: draftDescription,
    platform: joinAiDescriptionPlatformValues(
      extractAiDescriptionPlatformValues(translation)
    ),
    currentProductName,
    steamTitle: readAiJobProductName(translation)
  });
};

test('an empty form name receives the restored draft\'s product name', () => {
  const patch = applyRestoredDraft({ currentProductName: '' });

  assert.equal(patch.name, STEAM_TITLE,
    'the blank form name is filled from the restored draft');
});

test('a whitespace-only form name receives the restored draft\'s product name', () => {
  const patch = applyRestoredDraft({ currentProductName: '   \t ' });

  assert.equal(patch.name, STEAM_TITLE,
    'a name with no visible text counts as empty');
});

test('an existing manually entered name is preserved exactly', () => {
  const patch = applyRestoredDraft({ currentProductName: 'Tên sản phẩm của tôi' });

  assert.equal(patch.name, undefined,
    'the patch says nothing about the name, so the form keeps its own value');
});

test('a restored draft applies the correct name and description together', () => {
  const description = 'Aurora Echo là một trò chơi phiêu lưu hấp dẫn.';
  const patch = applyRestoredDraft({ currentProductName: '', draftDescription: description });

  assert.equal(patch.name, STEAM_TITLE, 'the name comes from the draft');
  assert.equal(patch.description, description,
    'the description comes from the same draft');
});

test('a draft with no name applies the description and leaves the name alone', () => {
  const patch = applyRestoredDraft({ currentProductName: '', hasName: false });

  assert.equal(patch.name, undefined,
    'a legacy draft never invents a product name');
  assert.ok(patch.description,
    'the description is still applied');
});

test('the draft\'s name and description always come from the same snapshot', () => {
  // Two different drafts: the name must never be taken from one and
  // the description from the other.
  const first = translationWithName('Aurora Echo');
  const second = translationWithName('Boreal Ascent');
  second.description.text = 'Boreal Ascent là một trò chơi hành trình.';

  const patch = buildAiDescriptionApplyPatch(first, {
    descriptionText: first.description.text,
    currentProductName: '',
    steamTitle: readAiJobProductName(first)
  });

  assert.equal(patch.name, 'Aurora Echo', 'the name comes from the first draft');
  assert.notEqual(patch.name, 'Boreal Ascent',
    'the other draft\'s name never leaks in');
  assert.notEqual(patch.name, second.productName,
    'the other draft\'s name never leaks in');
  assert.equal(patch.description, first.description.text,
    'the description comes from the same draft');
  assert.notEqual(patch.description, second.description.text,
    'the other draft\'s description never leaks in');
});

/* ── The product form's wiring ───────────────────────────────────────────── */
test('the form reads the draft\'s name from the draft, not the selection', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The apply handler must read the name from the draft's payload.
  const start = source.indexOf('const handleApplyAiDescription');
  const handler = source.slice(start, start + 2500);

  assert.match(handler, /readAiJobProductName/,
    'the apply reads the name from the draft');
  assert.ok(!/steamSearch\.selected/.test(handler),
    'the apply never reads the current Steam selection');
  assert.ok(!/steamSearchQuery/.test(handler),
    'the apply never reads the search query');
});

test('the form never derives the draft\'s name from the selection', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The whole component must not fall back to the selection for the
  // draft's name: the selection is transient and is empty after a
  // restoration.
  const start = source.indexOf('const draftSourceName');
  const declaration = source.slice(start, source.indexOf(';', start));

  assert.match(declaration, /draftProductName/,
    'the source name comes from the draft\'s product name');
  assert.ok(!/steamSearch\.selected/.test(declaration),
    'the source name never comes from the current selection');
});

test('the state module exposes the draft\'s product name reader', () => {
  const source = readSource('src', 'utils', 'aiJobState.js');

  assert.match(source, /export const readAiJobProductName/,
    'the reader is exported');
});

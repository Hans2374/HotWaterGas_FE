import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { extractAiDescriptionSource } from '../src/utils/aiDescriptionMapping.js';

/**
 * A render smoke test for the AI translation review panel.
 *
 * The component is a `.jsx` file, so it is loaded through Vite's SSR
 * module loader — the same transformer the production build uses.
 *
 * The requirements this pins down:
 *   - the translated description is shown, with its language, word count
 *     and target-range status;
 *   - the technical translation-status banner and the "Translation
 *     source" panel are NOT rendered;
 *   - warnings are rendered **by their stable code**;
 *   - missing requirements stay unknown rather than being invented;
 *   - macOS/Linux system requirements are never shown;
 *   - the platform list is shown, read-only, with no selection control.
 */

/** The Vite dev server used to transform the JSX. */
let viteServer;
let AiDescriptionDraftSection;

/** Render the section with sensible defaults. */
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
      onRequestReplace: () => {},
      onConfirmReplace: () => {},
      onCancelReplace: () => {},
      isDisabled: false,
      ...props
    })
  );

/** A representative translation result. */
const translation = {
  schemaVersion: '3',
  description: {
    text: 'Aurora Echo là một trò chơi phiêu lưu khám phá vùng đất băng.',
    language: 'vi',
    wordCount: 42,
    withinTargetRange: true,
    verification: { status: 'unverified' }
  },
  releaseDate: { value: '2024-01-15' },
  platforms: { values: ['Windows', 'macOS', 'Linux'] },
  systemRequirements: {
    minimum: {
      os: { value: 'Windows 10 64-bit' },
      processor: { value: null },
      memory: { value: null },
      graphics: { value: null },
      storage: { value: null },
      notes: { value: null }
    },
    recommended: {
      os: { value: null },
      processor: { value: null },
      memory: { value: null },
      graphics: { value: null },
      storage: { value: null },
      notes: { value: null }
    }
  },
  descriptionSource: {
    primaryField: 'detailed_description',
    supplementaryFields: ['about_the_game'],
    skippedFields: ['short_description'],
    blockCount: 3,
    sourceBytes: 4200,
    totalSourceBytes: 9000,
    truncated: true,
    droppedBlocks: 2,
    sourceTokenCount: 180,
    sourceSufficient: false,
    minSourceTokens: 300
  },
  warnings: [
    {
      code: 'source_truncated',
      severity: 'warning',
      message: 'The source was truncated.',
      fieldPath: 'description_source'
    }
  ],
  model: { provider: 'ollama', modelId: 'qwen3:8b', promptVersion: 'v3', durationMs: 4321 }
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

/* ── The description ─────────────────────────────────────────────────── */

test('the translated description is shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Aurora Echo là một trò chơi/, 'the translated text is rendered');
});

test('the word count is shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The word count has practical value: it tells the administrator how
  // much text there is without them counting it.
  assert.match(html, /42 words/, 'the server-returned word count is shown');
});

test('the language is not shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  // Vietnamese is what this feature always produces, so stating it
  // teaches the administrator nothing.
  assert.ok(!/Language:/.test(html), 'the language is not shown');
});

test('the generation target is not shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The target is an internal quality guideline, not an
  // administrator-facing requirement. Presenting it would make a
  // perfectly good description look defective.
  assert.ok(!/within the target length/.test(html),
    'the within-range status is not shown');
  assert.ok(!/outside the target length/.test(html),
    'the outside-range status is not shown');
  assert.ok(!/informational/.test(html),
    'the target-range wording is not shown');
});

test('a translation outside the target range is not presented as a problem', () => {
  const outside = {
    ...translation,
    description: { ...translation.description, withinTargetRange: false }
  };
  const html = render({ translation: outside, draftText: outside.description.text });

  // The description is still shown, and nothing about the target range
  // is mentioned at all — neither as an error nor as a warning.
  assert.match(html, /Aurora Echo là một trò chơi/,
    'the description is still shown');
  assert.ok(!/target length/.test(html),
    'the target range is not mentioned at all');
  assert.ok(!/ai-draft-error/.test(html),
    'nothing about the description became an error');
});

/* ── The removed technical metadata ──────────────────────────────────── */

test('the translation-status banner is not rendered', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The banner described the *pipeline*, not the product. It is a
  // presentation element only, and it is gone.
  assert.ok(!/Not verified/.test(html),
    'the translation-status banner is not rendered');
  assert.ok(!/machine translation, not fact-checked/i.test(html),
    'the banner wording is not rendered');
  assert.ok(!/ai-description-unverified-badge/.test(html),
    'the banner element is not rendered at all');
});

test('the Translation source panel is not rendered', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!/Translation source/.test(html),
    'the Translation source panel is not rendered');

  // Every field that panel displayed must be gone too.
  for (const label of [
    'Primary field',
    'Truncated',
    'Source sufficient',
    'Supplementary fields',
    'Skipped fields',
    'source token'
  ]) {
    assert.ok(!html.includes(label), `the "${label}" metadata is not rendered`);
  }
});

test('the source block count and token count are not rendered', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!/block\(s\) translated/.test(html),
    'the translated block count is not rendered');
  assert.ok(!/minimum \d/.test(html),
    'the minimum source token count is not rendered');
});

test('the pipeline metadata is still available to the application', () => {
  // Removing the PANEL must not remove the DATA. The source metadata is
  // still carried by the response and still reachable through the
  // mapping module, so nothing else in the application depends on the
  // panel being rendered.
  assert.equal(typeof extractAiDescriptionSource, 'function',
    'the source metadata mapper still exists');
  assert.equal(typeof extractAiDescriptionSource(translation).primaryField, 'string',
    'the source metadata is still extractable from the response');
});

/* ── The warnings block is no longer shown ──────────────────────────── */

test('the warnings block is not rendered', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The warnings were pipeline diagnostics, not product information.
  assert.ok(!html.includes('data-warning-code'),
    'no warning carries its stable code');
  assert.ok(!html.includes('source_truncated'),
    'the truncation warning is not shown');
  assert.ok(!html.includes('ai-description-warning-list'),
    'the warning list is not rendered');
});

test('the warnings block is not rendered for a reworded warning', () => {
  const reworded = {
    ...translation,
    warnings: [{
      code: 'source_truncated',
      severity: 'warning',
      message: 'A completely different sentence than before.',
      fieldPath: 'description_source'
    }]
  };
  const html = render({ translation: reworded, draftText: reworded.description.text });

  assert.ok(!html.includes('Partial translation'),
    'no warning label is shown');
  assert.ok(!html.includes('A completely different sentence than before.'),
    'the upstream message is not shown either');
});

/* ── The description source is no longer shown ─────────────────────────── */

test('the primary source field is not shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The source panel is gone: which Steam field was translated is a
  // pipeline diagnostic, not product information.
  assert.ok(!html.includes('Primary field'), 'the primary field is not labelled');
  assert.ok(!html.includes('Detailed description'),
    'the primary field is not named');
});

test('the supplementary and skipped source fields are not shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!html.includes('Supplementary fields:'),
    'the supplementary fields are not listed');
  assert.ok(!html.includes('About this game'), 'the supplementary field is not named');
  assert.ok(!html.includes('Skipped fields:'), 'the skipped fields are not listed');
  assert.ok(!html.includes('Short description'), 'the skipped field is not named');
});

test('source truncation is not shown as source metadata', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!html.includes('Truncated'), 'truncation is not labelled');
  assert.ok(!html.includes('2 block(s) dropped'), 'the dropped-block count is not shown');
});

test('source sufficiency is not shown as source metadata', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!html.includes('Source sufficient'), 'sufficiency is not labelled');
  assert.ok(!html.includes('too little material'),
    'the insufficient source is not described');
  assert.ok(!html.includes('enough material'),
    'the sufficient source is not described');
});

test('a truncated source is not reported through a warnings block', () => {
  // The source metadata and the warnings block are both gone from the
  // panel: neither is product information.
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!html.includes('data-warning-code="source_truncated"'),
    'the truncation warning is not rendered');
});

/* ── Release date ────────────────────────────────────────────────────── */

test('the release date is shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /2024-01-15/, 'the release date is rendered');
});

test('an unknown release date stays unknown', () => {
  const unknown = { ...translation, releaseDate: { value: null } };
  const html = render({ translation: unknown, draftText: unknown.description.text });

  assert.match(html, /Not stated by Steam/, 'the unknown date is stated');
  assert.match(html, /no value has been invented/, 'it is explicit that nothing was invented');
});

/* ── Requirements ────────────────────────────────────────────────────── */

test('the Windows minimum requirement is shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Windows 10 64-bit/, 'the minimum OS is rendered');
});

test('a missing requirement stays unknown rather than being invented', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Unknown/, 'the missing field is shown as unknown');
  assert.match(html, /Not stated by Steam/i, 'the missing tier is stated');
});

test('the recommended tier is shown separately from the minimum', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, />Minimum</, 'the minimum tier has its own heading');
  assert.match(html, />Recommended</, 'the recommended tier has its own heading');
});

test('no macOS or Linux system requirement is ever shown', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The *platform list* may include macOS and Linux — Steam publishes
  // them. What must never appear is a macOS/Linux **requirements
  // block**: the contract carries the PC tier only.
  const headings = html.match(/class="ai-review-item-label"[^>]*>[^<]*(<[^>]*>)*[^<]*requirements/gi) || [];
  assert.equal(headings.length, 1, 'there is exactly one requirements block');
  assert.match(headings[0], /Windows \/ PC requirements/i,
    'the single requirements block is the Windows/PC one');

  // No requirement *value* mentions a macOS or Linux operating system.
  const requirementSection = html.slice(html.indexOf('Windows / PC requirements'));
  const values = requirementSection.match(/<dd class="ai-description-req-value">.*?<\/dd>/g) || [];
  for (const value of values) {
    assert.ok(!/mac\s*os|linux/i.test(value),
      'no requirement value mentions macOS or Linux');
  }
});

test('the requirements block is titled for Windows/PC', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Windows \/ PC requirements/, 'the block is titled for Windows/PC');
});

/* ── Platforms ───────────────────────────────────────────────────────── */

test('the platform list is shown as a list', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Windows/, 'Windows is listed');
  assert.match(html, /macOS/, 'macOS is listed');
  assert.match(html, /Linux/, 'Linux is listed');
});

test('the Platform availability section is kept', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Platform availability/,
    'the section heading is still shown');
});

test('the platform selection controls are gone', () => {
  const html = render({ translation, draftText: translation.description.text });

  // No radio group, no per-platform buttons, no "all of them" option.
  assert.ok(!/role="radiogroup"/.test(html),
    'there is no platform radio group');
  assert.ok(!/aria-label="Platform to persist"/.test(html),
    'there is no platform selection group');
  assert.ok(!/All of them \(joined\)/.test(html),
    'the "All of them (joined)" option is not rendered');
  assert.ok(!/ai-description-platform-choice/.test(html),
    'no platform choice control is rendered');
  assert.ok(!/ai-description-platform-choices/.test(html),
    'no platform choice container is rendered');
});

test('the panel no longer asks the administrator to choose a platform', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.ok(!/Choose which value to persist/i.test(html),
    'the explanatory text asking for a choice is not rendered');
  assert.ok(!/left unchanged until you choose/i.test(html),
    'the notice about waiting for a choice is not rendered');
  assert.ok(!/ai-description-platform-notice/.test(html),
    'the platform notice element is not rendered');
});

test('no button in the platform section can change the platform', () => {
  const html = render({ translation, draftText: translation.description.text });

  // The platform list is rendered as list items, never as buttons. A
  // button would be an interactive control the administrator could use
  // to override the Steam-derived value.
  const platformBlock = html.slice(
    html.indexOf('Platform availability'),
    html.indexOf('Windows / PC requirements')
  );

  assert.ok(platformBlock.length > 0, 'the platform block was located');
  assert.ok(!/<button/.test(platformBlock),
    'the platform block contains no button at all');
  assert.ok(!/<input/.test(platformBlock),
    'the platform block contains no input at all');
});

test('the platform is still shown when Steam states none', () => {
  const withoutPlatforms = {
    ...translation,
    platforms: { values: [] }
  };
  const html = render({ translation: withoutPlatforms, draftText: withoutPlatforms.description.text });

  assert.match(html, /Platform availability/, 'the section is still shown');
  assert.match(html, /Not stated by Steam/i,
    'the unknown platform is stated as unknown, never invented');
});

/* ── Lifecycle ───────────────────────────────────────────────────────── */

test('without a translation the panel offers the generation control', () => {
  const html = render({ translation: null });

  // With no successful translation, the derived label is "Generate
  // Translation" — the control starts a *first* translation.
  assert.match(html, /Generate Translation/, 'the generation button is offered');
});

test('without a translation the panel says a Steam game is needed', () => {
  const html = render({ translation: null, hasSteamSelection: false });

  assert.match(html, /select a game above first/i,
    'the panel explains that a Steam selection is required');
});

test('a translation offers a regenerate and a discard control', () => {
  const html = render({ translation, draftText: translation.description.text });

  assert.match(html, /Regenerate Translation/, 'the regenerate control is offered');
  assert.match(html, /Discard/, 'the discard control is offered');
});

test('an edited draft requires a confirmation before it is replaced', () => {
  const html = render({
    translation,
    draftText: 'A completely different text.',
    hasEditedDraft: true,
    isConfirmingReplace: true
  });

  assert.match(html, /Replace your edited translation\?/,
    'the confirmation is shown');
  assert.match(html, /your edits are lost/i,
    'the confirmation says what is at stake');
  assert.match(html, /Keep My Edit/, 'the edit can be kept');
});

test('an edited draft does not show the confirmation until it is requested', () => {
  const html = render({
    translation,
    draftText: 'A completely different text.',
    hasEditedDraft: true,
    isConfirmingReplace: false
  });

  assert.ok(!/Replace your edited translation\?/.test(html),
    'the confirmation is not shown until it is asked for');
});

test('an unedited draft is regenerated without a confirmation', () => {
  const html = render({
    translation,
    draftText: translation.description.text,
    hasEditedDraft: false
  });

  assert.ok(!/Replace your edited translation\?/.test(html),
    'no confirmation is shown');
});

test('an error is shown as an alert and leaves the form usable', () => {
  const html = render({
    error: { status: 502, message: 'The Steam store could not be reached.' }
  });

  assert.match(html, /role="alert"/, 'the error is an alert');
  assert.match(html, /could not be reached/, 'the message is shown');
  assert.match(html, /Generate Translation/, 'the form is still usable');
});

test('the busy state is announced politely', () => {
  const html = render({ isGenerating: true });

  assert.match(html, /role="status"/, 'the busy state is a live region');
  assert.match(html, /aria-live="polite"/, 'the busy state announces politely');
});

/* ── The asynchronous job states ─────────────────────────────────────── */

test('a queued job that was never attempted shows the waiting message', () => {
  const html = render({
    jobStatus: 'Queued',
    jobStage: null,
    jobAttemptCount: 0,
    jobNextAttemptAt: null
  });

  assert.match(html, /Waiting for the generation worker/,
    'the queued message is shown');
  assert.ok(!/%/.test(html), 'no percentage is invented');
  assert.match(html, /role="status"/, 'the state is a live region');
  assert.match(html, /aria-live="polite"/, 'the state announces politely');
});

test('a queued job waiting for a retry shows the attempt count and the next attempt', () => {
  const html = render({
    jobStatus: 'Queued',
    jobAttemptCount: 2,
    jobNextAttemptAt: '2024-01-16T10:05:00Z'
  });

  assert.match(html, /Retrying — next attempt at/,
    'the retry message is shown');
  assert.match(html, /Attempt 2 so far/,
    'the attempt count is shown');
});

test('a processing job shows the backend progress message', () => {
  const html = render({
    jobStatus: 'Processing',
    jobStage: 'FetchingData',
    jobProgressMessage: 'Retrieving the Steam store description.'
  });

  assert.match(html, /Retrieving the Steam store description\./,
    'the backend message is shown verbatim');
  assert.ok(!/Generating\.\.\./.test(html),
    'the client never substitutes its own "Generating…" wording');
});

test('the defensive Generating and Regenerating stages are rendered', () => {
  const generating = render({ jobStatus: 'Processing', jobStage: 'Generating' });
  assert.match(generating, /Generating/, 'the Generating stage has a label');

  const regenerating = render({
    jobStatus: 'Processing',
    jobStage: 'Regenerating',
    jobAttemptCount: 3
  });
  assert.match(regenerating, /Regenerating/, 'the Regenerating stage has a label');
  assert.match(regenerating, /attempt 3/, 'the attempt count is shown');
});

test('a cancellation request says the upstream request is still awaited', () => {
  const html = render({
    jobStatus: 'Processing',
    jobStage: 'FetchingData',
    jobCancelRequested: true
  });

  assert.match(html, /Waiting for the current AI request to finish/,
    'the wording says the request is still being awaited');
  assert.ok(!/already stopped|has stopped/i.test(html),
    'the wording never claims the work has already stopped');
});

test('a cancelled job says so', () => {
  const html = render({ jobStatus: 'Cancelled' });

  assert.match(html, /The generation was cancelled\./, 'the cancelled message is shown');
});

test('a failed job shows the error code and the message', () => {
  const html = render({
    jobStatus: 'Failed',
    jobErrorCode: 'upstream_timeout',
    jobErrorMessage: 'The provider did not respond in time.'
  });

  assert.match(html, /role="alert"/, 'the failure is an alert');
  assert.match(html, /Error code: upstream_timeout/, 'the error code is shown');
  assert.match(html, /did not respond in time/, 'the message is shown');
});

test('the draft save states are shown', () => {
  const saving = render({ translation, draftText: 'x', draftSaveState: 'saving' });
  assert.match(saving, /Saving…/, 'the saving state is shown');

  const saved = render({ translation, draftText: 'x', draftSaveState: 'saved' });
  assert.match(saved, /Saved/, 'the saved state is shown');

  const error = render({ translation, draftText: 'x', draftSaveState: 'error' });
  assert.match(error, /Could not save — retrying/, 'the retrying state is shown');
});

test('the persistent not-saved warning is shown once the retries are exhausted', () => {
  const html = render({
    translation,
    draftText: 'x',
    draftSaveState: 'error',
    draftSaveExhausted: true
  });

  assert.match(html, /Not saved — copy your text before leaving/,
    'the persistent warning is shown');
  assert.match(html, /role="alert"/, 'the warning is an alert');
});

test('the elapsed time is not shown to the administrator', () => {
  const html = render({
    jobStatus: 'Completed',
    translation,
    draftText: translation.description.text,
    jobElapsedMs: 30000
  });

  // The elapsed time is a development diagnostic. It stays in the logs
  // and in the job record, but it is not part of the admin interface.
  assert.ok(!/Elapsed:/.test(html), 'the elapsed time is not rendered');
});

test('the cancel control is offered while a job is running', () => {
  const html = render({ jobStatus: 'Processing', jobStage: 'FetchingData' });

  assert.match(html, />Cancel</, 'the cancel control is offered');
});

test('the separate retry control is gone', () => {
  // There is exactly one generation action in the admin UI. The
  // "Try again" control is gone, and the single generation button
  // covers the failed case too.
  const failed = render({ jobStatus: 'Failed', canGenerate: true });
  assert.ok(!/Try again/.test(failed), 'the retry control is not rendered');
  assert.match(failed, /Generate Translation/,
    'the single generation control covers the failure case');

  const running = render({ jobStatus: 'Queued', canGenerate: false });
  assert.ok(!/Try again/.test(running),
    'no second generation control appears for a running job');
});

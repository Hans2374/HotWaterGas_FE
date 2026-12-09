import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Offline tests for the admin-facing presentation of the
 * "Steam Game Search & AI Description" section.
 *
 * The section should read like a finished admin feature:
 *
 *   **Search Steam → Select a game → Generate or review its
 *   Vietnamese description → Apply to Form.**
 *
 * These tests pin down what the administrator must **not** see:
 *
 *   * permanent multi-line instructions that repeat what the interface
 *     already shows;
 *   * development diagnostics — elapsed times, provider and model
 *     names, raw inference durations, the internal generation target.
 *
 * And they pin down what must **still** be there:
 *
 *   * the editable Vietnamese description;
 *   * the Steam-derived release date, platforms and requirements;
 *   * every generation and job-lifecycle control.
 *
 * The components are `.jsx` files, so they are loaded through Vite's SSR
 * module loader — the same transformer the production build uses.
 */

let viteServer;
let AiDescriptionDraftSection;
let SteamAiDescriptionSection;
let SteamGameSearchSection;

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** A translation with everything a real result carries. */
const translation = {
  schemaVersion: '3',
  description: {
    text: 'Aurora Echo là một trò chơi phiêu lưu khám phá vùng đất băng.',
    language: 'vi',
    wordCount: 9,
    withinTargetRange: true,
    verification: { status: 'unverified' }
  },
  platforms: { values: ['Windows', 'macOS', 'Linux'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: {
    minimum: { os: { value: 'Windows 10 64-bit' }, processor: { value: 'Intel i5' } },
    recommended: { os: { value: 'Windows 11 64-bit' } }
  },
  model: { provider: 'ollama', modelId: 'qwen3:8b', promptVersion: 'v3', durationMs: 40890 },
  warnings: []
};

/** Render the AI review panel with sensible defaults. */
const renderPanel = (props = {}) =>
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

/** Render the merged card with sensible defaults. */
const renderCard = (props = {}) =>
  renderToStaticMarkup(
    createElement(SteamAiDescriptionSection, {
      searchQuery: 'aurora echo',
      onSearchQueryChange: () => {},
      canSearch: true,
      isSearching: false,
      candidates: [],
      selectedCandidate: null,
      steamErrorMessage: null,
      steamEmptyMessage: null,
      hasSearched: false,
      onSearch: () => {},
      onSelectCandidate: () => {},
      onClearSelection: () => {},
      aiPanelProps: {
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
        isDisabled: false
      },
      ...props
    })
  );

/** Render the Steam search panel with sensible defaults. */
const renderSearch = (props = {}) =>
  renderToStaticMarkup(
    createElement(SteamGameSearchSection, {
      productName: 'aurora echo',
      canSearch: true,
      isSearching: false,
      candidates: [],
      selectedCandidate: null,
      errorMessage: null,
      emptyMessage: null,
      hasSearched: false,
      onSearch: () => {},
      onSelect: () => {},
      onClearSelection: () => {},
      isDisabled: false,
      embedded: true,
      ...props
    })
  );

before(async () => {
  const vite = await import('vite');

  viteServer = await vite.createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error'
  });

  const panel = await viteServer.ssrLoadModule('/src/components/admin/AiDescriptionDraftSection.jsx');
  AiDescriptionDraftSection = panel.AiDescriptionDraftSection;

  const card = await viteServer.ssrLoadModule('/src/components/admin/SteamAiDescriptionSection.jsx');
  SteamAiDescriptionSection = card.SteamAiDescriptionSection;

  const search = await viteServer.ssrLoadModule('/src/components/admin/SteamGameSearchSection.jsx');
  SteamGameSearchSection = search.SteamGameSearchSection;
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/* ── A. The heading and the introductory text ───────────────────────────── */

test('the section heading is kept', () => {
  const html = renderCard();

  assert.match(html, /Steam Game Search &amp; AI Description/,
    'the heading is unchanged');
});

test('the long introductory paragraph is gone from the card header', () => {
  const html = renderCard();

  // The card header currently carries the heading only: no introductory
  // paragraph is rendered, short or long.
  const header = html.slice(
    html.indexOf('steam-ai-header'),
    html.indexOf('steam-ai-query-field')
  );
  assert.ok(!/<p[\s>]/.test(header), 'the header holds no introductory paragraph');

  assert.ok(!/never\s*\n?\s*saved with the product/.test(html),
    'the long introductory paragraph is gone');
  assert.ok(!/it is never saved with the product/i.test(html),
    'the reassurance about saving is gone');
});

/* ── B. The Steam search input ──────────────────────────────────────────── */

test('the redundant search-query explanation is gone', () => {
  const html = renderCard();

  assert.ok(!/This field is only the Steam search query/i.test(html),
    'the redundant explanation is not rendered');
  assert.ok(!/own name is set in Basic Information/i.test(html),
    'the pointer to the Basic Information field is not rendered');
});

test('the search input and its action are kept', () => {
  const html = renderCard();

  assert.match(html, /id="field-steam-search-query"/, 'the search input is rendered');
  assert.match(html, /aria-label="Search Steam"/, 'the search action keeps its accessible name');
  assert.match(html, /placeholder="Enter a game name to search Steam"/,
    'the placeholder still explains the action');
});

test('the search panel does not repeat the placeholder instruction', () => {
  const html = renderSearch({ productName: '' });

  assert.ok(!/Enter a product name to search Steam/.test(html),
    'the panel does not repeat what the placeholder already says');
});

/* ── C. The generation and job lifecycle controls ────────────────────────── */

test('the single generation control is offered when there is no translation', () => {
  const html = renderPanel();

  // There is exactly ONE generation action, and its label is derived
  // from the actual translation state: with no successful translation
  // yet, the control offers a **first** translation.
  assert.match(html, /Generate Translation/, 'the generation control is offered');
  assert.ok(!/Translate Steam Description/.test(html),
    'there is no separate first-translation control');
});

test('the regenerate control is offered when a translation exists', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Regenerate Translation/, 'the regenerate control is offered');
});

test('the discard control is offered when a translation exists', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Discard translation/, 'the discard control is offered');
});

test('the same generation control is offered for a recoverable failure', () => {
  const html = renderPanel({ jobStatus: 'Failed', canGenerate: true });

  // A failed **first** generation leaves no successful translation
  // behind, so the derived label is "Generate Translation".
  assert.match(html, /Generate Translation/, 'the generation control is offered');
  assert.ok(!/Try again/.test(html), 'the separate retry control is gone');
});

test('the cancel control is offered while a job is running', () => {
  const html = renderPanel({ jobStatus: 'Processing' });

  assert.match(html, />Cancel</, 'the cancel control is offered');
});

test('the permanent multi-line lifecycle explanation is gone', () => {
  const html = renderPanel({
    translation,
    draftText: translation.description.text,
    jobStatus: 'Completed',
    canGenerate: true
  });

  assert.ok(!/attempt chain is kept/.test(html),
    'the permanent explanation paragraph is not rendered');
  assert.ok(!/starts an unrelated new request/.test(html),
    'the permanent explanation prose is not rendered');
});

test('the generation control keeps an explanatory tooltip', () => {
  const html = renderPanel({
    translation,
    draftText: translation.description.text,
    jobStatus: 'Completed',
    canGenerate: true
  });

  // The guidance about what the control does is still available — on
  // demand, through the tooltip, rather than as a permanent paragraph.
  assert.match(html, /title="Starts a new translation for the selected Steam game[^"]*"/,
    'the generation control keeps an explanatory tooltip');
});

test('the confirmations are kept', () => {
  const replace = renderPanel({
    translation,
    draftText: translation.description.text,
    hasEditedDraft: true,
    isConfirmingReplace: true
  });
  assert.match(replace, /Replace your edited translation\?/, 'the replace confirmation is shown');
  assert.match(replace, /Keep My Edit/, 'the replace confirmation offers to keep the edit');

  const discard = renderPanel({
    translation,
    draftText: translation.description.text,
    isConfirmingDiscard: true
  });
  assert.match(discard, /Discard the saved translation\?/, 'the discard confirmation is shown');
  assert.match(discard, /Discard permanently/, 'the discard confirmation names the action');
});

test('the error handling is kept', () => {
  const failed = renderPanel({
    jobStatus: 'Failed',
    jobErrorCode: 'provider_unavailable',
    jobErrorMessage: 'The provider did not respond.'
  });

  assert.match(failed, /provider_unavailable/, 'the error code is shown');
  assert.match(failed, /The provider did not respond\./, 'the error message is shown');

  const httpError = renderPanel({ error: { status: 502, message: 'Bad response.' } });
  assert.match(httpError, /Bad response\./, 'the HTTP error message is shown');
  assert.match(httpError, /You can try again/, 'the retry guidance is kept');
});

/* ── D. The development diagnostics are gone ─────────────────────────────── */

test('the elapsed time is not rendered', () => {
  const html = renderPanel({
    translation,
    draftText: translation.description.text,
    jobStatus: 'Completed',
    jobElapsedMs: 36000
  });

  assert.ok(!/Elapsed:/.test(html), 'the elapsed time is not rendered');
});

test('the provider and model information is not rendered', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.ok(!/ollama/.test(html), 'the provider name is not rendered');
  assert.ok(!/qwen3:8b/.test(html), 'the model name is not rendered');
});

test('the raw inference duration is not rendered', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.ok(!/40890/.test(html), 'the raw duration is not rendered');
  assert.ok(!/\d+\s*ms\b/.test(html), 'no millisecond duration is rendered');
});

test('the panel no longer reads the model metadata at all', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(!source.includes('extractAiDescriptionModelMeta'),
    'the panel does not read the model metadata');
  assert.ok(!source.includes('ai-draft-model'),
    'the model metadata element is gone');
});

test('the elapsed-time helper is gone from the panel', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.ok(!source.includes('formatElapsed'),
    'the elapsed-time formatter is gone');
});

/* ── E. The translated description editor ────────────────────────────────── */

test('the translated description heading is shown', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Translated Description/, 'the heading is shown');
});

test('the description textarea is editable', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /<textarea/, 'the textarea is rendered');
  assert.match(html, /id="ai-description-draft-text"/, 'the textarea is the editor');
  assert.match(html, /aria-readonly="false"/, 'the editor is not read-only');
  assert.ok(!/\breadonly\b(?![-=])/.test(html.replace(/aria-readonly="[^"]*"/g, '')),
    'the editor has no read-only attribute');
});

test('the word count is kept', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /9 words/, 'the word count is shown');
});

test('the language is not rendered', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.ok(!/Language:/.test(html), 'the language is not rendered');
});

test('the generation target is not rendered', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.ok(!/target length/.test(html), 'the target range is not mentioned');
  assert.ok(!/withinTargetRange|outside the target/i.test(html),
    'no target-range wording is rendered');
});

test('the description is never presented as failing a target', () => {
  const outside = {
    ...translation,
    description: { ...translation.description, withinTargetRange: false }
  };
  const html = renderPanel({ translation: outside, draftText: outside.description.text });

  assert.match(html, /Aurora Echo là một trò chơi/, 'the description is still shown');
  assert.ok(!/ai-draft-error/.test(html),
    'nothing about the description became an error');
});

/* ── F. The Steam-derived product metadata ───────────────────────────────── */

test('the release date is shown', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Release date/, 'the release date is shown');
  assert.match(html, /2024-01-15/, 'the release date value is shown');
});

test('the platform availability is shown', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Platform availability/, 'the platform availability is shown');
  assert.match(html, /Windows/, 'Windows is shown');
  assert.match(html, /macOS/, 'macOS is shown');
  assert.match(html, /Linux/, 'Linux is shown');
});

test('the Windows requirements are shown', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  assert.match(html, /Windows \/ PC requirements/, 'the requirements are shown');
  assert.match(html, /Windows 10 64-bit/, 'the minimum OS is shown');
  assert.match(html, /Windows 11 64-bit/, 'the recommended OS is shown');
});

test('the Steam metadata is presented as one group, not separate panels', () => {
  const html = renderPanel({ translation, draftText: translation.description.text });

  // One bordered group holds all three facts, instead of one bordered
  // panel per fact.
  const groups = html.match(/class="ai-review-block ai-review-group"/g) || [];
  assert.equal(groups.length, 1, 'there is exactly one grouped block');

  // The three facts sit inside that one group, each as a labelled
  // item rather than as its own bordered panel.
  assert.match(html, /class="ai-review-item"/, 'the facts are grouped as items');
  assert.match(html, /class="ai-review-item-label"/, 'each fact has a label');

  const borderedPanels = html.match(/class="ai-review-block"(?! ai-review-group)/g) || [];
  assert.equal(borderedPanels.length, 0,
    'no fact sits in its own bordered panel');
});

/* ── G. Apply to Form ────────────────────────────────────────────────────── */

test('Apply to Form is the primary action', () => {
  const html = renderPanel({ translation, draftText: translation.description.text, canApply: true });

  assert.match(html, /Apply to Form/, 'the apply control is shown');
  assert.match(html, /class="btn btn-primary ai-draft-apply-button"[^>]*>[\s\S]*?Apply to Form/,
    'the apply control is the primary button');
});

test('the apply control keeps its label in black', () => {
  const html = renderPanel({ translation, draftText: translation.description.text, canApply: true });

  // The label colour is set by a class, so the assertion is on the
  // class rather than on an inline style.
  assert.match(html, /ai-draft-apply-button/,
    'the apply control carries the black-label class');

  const css = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.css');
  assert.match(css, /\.ai-draft-apply-button[\s\S]*?color:\s*#000000/,
    'the black label colour is declared for that class');
});

test('the black label colour wins the cascade against the bare primary rule', () => {
  const css = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.css');

  // The admin pages carry their own **bare** `.btn-primary { color: #fff }`
  // rules (AdminCategoriesPage.css, AdminTagsPage.css). They are
  // unscoped, so they match this button too, and they are declared after
  // this stylesheet — so a single-class rule here loses to them on equal
  // specificity, and the label renders white on the yellow background.
  //
  // The rule therefore needs two classes: 0-2-0 beats 0-1-0 regardless of
  // order. This pins that, so the rule cannot be quietly weakened back to
  // a single class.
  assert.match(
    css,
    /\.ai-draft-apply-button\.ai-draft-apply-button[^{]*\{[^}]*color:\s*#000000/,
    'the rule is declared with two classes so it outranks the bare primary rule'
  );

  // The element must actually carry both classes for that selector to
  // match it.
  const html = renderPanel({ translation, draftText: translation.description.text, canApply: true });
  assert.match(html, /class="btn btn-primary ai-draft-apply-button"/,
    'the element carries the class the two-class rule selects on');
});

test('the apply row carries no explanatory instruction', () => {
  const html = renderPanel({ translation, draftText: translation.description.text, canApply: true });

  // The instruction next to the button is gone entirely.
  assert.ok(!/Apply the information to the form\./.test(html),
    'the instruction text is not rendered');
  assert.ok(!/Save the product separately/.test(html),
    'the save instruction is not rendered');

  // The apply row holds the button and nothing else.
  const row = html.slice(
    html.indexOf('ai-draft-apply-row'),
    html.indexOf('ai-draft-apply-row') + 600
  );
  assert.ok(!/ai-draft-hint/.test(row), 'the apply row has no hint element');
});

test('the apply control never saves the product itself', () => {
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  // The panel only fills fields; the form's own save action persists.
  assert.ok(!source.includes('onSubmit'), 'the panel never submits the product');
});

/* ── The reduced-copy invariants across the whole section ───────────────── */

test('the section does not repeat the same instruction in several places', () => {
  const html = renderCard({
    aiPanelProps: {
      isGenerating: false,
      error: null,
      translation,
      draftText: translation.description.text,
      onDraftTextChange: () => {},
      onGenerate: () => {},
      onRegenerate: () => {},
      onApply: () => {},
      onDismiss: () => {},
      canApply: true,
      hasSteamSelection: true,
      hasEditedDraft: false,
      isConfirmingReplace: false,
      onRequestReplace: () => {},
      onConfirmReplace: () => {},
      onCancelReplace: () => {},
      isDisabled: false
    }
  });

  // Each of these used to appear as a permanent paragraph in the
  // section. They are all gone now.
  const removed = [
    'This field is only the Steam search query',
    'Enter a product name to search Steam',
    'Find the game on Steam, then let the AI',
    'attempt chain is kept',
    'Language:',
    'within the target length',
    'outside the target length',
    'Elapsed:',
    'ollama',
    'qwen3:8b',
    // The second generation control and the apply instruction.
    'Translate Steam Description',
    'Try again',
    'Apply the information to the form.',
    'Save the product separately'
  ];

  for (const phrase of removed) {
    assert.ok(!html.includes(phrase), `"${phrase}" is not rendered`);
  }
});

test('the section still shows the useful content', () => {
  const html = renderCard({
    aiPanelProps: {
      isGenerating: false,
      error: null,
      translation,
      draftText: translation.description.text,
      onDraftTextChange: () => {},
      onGenerate: () => {},
      onRegenerate: () => {},
      onApply: () => {},
      onDismiss: () => {},
      canApply: true,
      hasSteamSelection: true,
      hasEditedDraft: false,
      isConfirmingReplace: false,
      onRequestReplace: () => {},
      onConfirmReplace: () => {},
      onCancelReplace: () => {},
      isDisabled: false
    }
  });

  const kept = [
    'Steam Game Search &amp; AI Description',
    'Aurora Echo là một trò chơi',
    'Release date',
    'Platform availability',
    'Windows / PC requirements',
    'Apply to Form',
    'Regenerate Translation',
    'Discard translation'
  ];

  for (const phrase of kept) {
    assert.ok(html.includes(phrase), `"${phrase}" is still rendered`);
  }
});

/* ── The selected-game state stays clear ─────────────────────────────────── */

test('the selected Steam game is still shown clearly', () => {
  const html = renderSearch({
    selectedCandidate: { appId: 620, name: 'Portal 2' },
    hasSearched: true
  });

  assert.match(html, /Selected Steam game/, 'the selected state is labelled');
  assert.match(html, /Portal 2/, 'the selected title is shown');
  assert.match(html, /App ID 620/, 'the App ID is shown');
});

test('the selected-game panel offers no Clear control', () => {
  const html = renderSearch({
    selectedCandidate: { appId: 620, name: 'Portal 2' },
    hasSearched: true
  });

  // The results list is the single place the administrator selects *and*
  // deselects a game. A second control for the same purpose would be a
  // redundant way to do one thing.
  assert.ok(!/steam-selected-clear/.test(html),
    'the clear control is not rendered');
  assert.ok(!/>\s*Clear\s*</.test(html),
    'no Clear button is rendered');
});

test('the selected candidate in the list reports its selected state', () => {
  const html = renderSearch({
    candidates: [{ appId: 620, name: 'Portal 2', tinyImage: null }],
    selectedCandidate: { appId: 620, name: 'Portal 2' },
    hasSearched: true
  });

  assert.match(html, /aria-checked="true"/, 'the candidate reports that it is selected');
  assert.match(html, /Selected/, 'the selection is stated, not only coloured');
});

/* ── The results list is hidden while a generation is active ────────────── */

test('the results list is rendered when it is not hidden', () => {
  const html = renderSearch({
    candidates: [{ appId: 620, name: 'Portal 2', tinyImage: null }],
    hasSearched: true,
    hideResults: false
  });

  assert.match(html, /steam-candidates/, 'the list is rendered');
  assert.match(html, /Portal 2/, 'the candidate is rendered');
});

test('the results list is hidden while the generation is active', () => {
  const html = renderSearch({
    candidates: [{ appId: 620, name: 'Portal 2', tinyImage: null }],
    hasSearched: true,
    hideResults: true
  });

  assert.ok(!/steam-candidates/.test(html), 'the list is not rendered');
  assert.ok(!/>Portal 2</.test(html), 'no candidate is rendered');
});

test('the selected game stays visible while the results list is hidden', () => {
  // The administrator must still be able to see which game is the source
  // of the running generation.
  const html = renderSearch({
    candidates: [{ appId: 620, name: 'Portal 2', tinyImage: null }],
    selectedCandidate: { appId: 620, name: 'Portal 2' },
    hasSearched: true,
    hideResults: true
  });

  assert.match(html, /Selected Steam game/, 'the selected panel is rendered');
  assert.match(html, /Portal 2/, 'the selected title is shown');
  assert.match(html, /App ID 620/, 'the App ID is shown');
  assert.ok(!/steam-candidates/.test(html), 'the list is still hidden');
});

test('the empty-result message is hidden with the list', () => {
  const html = renderSearch({
    candidates: [],
    hasSearched: true,
    emptyMessage: 'No matching games were found on Steam.',
    hideResults: true
  });

  assert.ok(!/No matching games/.test(html),
    'a message about a hidden list is not rendered');
});

/* ── The draft states which Steam game it was generated from ────────────── */

test('the panel states the Steam game the draft was generated from', () => {
  const html = renderPanel({
    translation,
    draftText: 'Aurora Echo là một trò chơi phiêu lưu.',
    canApply: true,
    draftSourceAppId: 620,
    draftSourceName: 'Aurora Echo'
  });

  assert.match(html, /Generated from/, 'the source block is rendered');
  assert.match(html, /Aurora Echo/, 'the source title is shown');
  assert.match(html, /App ID 620/, 'the source App ID is shown');
});

test('the panel says nothing about the source when it is unknown', () => {
  const html = renderPanel({
    translation,
    draftText: 'Aurora Echo là một trò chơi phiêu lưu.',
    canApply: true
  });

  assert.ok(!/Generated from/.test(html), 'no source block is rendered');
});

test('the panel states that the draft does not describe the current selection', () => {
  const html = renderPanel({
    translation,
    draftText: 'Aurora Echo là một trò chơi phiêu lưu.',
    canApply: true,
    draftSourceAppId: 620,
    draftSourceName: 'Aurora Echo',
    draftSourceDiffersFromSelection: true
  });

  assert.match(html, /still describes the game it was\s+generated from/,
    'the difference is stated plainly');
});

test('the panel stays quiet about the difference when the selection matches', () => {
  const html = renderPanel({
    translation,
    draftText: 'Aurora Echo là một trò chơi phiêu lưu.',
    canApply: true,
    draftSourceAppId: 620,
    draftSourceName: 'Aurora Echo',
    draftSourceDiffersFromSelection: false
  });

  assert.match(html, /Generated from/, 'the source block is rendered');
  assert.ok(!/still describes the game it was/.test(html),
    'no difference is claimed');
});

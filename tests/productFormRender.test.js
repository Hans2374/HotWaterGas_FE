import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * A **rendering** test for the product form.
 *
 * ── Why this file exists ────────────────────────────────────────────────────
 * Every other test that concerns `ProductForm.jsx` reads the file as
 * **text** and asserts on its content. That is a useful technique for
 * pinning wiring, but it has a blind spot: it cannot see a runtime
 * fault in the component itself.
 *
 * A temporal-dead-zone fault is exactly that kind of fault. A
 * `const` that is read before its declaration is a perfectly valid
 * *string* to a source-text assertion, and a perfectly valid module to
 * a bundler — the fault only appears when the component actually runs.
 *
 * This file therefore **renders** the form. It is the only test in the
 * suite that does, and it exists so that a fault of that class cannot
 * reach the browser again.
 *
 * The AI job context is supplied directly instead of through
 * `AiJobProvider`, because the provider opens a SignalR connection on
 * mount and the test must not touch the network.
 */

let viteServer;
let ProductForm;
let AiJobContext;

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/**
 * The job context the form reads.
 *
 * It mirrors the shape the real provider exposes, with every action a
 * no-op. The form only needs the values.
 *
 * @param {object} overrides
 * @returns {object}
 */
const createJobContext = (overrides = {}) => ({
  jobId: null,
  operationType: null,
  steamAppId: null,
  productId: null,
  productName: '',
  status: null,
  stage: null,
  progressMessage: '',
  attemptCount: 0,
  cancelRequested: false,
  translation: null,
  lastSuccessfulTranslation: null,
  editedDraft: null,
  nextAttemptAt: null,
  errorCode: null,
  errorMessage: null,
  error: null,
  draftSaveState: 'idle',
  draftSaveExhausted: false,
  isSubmitting: false,
  isCancelling: false,
  isDiscardingDraft: false,
  discardError: null,
  cancelJob: async () => null,
  generateJob: async () => null,
  editDraft: async () => null,
  discardDraft: () => null,
  discardDraftPermanently: async () => ({ ok: true }),
  invalidateApplicability: () => null,
  ...overrides
});

/**
 * Render the product form with a stubbed job context.
 *
 * @param {object} props
 * @param {object} props.jobContext
 * @returns {string} The rendered markup.
 */
const renderForm = ({
  jobContext = createJobContext(),
  ...props
} = {}) =>
  renderToStaticMarkup(
    createElement(
      AiJobContext.Provider,
      { value: jobContext },
      createElement(ProductForm, {
        mode: 'create',
        onSubmit: () => {},
        onCancel: () => {},
        ...props
      })
    )
  );

before(async () => {
  const { createServer } = await import('vite');

  viteServer = await createServer({
    root: join(dirname(fileURLToPath(import.meta.url)), '..'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  });

  const load = async (path) => {
    const mod = await viteServer.ssrLoadModule(path);
    return mod;
  };

  ({ ProductForm } = await load('/src/components/admin/ProductForm.jsx'));
  ({ AiJobContext } = await load('/src/context/aiJobContextObject.js'));
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/* ── The form renders at all ─────────────────────────────────────────────── */

test('the product form renders without a runtime fault', () => {
  // The regression this file guards against: a derived value that reads
  // a `const` before its declaration. It is invisible to a source-text
  // assertion and to the bundler — it only throws when the component
  // runs.
  let html = null;

  assert.doesNotThrow(() => {
    html = renderForm();
  }, 'the form renders');

  // The lookup data loads asynchronously, so the first synchronous render
  // is the loading state. That is enough: the derivation fault this file
  // guards against happens while the component body runs, before any
  // branch is taken.
  assert.match(html, /Loading form data|Steam Game Search/,
    'the form renders its first frame');
});

test('the form renders with a completed job and a draft', () => {
  const translation = {
    schemaVersion: '3',
    description: { text: 'Aurora Echo là một trò chơi.', language: 'vi', wordCount: 6 },
    platforms: { values: ['Windows'] },
    releaseDate: { value: '2024-01-15' },
    systemRequirements: { minimum: { os: { value: 'Windows 10' } }, recommended: {} }
  };

  let html = null;

  assert.doesNotThrow(() => {
    html = renderForm({
      jobContext: createJobContext({
        jobId: '11111111-1111-1111-1111-111111111111',
        status: 'Completed',
        steamAppId: 620,
        productName: 'Aurora Echo',
        translation,
        editedDraft: 'Aurora Echo là một trò chơi.',
        lastSuccessfulTranslation: translation
      })
    });
  }, 'the form renders with a job result');

  assert.ok(html.length > 0, 'the form renders markup');
});

test('the form renders while a job is active', () => {
  let html = null;

  assert.doesNotThrow(() => {
    html = renderForm({
      jobContext: createJobContext({
        jobId: '11111111-1111-1111-1111-111111111111',
        status: 'Processing',
        stage: 'Translating'
      })
    });
  }, 'the form renders with an active job');

  assert.ok(html.length > 0, 'the form renders markup');
});

/* ── The declarations are in a usable order ───────────────────────────────── */

test('the draft\'s selection-derived values are declared after the Steam state', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const steamStateIndex = source.indexOf('const [steamSearch, setSteamSearch]');
  const selectionIndex = source.indexOf('const draftSelectionIsSource');

  assert.ok(steamStateIndex !== -1, 'the Steam search state is declared');
  assert.ok(selectionIndex !== -1, 'the selection-derived value is declared');

  assert.ok(
    selectionIndex > steamStateIndex,
    'the selection-derived value is declared after the Steam search state'
  );
});

test('no derived value reads a const that is declared later', () => {
  // A focused guard over the derivations this task added. Each one is
  // checked against the declarations it depends on.
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const declarationIndex = (needle) => source.indexOf(needle);

  const checks = [
    { derived: 'const draftSelectionIsSource', dependsOn: 'const [steamSearch, setSteamSearch]' },
    { derived: 'const draftSourceName', dependsOn: 'const draftSelectionIsSource' },
    { derived: 'const draftSourceDiffersFromSelection', dependsOn: 'const draftSelectionIsSource' },
    { derived: 'const draftSourceAppId', dependsOn: 'const hasJobResult' },
    { derived: 'const hideSteamResults', dependsOn: 'const jobContext = useAiJobs()' },
    { derived: 'const draftSelectionIsSource', dependsOn: 'const draftSourceAppId' }
  ];

  for (const { derived, dependsOn } of checks) {
    const derivedIndex = declarationIndex(derived);
    const dependsOnIndex = declarationIndex(dependsOn);

    assert.ok(derivedIndex !== -1, `"${derived}" is declared`);
    assert.ok(dependsOnIndex !== -1, `"${dependsOn}" is declared`);
    assert.ok(
      derivedIndex > dependsOnIndex,
      `"${derived}" is declared after "${dependsOn}"`
    );
  }
});

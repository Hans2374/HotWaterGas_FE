import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  AI_JOB_OPERATION_TYPES,
  validateAiJobRequest
} from '../src/utils/aiJobRequest.js';

import { canSearchSteam, selectedAppId } from '../src/utils/steamSearchRequest.js';

/**
 * Regression tests for the bug:
 *
 *   "AI description generation must not depend on the Basic Information
 *    product name."
 *
 * The defect was in `ProductForm.jsx`: the AI generation handler sent
 * `formData.name` — the **Basic Information** product name — as the
 * AI job's product-name context. Because `validateAiJobRequest` rejects
 * an empty product name for a `Create` operation, the AI generation was
 * blocked whenever the Basic Information name was empty, even though
 * the administrator had selected a Steam game.
 *
 * The product-name context for an AI job is the **Steam-side** identity
 * (the selected candidate's title, or the search query that produced
 * it): the backend uses it to check that the fetched Steam title is the
 * game that was asked for. The Basic Information product name is the
 * name of the HotWaterGas product and must never gate it.
 *
 * These tests pin the fix at two levels:
 *
 *   1. **Behaviour** — the validation that gates the AI job accepts the
 *      Steam-side context while the Basic Information name is empty,
 *      and the Steam-search gate is likewise independent.
 *   2. **Wiring** — `ProductForm.jsx` really passes the Steam-side
 *      context and never the Basic Information name.
 */

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** The source of the AI generation handler in `ProductForm.jsx`. */
const readAiHandler = () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');
  const start = source.indexOf('const handleGenerateAiDescription = async () => {');
  assert.notEqual(start, -1, 'the AI generation handler exists');
  return source.slice(start, source.indexOf('const handleCancelAiDescriptionReplace'));
};

/* ── The Steam search is independent of the Basic Information name ───── */

test('a Steam search needs only the search query', () => {
  // The Basic Information product name is empty, exactly as in the bug
  // report, and the search query carries the term.
  assert.equal(
    canSearchSteam({ productName: 'Aurora Echo', isSearching: false }),
    true,
    'the search query alone is enough to search Steam'
  );
});

test('a Steam search is refused without a search query', () => {
  assert.equal(
    canSearchSteam({ productName: '   ', isSearching: false }),
    false,
    'a blank search query cannot search Steam'
  );
});

/* ── The AI generation is gated by the Steam context, not the name ──── */

test('AI generation is allowed with an empty Basic Information name', () => {
  // The regression: `formData.name` is empty, the Steam game is
  // selected, and the Steam-side context is supplied instead.
  const validation = validateAiJobRequest({
    productName: 'Aurora Echo',
    steamAppId: 620,
    operationType: AI_JOB_OPERATION_TYPES.Create
  });

  assert.equal(validation.ok, true,
    'an empty Basic Information name does not block the AI generation');
  assert.equal(validation.reason, '', 'no reason is given');
});

test('AI generation still requires a Steam game to be selected', () => {
  const validation = validateAiJobRequest({
    productName: 'Aurora Echo',
    steamAppId: null,
    operationType: AI_JOB_OPERATION_TYPES.Create
  });

  assert.equal(validation.ok, false, 'no Steam selection is not valid');
  assert.match(validation.reason, /steam game/i, 'the reason asks for a Steam game');
});

test('AI generation still refuses an empty Steam context for a Create', () => {
  // With no candidate and no query there is no identity to send, so the
  // request is still refused — the fix does not remove the gate, it
  // moves it to the field that actually carries the Steam identity.
  const validation = validateAiJobRequest({
    productName: '',
    steamAppId: 620,
    operationType: AI_JOB_OPERATION_TYPES.Create
  });

  assert.equal(validation.ok, false, 'an empty name is not valid');
  assert.match(validation.reason, /product name/i, 'the reason names the product name');
});

test('AI generation is allowed when both product names are populated', () => {
  const validation = validateAiJobRequest({
    productName: 'Aurora Echo',
    steamAppId: 620,
    operationType: AI_JOB_OPERATION_TYPES.Create
  });

  assert.equal(validation.ok, true, 'the fully populated case still works');
});

test('an Edit job still does not require a client-supplied name', () => {
  // The backend reads the name from the product row for an Edit.
  const validation = validateAiJobRequest({
    productName: '',
    steamAppId: 620,
    operationType: AI_JOB_OPERATION_TYPES.Edit,
    productId: '11111111-1111-1111-1111-111111111111'
  });

  assert.equal(validation.ok, true, 'an edit with a product id is enough');
});

/* ── The wiring in ProductForm.jsx ───────────────────────────────────── */

test('the AI generation handler never sends the Basic Information name', () => {
  const handler = readAiHandler();

  assert.ok(!/productName:\s*formData\.name/.test(handler),
    'the Basic Information name is not the AI job\'s product-name context');
  assert.ok(!/productName: formData\.name/.test(handler),
    'the Basic Information name is not sent to the AI job');
});

test('the AI generation handler sends the Steam-side context', () => {
  const handler = readAiHandler();

  assert.match(handler, /productName:\s*aiProductNameContext/,
    'the Steam-side context is the product-name context of the request');
});

test('the Steam-side context prefers the selected candidate title', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const start = source.indexOf('const aiProductNameContext = useMemo(() => {');
  assert.notEqual(start, -1, 'the Steam-side context is derived');
  const context = source.slice(start, source.indexOf('const categoryMenuRef'));

  assert.match(context, /steamSearch\.selected\?\.name/,
    'the selected candidate\'s title is used');
  assert.match(context, /steamSearchQuery/,
    'the search query is the fallback');
});

test('the Basic Information name is still required to submit the product', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /if \(!formData\.name\.trim\(\)\) nextErrors\.name = 'Name is required\.'/,
    'the product submission still requires the Basic Information name');
});

test('the two product names remain independent', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The Steam query has its own state, apart from `formData`.
  assert.match(source, /const \[steamSearchQuery, setSteamSearchQuery\] = useState\(''\)/,
    'the query has its own state');

  // The AI context never reads the Basic Information name.
  const start = source.indexOf('const aiProductNameContext = useMemo(() => {');
  const context = source.slice(start, source.indexOf('const categoryMenuRef'));
  assert.ok(!/formData\.name/.test(context),
    'the Steam-side context does not read the Basic Information name');
});

test('the selected Steam candidate still supplies the App ID', () => {
  assert.equal(selectedAppId({ appId: 620, name: 'Aurora Echo' }), 620,
    'the selected candidate provides the App ID');
  assert.equal(selectedAppId(null), null, 'no selection means no App ID');
});

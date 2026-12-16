import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  buildAiDescriptionApplyPatch,
  extractAiDescriptionPlatformValues,
  joinAiDescriptionPlatformValues
} from '../src/utils/aiDescriptionMapping.js';

/**
 * Offline tests for the product-name mapping on "Apply to Form".
 *
 * ── The root cause this fixes ───────────────────────────────────────────────
 * The apply operation mapped the description, the platform, the release
 * date and the system requirements into the product form — but it never
 * mapped the **product name**. The Steam title was therefore available
 * on screen the whole time, and yet the Basic Information name stayed
 * blank after an apply, leaving the administrator to retype by hand what
 * the interface already knew.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 * The Steam title is applied **only** when the Basic Information name is
 * still empty:
 *
 *   * empty, or whitespace-only → populated from the selected title;
 *   * any non-empty value       → preserved exactly, never overwritten.
 *
 * The title comes from the **selected Steam candidate**, never from the
 * search query: the query is the term that was typed to find the game,
 * while the title is the game's actual name.
 *
 * The two product-name fields stay independent. Selecting a Steam game
 * never writes into the Basic Information name on its own — only an
 * explicit apply does, and only when that field is empty.
 */

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** A translation carrying the fields the apply maps. */
const translation = {
  description: { text: 'Aurora Echo là một trò chơi phiêu lưu.', language: 'vi', wordCount: 7 },
  platforms: { values: ['Windows', 'macOS', 'Linux'] },
  releaseDate: { value: '2024-01-15' },
  systemRequirements: {
    minimum: { os: { value: 'Windows 10 64-bit' } },
    recommended: { os: { value: 'Windows 11 64-bit' } }
  }
};

/** The Steam title the administrator selected. */
const STEAM_TITLE = 'Aurora Echo';

/**
 * Run the apply the way the product form does.
 *
 * @param {object} options
 * @returns {object} The sparse patch of form fields.
 */
const apply = ({ currentProductName, steamTitle = STEAM_TITLE, ...overrides } = {}) =>
  buildAiDescriptionApplyPatch(translation, {
    descriptionText: translation.description.text,
    platform: joinAiDescriptionPlatformValues(extractAiDescriptionPlatformValues(translation)),
    currentProductName,
    steamTitle,
    ...overrides
  });

/* ── 1. An empty product name is populated ──────────────────────────────── */

test('an empty product name is populated from the selected Steam title', () => {
  const patch = apply({ currentProductName: '' });

  assert.equal(patch.name, STEAM_TITLE,
    'the empty product name is filled from the Steam title');
});

test('a missing product name is populated from the selected Steam title', () => {
  const patch = apply({ currentProductName: undefined });

  assert.equal(patch.name, STEAM_TITLE,
    'an absent product name counts as empty');
});

/* ── 2. A whitespace-only product name is populated ─────────────────────── */

test('a whitespace-only product name is populated from the selected Steam title', () => {
  const patch = apply({ currentProductName: '   ' });

  assert.equal(patch.name, STEAM_TITLE,
    'a name with no visible text counts as empty');
});

test('a whitespace-only product name with tabs and newlines is populated', () => {
  const patch = apply({ currentProductName: ' \t\n  ' });

  assert.equal(patch.name, STEAM_TITLE,
    'any run of whitespace counts as empty');
});

/* ── 3. A manually entered product name is preserved ────────────────────── */

test('a manually entered product name is preserved unchanged', () => {
  const patch = apply({ currentProductName: 'Tên sản phẩm của tôi' });

  assert.equal(patch.name, undefined,
    'the patch says nothing about the name, so the form keeps its own value');
});

test('a manually entered product name is preserved even with surrounding spaces', () => {
  const patch = apply({ currentProductName: '  My Product  ' });

  assert.equal(patch.name, undefined,
    'the name carries text, so it is left exactly as it is');
});

/* ── 4. The selected title is used, not the search query ─────────────────── */

test('the selected Steam title is used', () => {
  const patch = apply({ currentProductName: '', steamTitle: 'Aurora Echo: Special Edition' });

  assert.equal(patch.name, 'Aurora Echo: Special Edition',
    'the exact Steam title is applied');
});

test('the Steam title is not confused with the search query', () => {
  // The search query would be something like "aurora echo" — the term
  // that was typed. The title is what Steam reports for the game.
  const patch = apply({ currentProductName: '', steamTitle: 'Aurora Echo' });

  assert.equal(patch.name, 'Aurora Echo',
    'the title is applied');
  assert.notEqual(patch.name, 'aurora echo',
    'the search query is never what gets applied');
});

test('the Steam title is applied exactly, punctuation included', () => {
  const patch = apply({ currentProductName: '', steamTitle: 'Portal 2' });

  assert.equal(patch.name, 'Portal 2', 'the title is preserved verbatim');
});

/* ── 5. A missing Steam title leaves the name unchanged ──────────────────── */

test('a missing Steam title leaves an empty product name empty', () => {
  const patch = apply({ currentProductName: '', steamTitle: '' });

  assert.equal(patch.name, undefined,
    'nothing is written when no title is available');
});

test('a missing Steam title never clears an existing product name', () => {
  const patch = apply({ currentProductName: 'My Product', steamTitle: undefined });

  assert.equal(patch.name, undefined,
    'the existing name survives untouched');
});

test('a whitespace-only Steam title writes nothing', () => {
  const patch = apply({ currentProductName: '', steamTitle: '   ' });

  assert.equal(patch.name, undefined, 'a blank title is not a title');
});

/* ── 6. The other Apply to Form fields still work ───────────────────────── */

test('every other Apply to Form field still works alongside the name', () => {
  const patch = apply({ currentProductName: '' });

  assert.equal(patch.name, STEAM_TITLE, 'the product name is applied');
  assert.equal(patch.description, translation.description.text, 'the description is applied');
  assert.equal(patch.platform, 'Windows, macOS, Linux', 'the platform is applied');
  assert.equal(patch.releaseDate, '2024-01-15', 'the release date is applied');
  assert.equal(patch.minimum.os, 'Windows 10 64-bit', 'the minimum requirements are applied');
  assert.equal(patch.recommended.os, 'Windows 11 64-bit', 'the recommended requirements are applied');
});

test('the name mapping does not change the other fields when the name is kept', () => {
  const withName = apply({ currentProductName: '' });
  const withoutName = apply({ currentProductName: 'My Product' });

  assert.equal(withoutName.description, withName.description, 'the description is unaffected');
  assert.equal(withoutName.platform, withName.platform, 'the platform is unaffected');
  assert.equal(withoutName.releaseDate, withName.releaseDate, 'the release date is unaffected');
  assert.deepEqual(withoutName.minimum, withName.minimum, 'the requirements are unaffected');
});

test('the product name is never invented when no Steam title was supplied', () => {
  const patch = buildAiDescriptionApplyPatch(translation, { descriptionText: 'x' });

  assert.equal(patch.name, undefined, 'the apply never invents a product name');
});

/* ── The form wiring ─────────────────────────────────────────────────────── */

test('the form passes the form name and the Steam title to the apply mapping', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /currentProductName: formData\.name/,
    'the form supplies its own product name');
  assert.match(source, /steamTitle: draftSteamTitle/,
    'the form supplies the draft\'s own source title');
});

test('the form writes the applied name into the product name field', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /next\.name = patch\.name;/,
    'the apply writes the name into the form field');
});

test('the name comes from the draft\'s source game, not the search query', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The search query is `steamSearchQuery`. It must never be the source
  // of the applied product name.
  const start = source.indexOf('const handleApplyAiDescription');
  const applyHandler = source.slice(start, start + 2500);

  assert.ok(start !== -1, 'the apply handler was located');
  assert.ok(!/steamSearchQuery/.test(applyHandler),
    'the apply handler never reads the search query');
  assert.match(applyHandler, /draftSteamTitle/,
    'the apply handler reads the draft\'s own source title');
});

test('the product name is applied only through an explicit apply', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // Selecting a Steam game must never write into the Basic Information
  // name on its own. The name is written in exactly one place — the
  // apply handler.
  const nameAssignments = source.match(/next\.name\s*=/g) || [];
  assert.equal(nameAssignments.length, 1,
    'the product name is written in exactly one place');

  assert.ok(!/handleSelectSteamCandidate[\s\S]{0,400}next\.name/.test(source),
    'selecting a candidate never writes the product name');
});

test('the two product-name fields remain independent', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The search query lives in its own state and is never copied into
  // the product name.
  assert.ok(!/name:\s*steamSearchQuery/.test(source),
    'the product name is never assigned from the search query');
});

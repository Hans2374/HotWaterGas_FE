import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Offline tests for the automatic platform mapping.
 *
 * Steam is the source of platform information. The administrator is
 * never asked to choose, so the retrieved list must reach the product
 * form's **single** platform field automatically, and from there into
 * the existing create/update payload — without any change to the
 * backend contract, the API contract or the database schema.
 *
 * The chain this pins down, end to end:
 *
 *   response.platforms.values
 *     → joinAiDescriptionPlatformValues (", ")
 *       → the panel's resolved platform
 *         → onApply(resolvedPlatform)
 *           → buildAiDescriptionApplyPatch → patch.platform
 *             → formData.platform
 *               → payload.metadata.platform
 *
 * The panel is rendered through the shared
 * "Steam Game Search & AI Description" card — the same component the
 * Create and Edit pages both use — so the markup and the wiring under
 * test are the real, transformed ones.
 */

let viteServer;
let SteamAiDescriptionSection;

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/**
 * Render the shared card with sensible defaults.
 *
 * The card is the shared parent of both the Steam search panel and the
 * AI review panel, so it is the seam the Create and Edit pages share.
 */
const renderCard = (props = {}) =>
  renderToStaticMarkup(
    createElement(SteamAiDescriptionSection, {
      searchQuery: '',
      onSearchQueryChange: () => {},
      canSearch: false,
      isSearching: false,
      candidates: [],
      selectedCandidate: null,
      steamErrorMessage: null,
      steamEmptyMessage: null,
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

/** A translation whose Steam payload carries three platforms. */
const multiPlatformTranslation = {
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
    minimum: { os: { value: 'Windows 10 64-bit' } },
    recommended: {}
  }
};

/** A translation whose Steam payload carries a single platform. */
const singlePlatformTranslation = {
  ...multiPlatformTranslation,
  platforms: { values: ['Windows'] }
};

/** Render the card with a translation, and capture the apply handler. */
const renderWithTranslation = (translation, overrides = {}) => {
  const calls = [];
  const html = renderCard({
    aiPanelProps: {
      isGenerating: false,
      error: null,
      translation,
      draftText: translation.description.text,
      onDraftTextChange: () => {},
      onGenerate: () => {},
      onRegenerate: () => {},
      onApply: (platform) => { calls.push(platform); },
      onDismiss: () => {},
      canApply: true,
      hasSteamSelection: true,
      hasEditedDraft: false,
      isConfirmingReplace: false,
      onRequestReplace: () => {},
      onConfirmReplace: () => {},
      onCancelReplace: () => {},
      isDisabled: false,
      ...overrides
    }
  });
  return { html, calls };
};

before(async () => {
  const vite = await import('vite');

  viteServer = await vite.createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error'
  });

  const module = await viteServer.ssrLoadModule(
    '/src/components/admin/SteamAiDescriptionSection.jsx'
  );
  SteamAiDescriptionSection = module.SteamAiDescriptionSection;
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/* ── The panel resolves the platform automatically ───────────────────────── */

test('the apply control is rendered for a completed translation', () => {
  const { html, calls } = renderWithTranslation(multiPlatformTranslation);

  assert.match(html, /Apply to Form/, 'the Apply control is rendered');
  assert.equal(calls.length, 0,
    'rendering alone never writes to the form');
});

test('the panel resolves the joined Steam platform list', async () => {
  const {
    buildAiDescriptionApplyPatch,
    extractAiDescriptionPlatformValues,
    joinAiDescriptionPlatformValues
  } = await import('../src/utils/aiDescriptionMapping.js');

  // The platform the panel resolves from the response.
  const resolved = joinAiDescriptionPlatformValues(
    extractAiDescriptionPlatformValues(multiPlatformTranslation)
  );

  assert.equal(resolved, 'Windows, macOS, Linux',
    'every Steam platform is joined with the form separator');

  // And it survives the apply patch unchanged.
  const patch = buildAiDescriptionApplyPatch(multiPlatformTranslation, {
    descriptionText: multiPlatformTranslation.description.text,
    platform: resolved
  });

  assert.equal(patch.platform, 'Windows, macOS, Linux',
    'the patch carries the joined list');
});

test('the Apply button hands the resolved platform to the form', () => {
  // The final link of the chain. The panel has no other way to reach
  // the form, so this wiring is what makes the mapping automatic: the
  // Apply button passes the platform it resolved, not a value the
  // administrator picked.
  const source = readSource('src', 'components', 'admin', 'AiDescriptionDraftSection.jsx');

  assert.match(source, /onClick=\{\(\) => onApply\(resolvedPlatform\)\}/,
    'the Apply button passes the resolved platform');

  // The resolved value is derived from the Steam list, never from a
  // selection state.
  assert.match(
    source,
    /const resolvedPlatform = useMemo\(\(\) => \{[\s\S]*?joinAiDescriptionPlatformValues\(platforms\)[\s\S]*?\}, \[platforms\]\)/,
    'the resolved platform is derived from the retrieved platform list'
  );
});

test('the panel resolves a single Steam platform unchanged', async () => {
  const {
    extractAiDescriptionPlatformValues,
    joinAiDescriptionPlatformValues
  } = await import('../src/utils/aiDescriptionMapping.js');

  const resolved = joinAiDescriptionPlatformValues(
    extractAiDescriptionPlatformValues(singlePlatformTranslation)
  );

  assert.equal(resolved, 'Windows', 'the single platform is passed as-is');
});

test('the panel resolves no platform when Steam states none', async () => {
  const {
    extractAiDescriptionPlatformValues,
    joinAiDescriptionPlatformValues
  } = await import('../src/utils/aiDescriptionMapping.js');

  const resolved = joinAiDescriptionPlatformValues(
    extractAiDescriptionPlatformValues({ platforms: { values: [] } })
  );

  assert.equal(resolved, '',
    'nothing is established, so the form field is left alone');
});

test('the resolved platform follows the Steam ordering', async () => {
  const {
    extractAiDescriptionPlatformValues,
    joinAiDescriptionPlatformValues
  } = await import('../src/utils/aiDescriptionMapping.js');

  const resolved = joinAiDescriptionPlatformValues(
    extractAiDescriptionPlatformValues({
      platforms: { values: ['Linux', 'Windows', 'macOS'] }
    })
  );

  assert.equal(resolved, 'Linux, Windows, macOS',
    'the order Steam returned is preserved');
});

/* ── The read-only platform section ─────────────────────────────────────── */

test('the platform section is rendered read-only', () => {
  const { html } = renderWithTranslation(multiPlatformTranslation);

  assert.match(html, /Platform availability/, 'the section is shown');
  assert.match(html, /Windows/, 'Windows is shown');
  assert.match(html, /macOS/, 'macOS is shown');
  assert.match(html, /Linux/, 'Linux is shown');

  // No interactive control in the platform section.
  const block = html.slice(
    html.indexOf('Platform availability'),
    html.indexOf('Windows / PC requirements')
  );
  assert.ok(block.length > 0, 'the platform block was located');
  assert.ok(!/<button/.test(block), 'the platform block has no button');
  assert.ok(!/<input/.test(block), 'the platform block has no input');
  assert.ok(!/role="radiogroup"/.test(html), 'there is no radio group');
  assert.ok(!/All of them \(joined\)/.test(html), 'the joined option is gone');
});

/* ── The existing single-field contract is sufficient ───────────────────── */

test('the product form still has exactly one platform field', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const platformInputs = source.match(/name="platform"/g) || [];
  assert.equal(platformInputs.length, 1, 'there is exactly one platform input');

  assert.match(source, /value=\{formData\.platform\}/,
    'the platform input is bound to the single form field');
});

test('the platform field uses the existing separator convention', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /placeholder="Windows, macOS, Linux"/,
    'the form placeholder still documents the comma-space convention');
});

test('the platform reaches the existing save payload unchanged', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /next\.platform = patch\.platform;/,
    'the apply writes the platform into the form field');
  assert.match(source, /platform: formData\.platform\.trim\(\)/,
    'the save payload carries the form field');
  assert.match(source, /metadata:\s*\{/,
    'the platform is carried in the existing metadata object');
});

test('the save payload shape is unchanged', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const payload = source.slice(
    source.indexOf('const payload = {'),
    source.indexOf('await onSubmit(payload);')
  );

  assert.match(payload, /metadata:\s*\{[^}]*releaseDate[^}]*platform/s,
    'metadata still carries releaseDate and platform');
  assert.ok(!/platforms/.test(payload),
    'no new multi-platform field was added to the payload');
});

/* ── The join helper ────────────────────────────────────────────────────── */

test('the join helper matches the form placeholder exactly', async () => {
  const { joinAiDescriptionPlatformValues } = await import(
    '../src/utils/aiDescriptionMapping.js'
  );

  assert.equal(
    joinAiDescriptionPlatformValues(['Windows', 'macOS', 'Linux']),
    'Windows, macOS, Linux',
    'the joined value equals the form placeholder exactly'
  );
  assert.equal(joinAiDescriptionPlatformValues(['Windows']), 'Windows',
    'a single platform joins to itself');
  assert.equal(joinAiDescriptionPlatformValues([]), '',
    'an empty list joins to an empty string');
});

/* ── Create and Edit behave consistently ────────────────────────────────── */

test('Create and Edit share the same panel component', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // One shared component renders the card for both the Create and the
  // Edit page, so the two cannot drift apart.
  const cardUsages = source.match(/<SteamAiDescriptionSection/g) || [];
  assert.equal(cardUsages.length, 1,
    'the card is rendered from a single shared usage');
});

test('the panel selection state is gone from the form', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.ok(!source.includes('selectedPlatform'),
    'the form no longer passes a selected platform');
  assert.ok(!source.includes('onPlatformSelect'),
    'the form no longer passes a platform selection handler');
  assert.ok(!source.includes('selectAiDescriptionPlatform'),
    'the form no longer imports the platform selection transition');
});

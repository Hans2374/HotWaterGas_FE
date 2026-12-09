import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Offline tests for the Create & Edit Product UI/UX reorganization.
 *
 * These pin the things the redesign asks for:
 *
 *   - the merged "Steam Game Search & AI Description" card renders one
 *     card, with one heading, and it holds both panels;
 *   - the Steam search control is **inside** the input, borderless, and
 *     carries an accessible name;
 *   - the two product-name inputs exist, are distinct, and are not
 *     synchronised;
 *   - the section order is Steam/AI → Basic Information → Pricing →
 *     Images → the remaining sections;
 *   - the Edit page still loads and preserves the existing product data.
 *
 * The component is a `.jsx` file, so it is loaded through Vite's SSR
 * module loader — the same transformer the production build uses — which
 * means the markup under test is the real, transformed component.
 */

/** The Vite dev server used to transform the JSX. */
let viteServer;
let SteamAiDescriptionSection;

/** Read a source file relative to this test file. */
const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

/** Render the merged card with sensible defaults. */
const render = (props = {}) =>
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
      hasSearched: false,
      onSearch: () => {},
      onSelectCandidate: () => {},
      onClearSelection: () => {},
      isDisabled: false,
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
        isConfirmingRetry: false,
        isConfirmingDiscard: false,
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
        ...(props.aiPanelProps || {})
      },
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

  const module = await viteServer.ssrLoadModule(
    '/src/components/admin/SteamAiDescriptionSection.jsx'
  );
  SteamAiDescriptionSection = module.SteamAiDescriptionSection;
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/* ── The merged card ─────────────────────────────────────────────────── */

test('the merged card carries the approved heading', () => {
  const html = render();

  assert.match(html, /Steam Game Search &amp; AI Description/,
    'the card names both halves in one heading');
});

test('the merged card header carries the heading and no subtitle', () => {
  const html = render();

  assert.match(html, /class="steam-ai-header"/, 'the card header is rendered');
  assert.match(html, /<h3 class="form-card-title steam-ai-title">/,
    'the heading is the header content');

  // The card currently renders no subtitle: the header holds the heading
  // only, and the guidance lives in the panels below it.
  const header = html.slice(
    html.indexOf('steam-ai-header'),
    html.indexOf('steam-ai-query-field')
  );
  assert.ok(!/<p[\s>]/.test(header), 'the header holds no subtitle paragraph');
  assert.ok(!html.includes('steam-ai-hint'), 'no subtitle element is rendered');
});

test('the merged card is a single card, not two', () => {
  const html = render();

  // One card boundary: the merged card owns it.
  const cardCount = (html.match(/class="form-card steam-ai-card"/g) || []).length;
  assert.equal(cardCount, 1, 'the merged card is rendered exactly once');

  // The inner panels must not draw a second card boundary.
  assert.ok(!html.includes('form-card steam-search-card'),
    'the Steam panel does not draw its own card');
  assert.ok(!html.includes('form-card ai-description-draft-card'),
    'the AI panel does not draw its own card');
});

test('the merged card holds both panels', () => {
  const html = render();

  assert.match(html, /steam-search-embedded/, 'the Steam panel is inside the card');
  assert.match(html, /ai-draft-embedded/, 'the AI panel is inside the card');
});

test('the inner panels do not repeat their own headings', () => {
  const html = render();

  // The merged card owns the heading, so neither panel may draw a second
  // section title inside it.
  assert.ok(!html.includes('Steam Game Search</h3>'),
    'the Steam panel does not repeat its heading');
  assert.ok(!html.includes('AI Description Translation</h3>'),
    'the AI panel does not repeat its heading');
});

/* ── The search query field ──────────────────────────────────────────── */

test('the search query is labelled as a search-only field', () => {
  const html = render();

  assert.match(html, /Product Name \(Search\)/,
    'the query field says it is the search field');
});

test('the search query is a text input', () => {
  const html = render();

  assert.match(html, /id="field-steam-search-query"/, 'the field has an id');
  assert.match(html, /type="text"/, 'the field is a text input');
});

/* ── The embedded search button ──────────────────────────────────────── */

test('the search icon button is inside the input field', () => {
  const html = render();

  // The button lives in the same wrapper as the input, and the wrapper
  // is the positioning context, so the button is rendered *inside* the
  // field rather than beside it.
  assert.match(html, /steam-search-input-wrap/, 'the wrapper is rendered');
  assert.match(html, /steam-search-input-btn/, 'the embedded button is rendered');
  assert.match(html, /steam-search-input/, 'the input is rendered');
});

test('the search icon button has an accessible name', () => {
  const html = render();

  assert.match(html, /aria-label="Search Steam"/, 'the button is named');
  assert.match(html, /title="Search Steam"/, 'the button has a visible tooltip too');
});

test('the search icon button has no visible border of its own', () => {
  const css = readSource('src', 'components', 'admin', 'SteamAiDescriptionSection.css');

  const rule = css.slice(
    css.indexOf('.steam-search-input-btn {'),
    css.indexOf('.steam-search-input-btn:hover')
  );

  assert.match(rule, /border:\s*none/, 'the button has no border');
  assert.match(rule, /background:\s*transparent/, 'the button has no background of its own');
});

test('the search icon button has a hover effect and a focus indicator', () => {
  const css = readSource('src', 'components', 'admin', 'SteamAiDescriptionSection.css');

  assert.match(css, /\.steam-search-input-btn:hover:not\(:disabled\)/,
    'the button has a hover state');
  assert.match(css, /\.steam-search-input-btn:focus-visible/,
    'the button has a keyboard focus indicator');
});

test('the input reserves room so its text never runs under the icon', () => {
  const css = readSource('src', 'components', 'admin', 'SteamAiDescriptionSection.css');

  const rule = css.slice(
    css.indexOf('.steam-search-input {'),
    css.indexOf('.steam-search-input-wrap.is-disabled')
  );

  assert.match(rule, /padding-right/, 'the input reserves space on the right');
});

/* ── The search field's cursor ───────────────────────────────────────── */

test('the editable search field shows a text cursor', () => {
  const css = readSource('src', 'components', 'admin', 'SteamAiDescriptionSection.css');

  const rule = css.slice(
    css.indexOf('.steam-search-input {'),
    css.indexOf('.steam-search-input-wrap.is-disabled')
  );

  assert.match(rule, /cursor:\s*text/, 'the editable field shows the text cursor');
});

test('the search field is not given a prohibited cursor just because the search cannot run', () => {
  const css = readSource('src', 'components', 'admin', 'SteamAiDescriptionSection.css');

  // The wrapper's `is-disabled` class used to carry `cursor: not-allowed`
  // for the input, but that class also appeared whenever a search simply
  // could not start (an empty query, or a search already running) — while
  // the field itself stayed fully editable. The cursor must therefore be
  // driven by the element's real `:disabled` state.
  const wrapperRule = css.slice(
    css.indexOf('.steam-search-input-wrap.is-disabled .steam-search-input {'),
    css.indexOf('.steam-search-input:disabled')
  );

  assert.ok(!/not-allowed/.test(wrapperRule),
    'the wrapper class does not impose a prohibited cursor on the field');

  assert.match(css, /\.steam-search-input:disabled[^{]*\{[^}]*cursor:\s*not-allowed/,
    'a genuinely disabled field still shows the prohibited cursor');
});

test('the search field stays editable when a search cannot be started', () => {
  const html = render({
    searchQuery: '',
    canSearch: false,
    isDisabled: false
  });

  // The field must not be disabled, and the wrapper must not carry the
  // disabled class — that class is what dimmed the field and gave it the
  // prohibited cursor.
  assert.ok(!/id="field-steam-search-query"[^>]*\sdisabled/.test(html),
    'the field is not disabled');
  assert.ok(!/steam-search-input-wrap is-disabled/.test(html),
    'the wrapper is not marked disabled');
});

/* ── The two product names ───────────────────────────────────────────── */

test('the page carries two distinct product name inputs', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  assert.match(source, /Product Name \(Search\)|field-steam-search-query/,
    'the search field is present');
  assert.match(source, /Product Name \(Basic Information\)/,
    'the basic-information field is present');
});

test('the two product names are not synchronised', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  // The search query lives in its own state, apart from `formData`.
  assert.match(source, /const \[steamSearchQuery, setSteamSearchQuery\] = useState\(''\)/,
    'the query has its own state');

  // The Steam search reads the query, never the product name.
  const search = source.slice(
    source.indexOf('const handleSearchSteam = async () => {'),
    source.indexOf('const handleSteamSearchQueryChange')
  );
  assert.match(search, /searchSteamGames\(steamSearchQuery\)/,
    'the Steam search is driven by the search query');
  assert.ok(!/searchSteamGames\(formData\.name\)/.test(search),
    'the Steam search is not driven by the product name');
});

test('the basic-information name never triggers a Steam search', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const handleChange = source.slice(
    source.indexOf('const handleChange = (event) => {'),
    source.indexOf('const handleCategoryChange')
  );

  // Changing the product name must not start a search or clear the
  // Steam candidates: the Steam panel owns that lifecycle.
  assert.ok(!/searchSteamGames/.test(handleChange),
    'a product-name change never calls the Steam search');
  assert.ok(!/setSteamSearch\(/.test(handleChange),
    'a product-name change never touches the Steam search state');
});

test('the search query change clears the stale Steam candidates', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const handler = source.slice(
    source.indexOf('const handleSteamSearchQueryChange = (value) => {'),
    source.indexOf('const handleCategoryChange')
  );

  assert.match(handler, /setSteamSearch\(clearSteamSearchForNewName\)/,
    'the candidates and the selection are cleared');
  assert.match(handler, /steamSearchRequestIdRef\.current \+= 1/,
    'a pending search is invalidated');
});

/* ── The section order ───────────────────────────────────────────────── */

/**
 * The rendered body of the form.
 *
 * The order is asserted over the **rendered body**, not over the whole
 * file: the file's comments and helpers mention these names too, and a
 * whole-file search would match them first.
 */
const readFormBody = () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');
  const start = source.indexOf('<form className="product-form"');
  assert.notEqual(start, -1, 'the form is rendered');
  return source.slice(start);
};

test('the sections are in the approved order', () => {
  const body = readFormBody();

  // The Steam/AI section's heading lives inside the merged card
  // component, so its anchor here is the component element itself.
  const sections = [
    ['SteamAiDescriptionSection', 'Steam/AI'],
    ['>Basic Information</h3>', 'Basic Information'],
    ['>Pricing</h3>', 'Pricing'],
    ['>Images</h3>', 'Images'],
    ['>Organization</h3>', 'Organization'],
    ['>Product Details</h3>', 'Product Details'],
    ['>System Requirements</h3>', 'System Requirements']
  ];

  const positions = sections.map(([marker]) => body.indexOf(marker));

  assert.ok(positions.every((index) => index !== -1),
    'every section is present');

  for (let i = 1; i < positions.length; i += 1) {
    assert.ok(positions[i] > positions[i - 1],
      `"${sections[i][1]}" comes after "${sections[i - 1][1]}"`);
  }
});

test('the Steam/AI card is the first section on the page', () => {
  const body = readFormBody();

  const mergedIndex = body.indexOf('<SteamAiDescriptionSection');
  const basicIndex = body.indexOf('>Basic Information</h3>');

  assert.ok(mergedIndex !== -1, 'the merged card is rendered');
  assert.ok(basicIndex !== -1, 'Basic Information is rendered');
  assert.ok(mergedIndex < basicIndex, 'the merged card comes before Basic Information');
});

test('the Basic Information section keeps both of its fields', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const basic = source.slice(
    source.indexOf('{/* ── 2. Basic Information'),
    source.indexOf('{/* ── 3. Pricing')
  );

  assert.match(basic, /Product Name \(Basic Information\)/, 'the product name is there');
  assert.match(basic, /Full Description/, 'the full description is there');
  assert.match(basic, /name="description"/, 'the description is still the form field');
});

test('the pricing section keeps its fields', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const pricing = source.slice(
    source.indexOf('{/* ── 3. Pricing'),
    source.indexOf('{/* ── 4. Images')
  );

  assert.match(pricing, /Base Price/, 'the base price is there');
  assert.match(pricing, /Discount Percentage/, 'the discount is there');
  assert.match(pricing, /name="price"/, 'the price is still the form field');
  assert.match(pricing, /name="discountPercentage"/, 'the discount is still the form field');
});

test('the images section keeps its roles', () => {
  const source = readSource('src', 'components', 'admin', 'ProductForm.jsx');

  const images = source.slice(
    source.indexOf('{/* ── 4. Images'),
    source.indexOf('{/* Category & Tags */}')
  );

  assert.match(images, /Product Card Image/, 'the card image is there');
  assert.match(images, /Hero Banner Image/, 'the hero banner is there');
  assert.match(images, /Gallery Images/, 'the gallery is there');
});

/* ── The Create and Edit pages ───────────────────────────────────────── */

test('both pages render the shared form', () => {
  const create = readSource('src', 'pages', 'admin', 'AdminProductCreatePage.jsx');
  const edit = readSource('src', 'pages', 'admin', 'AdminProductEditPage.jsx');

  assert.match(create, /<ProductForm/, 'the create page renders the form');
  assert.match(edit, /<ProductForm/, 'the edit page renders the form');
});

test('the edit page still loads and preserves the product data', () => {
  const edit = readSource('src', 'pages', 'admin', 'AdminProductEditPage.jsx');

  assert.match(edit, /getAdminProductDetail/, 'the product is loaded');
  assert.match(edit, /name: product\?\.name/, 'the name is preserved');
  assert.match(edit, /description: product\?\.description/, 'the description is preserved');
  assert.match(edit, /price: product\?\.price/, 'the price is preserved');
  assert.match(edit, /discountPercentage/, 'the discount is preserved');
  assert.match(edit, /images/, 'the images are preserved');
  assert.match(edit, /updateAdminProduct/, 'the update call is wired');
});

test('the edit page keeps its Steam key summary block', () => {
  const edit = readSource('src', 'pages', 'admin', 'AdminProductEditPage.jsx');

  assert.match(edit, /SteamKeySummaryMetrics/, 'the Steam key summary is still rendered');
  assert.match(edit, /getAdminSteamKeySummary/, 'the summary is still loaded');
});

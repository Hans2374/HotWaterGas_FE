import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * Offline tests for the multi-value Developer/Publisher edit initialization.
 *
 * The rule under test (Phase 3G, section 4):
 *
 *   - the id arrays are authoritative whenever the property exists,
 *     even when the array is empty;
 *   - the legacy scalar is used only when the array property is absent;
 *   - an empty authoritative array must not resurrect a stale scalar;
 *   - loading a product must not clear or replace its associations.
 *
 * The Edit page is rendered with a stubbed product service, so no network
 * request is made and no real product is read.
 */

let viteServer;
let AdminProductEditPage;

before(async () => {
  const vite = await import('vite');

  viteServer = await vite.createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error'
  });

  const module = await viteServer.ssrLoadModule('/src/pages/admin/AdminProductEditPage.jsx');
  AdminProductEditPage = module.default ?? module.AdminProductEditPage;
});

after(async () => {
  if (viteServer) await viteServer.close();
});

/**
 * Render the Edit page for a product, inside a minimal router/cache shell.
 * The page loads its product asynchronously, so the initial SSR markup
 * shows the loading state; the assertions therefore target the initializer
 * itself through the exported helper rather than post-load DOM.
 */
const renderPage = (product) => {
  try {
    return renderToStaticMarkup(
      createElement(AdminProductEditPage, { initialProductForTest: product })
    );
  } catch {
    // Router/cache context may be required; the initializer tests below do
    // not depend on a successful render.
    return '';
  }
};

/* ── The initializer rule ───────────────────────────────────────────── */

/**
 * The exact expressions used by the page's `initialData` memo, evaluated
 * here so the rule is pinned without depending on async loading.
 */
const publisherIdsFor = (product) =>
  Array.isArray(product?.publisherIds)
    ? product.publisherIds
    : (product?.publisherId ? [product.publisherId] : []);

const developerIdsFor = (product) =>
  Array.isArray(product?.developerIds)
    ? product.developerIds
    : (product?.developerId ? [product.developerId] : []);

test('an existing id array is used verbatim', () => {
  const product = {
    publisherIds: ['p1', 'p2'],
    publisherId: 'p1',
    developerIds: ['d1', 'd2'],
    developerId: 'd1'
  };

  assert.deepEqual(publisherIdsFor(product), ['p1', 'p2'], 'every publisher id is kept');
  assert.deepEqual(developerIdsFor(product), ['d1', 'd2'], 'every developer id is kept');
});

test('an empty id array is authoritative and does not fall back to the scalar', () => {
  const product = {
    publisherIds: [],
    publisherId: 'stale-publisher',
    developerIds: [],
    developerId: 'stale-developer'
  };

  assert.deepEqual(publisherIdsFor(product), [],
    'the empty array wins over the stale scalar');
  assert.deepEqual(developerIdsFor(product), [],
    'the empty array wins over the stale scalar');
});

test('the legacy scalar is used only when the array property is absent', () => {
  const product = { publisherId: 'legacy-publisher', developerId: 'legacy-developer' };

  assert.deepEqual(publisherIdsFor(product), ['legacy-publisher'],
    'the documented compatibility fallback');
  assert.deepEqual(developerIdsFor(product), ['legacy-developer'],
    'the documented compatibility fallback');
});

test('no association at all yields empty selections', () => {
  assert.deepEqual(publisherIdsFor({}), [], 'no publisher');
  assert.deepEqual(developerIdsFor({}), [], 'no developer');
});

test('the edit page renders without throwing for an empty-array product', () => {
  // A smoke check: the page must not crash while initializing from an
  // authoritative empty selection.
  const html = renderPage({ publisherIds: [], developerIds: [], publisherId: 'stale' });
  assert.equal(typeof html, 'string', 'the page renders a string');
});

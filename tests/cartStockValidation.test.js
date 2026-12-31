import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Source-anchor tests for cart quantity vs. available-stock validation.
 * The components are not rendered (no DOM harness in this suite); these
 * pin the wiring: product-detail caps quantity by displayed stock and
 * surfaces backend messages, cart enforcement is backend-only (the cart
 * API exposes no stock count, so the cart row must not pretend to cap),
 * the cart-row draft reverts after a rejected update, and the cart page
 * displays backend errors.
 */

const readSource = (...segments) => {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', ...segments), 'utf8');
};

const productDetail = readSource('src', 'pages', 'universal', 'ProductDetailPage.jsx');
const productDetailCss = readSource('src', 'pages', 'universal', 'ProductDetailPage.css');
const cartItemRow = readSource('src', 'components', 'cart', 'CartItemRow.jsx');
const cartPage = readSource('src', 'pages', 'customer', 'Cart.jsx');

test('product detail derives maxQuantity from displayed stock only when positive', () => {
  assert.match(productDetail, /const rawStock = Number\(product\?\.stock\);/);
  assert.match(productDetail, /rawStock > 0 \? Math\.floor\(rawStock\) : null/);
  assert.match(productDetail, /backend revalidates authoritatively/);
});

test('product detail stepper and input are capped at maxQuantity', () => {
  assert.match(productDetail, /Math\.min\(maxQuantity, prev \+ 1\)/);
  assert.match(productDetail, /Math\.min\(maxQuantity, Math\.floor\(next\)\)/);
  assert.match(productDetail, /max=\{maxQuantity \?\? undefined\}/);
  assert.match(productDetail, /disabled=\{maxQuantity !== null && quantity >= maxQuantity\}/);
});

test('product detail preserves minimum quantity of 1', () => {
  assert.match(productDetail, /Math\.max\(1, prev - 1\)/);
  assert.match(productDetail, /Number\.isNaN\(next\) \|\| next < 1/);
});

test('product detail displays the backend add-to-cart message instead of a generic toast', () => {
  assert.match(productDetail, /toast\.error\(apiError\?\.message \|\| "Không thể thêm vào giỏ hàng"\)/);
});

test('product detail keeps zero-stock behaviour via hasStock', () => {
  assert.match(productDetail, /const hasStock = Boolean\(product\?\.hasStock\);/);
  assert.match(productDetail, /if \(!productId \|\| isCartPending \|\| !hasStock\)/);
});

test('cart row does not falsely cap by stock (backend-only enforcement)', () => {
  assert.ok(!/item\.stock/.test(cartItemRow),
    'cart row must not read item.stock — the cart API exposes no stock count');
  assert.ok(!/maxStock/.test(cartItemRow),
    'no inert maxStock cap remains');
  assert.match(cartItemRow, /backend is authoritative/);
});

test('cart row records the pending quantity and reverts the draft when the server quantity does not adopt it', () => {
  assert.match(cartItemRow, /pendingQuantityRef\.current = safeQuantity;/);
  assert.match(cartItemRow, /if \(pendingQuantity !== quantity\) \{\s*setDraftQuantity\(String\(quantity\)\);/s);
});

test('cart page displays the backend quantity-update message', () => {
  assert.match(cartPage, /setPageError\(error\.message \|\| 'Failed to update item quantity\.'\)/);
});

test('recommendation-card add-to-cart displays the backend message with generic fallback', () => {
  assert.match(productDetail, /toast\.error\(e\?\.message \|\| "Không thể thêm vào giỏ hàng"\)/);
});

// ── Dynamic product-detail stock indicator ──────────────────────────────
// The indicator reuses `product.stock` — the same value that caps the
// quantity selector (`maxQuantity`). Thresholds: 0 → danger "Hết key",
// 1–10 → warning "Còn {n} key", >10 → success "Còn {n} key".

const stockBadgeFor = (n) => {
  const availableStock = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  const variant = availableStock === 0
    ? 'out-of-stock'
    : availableStock <= 10
      ? 'low-stock'
      : 'in-stock';
  const text = availableStock === 0 ? 'Hết key' : `Còn ${availableStock} key`;
  return { variant, text };
};

test('stock indicator shows danger "Hết key" at zero stock', () => {
  assert.deepEqual(stockBadgeFor(0), { variant: 'out-of-stock', text: 'Hết key' });
});

test('stock indicator shows warning "Còn 1 key" at stock 1', () => {
  assert.deepEqual(stockBadgeFor(1), { variant: 'low-stock', text: 'Còn 1 key' });
});

test('stock indicator shows warning "Còn 10 key" at stock 10 (upper warning bound)', () => {
  assert.deepEqual(stockBadgeFor(10), { variant: 'low-stock', text: 'Còn 10 key' });
});

test('stock indicator shows success "Còn 11 key" above 10', () => {
  assert.deepEqual(stockBadgeFor(11), { variant: 'in-stock', text: 'Còn 11 key' });
});

test('product detail derives the indicator from the same rawStock as the quantity cap', () => {
  assert.match(productDetail, /const rawStock = Number\(product\?\.stock\);/);
  assert.match(productDetail, /const availableStock = Number\.isFinite\(rawStock\) && rawStock >= 0 \? Math\.floor\(rawStock\) : 0;/);
  assert.match(productDetail, /availableStock === 0\s*\?\s*"out-of-stock"/);
  assert.match(productDetail, /availableStock <= 10\s*\?\s*"low-stock"/);
  assert.match(productDetail, /: "in-stock";/);
  assert.match(productDetail, /availableStock === 0 \? "Hết key" : `Còn \$\{availableStock\} key`;/);
  assert.match(productDetail, /className=\{`product-stock-badge \$\{stockBadgeVariant\}`\}/);
  assert.match(productDetail, /\{stockBadgeText\}/);
  assert.ok(!/Còn hàng/.test(productDetail), 'static "Còn hàng" badge is gone');
});

test('product detail stock badge variants define danger, warning, and success colors', () => {
  assert.match(productDetailCss, /\.product-stock-badge\.out-of-stock\s*\{[^}]*color:\s*#f87171;/s);
  assert.match(productDetailCss, /\.product-stock-badge\.low-stock\s*\{[^}]*color:\s*#fbbf24;/s);
  assert.match(productDetailCss, /\.product-stock-badge\.in-stock\s*\{[^}]*color:\s*#4ade80;/s);
});

// ── Responsive Product Detail layout ────────────────────────────────────
// Desktop (>=1100px) keeps the two-column hero. Tablet (768–1099px) stacks
// gallery above a purchase panel whose cover image sits beside the
// rating/availability info. Mobile (<768px) is single-column with stacked
// CTAs and no page-level horizontal overflow (thumbnails may scroll).

test('desktop hero keeps the two-column production layout by default', () => {
  assert.match(productDetailCss,
    /\.product-detail-hero\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*2\.05fr\)\s*minmax\(0,\s*1fr\);/s);
});

test('tablet breakpoint stacks the hero and places cover beside purchase info', () => {
  assert.match(productDetailCss,
    /@media \(max-width: 1099px\) \{[^@]*?\.product-detail-hero\s*\{\s*grid-template-columns: 1fr;/s);
  assert.match(productDetailCss,
    /\.product-detail-purchase\s*\{[^}]*display: grid;[^}]*grid-template-columns: minmax\(220px, 320px\) minmax\(0, 1fr\);/s);
  assert.match(productDetailCss,
    /\.product-detail-hero-image\s*\{\s*grid-row: 1 \/ -1;/);
  assert.ok(!/@media \(max-width: 1024px\) \{[^@]*?\.product-detail-hero/s.test(productDetailCss),
    'old 1024px stacking breakpoint replaced by the 1099px tablet boundary');
});

test('mobile breakpoint is single-column with stacked full-width CTAs', () => {
  assert.match(productDetailCss,
    /@media \(max-width: 767px\) \{[^@]*?\.product-detail-purchase\s*\{\s*display: block;/s);
  assert.match(productDetailCss,
    /\.product-detail-cta-row\s*\{\s*grid-template-columns: 1fr;/);
  assert.match(productDetailCss,
    /\.product-detail-add-wishlist\s*\{\s*min-width: 0;/);
  assert.match(productDetailCss,
    /\.product-detail-title\s*\{[^}]*font-size: 22px;[^}]*overflow-wrap: break-word;/s);
});

test('tags wrap and thumbnails remain the only horizontal scroller', () => {
  assert.match(productDetailCss,
    /\.product-detail-pills\s*\{[^}]*flex-wrap: wrap;/s);
  assert.match(productDetailCss,
    /\.pdp-gallery-thumbnails\s*\{[^}]*overflow-x: auto;/s);
  assert.match(productDetailCss,
    /\.pdp-gallery-main\s*\{[^}]*aspect-ratio: 16 \/ 9;/s);
});

test('touch devices keep gallery arrows visible', () => {
  assert.match(productDetailCss,
    /@media \(hover: none\) \{\s*\.pdp-gallery-arrow\s*\{\s*opacity: 0\.85;/s);
});

test('quantity cap and add-to-cart restrictions are unchanged by the stock indicator', () => {
  // Cap derivation and enforcement untouched.
  assert.match(productDetail, /const maxQuantity = Number\.isFinite\(rawStock\) && rawStock > 0 \? Math\.floor\(rawStock\) : null;/);
  assert.match(productDetail, /Math\.min\(maxQuantity, prev \+ 1\)/);
  assert.match(productDetail, /max=\{maxQuantity \?\? undefined\}/);
  assert.match(productDetail, /disabled=\{maxQuantity !== null && quantity >= maxQuantity\}/);
  // Out-of-stock purchasing restrictions still driven by hasStock.
  assert.match(productDetail, /if \(!productId \|\| isCartPending \|\| !hasStock\)/);
  assert.match(productDetail, /disabled=\{!hasStock \|\| isCartPending\}/);
});

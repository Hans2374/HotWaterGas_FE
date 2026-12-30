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

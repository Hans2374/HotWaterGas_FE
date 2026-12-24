/**
 * Request shaping and error classification for the asynchronous AI
 * generation job routes.
 *
 * This module is deliberately **dependency-free**: it imports nothing, so
 * it can be exercised offline by the test suite without a bundler, a
 * browser, or a network.
 * The axios call itself lives in `services/aiJobService.js`.
 *
 * ── Contract note ────────────────────────────────────────────────────────────
 * The route is `POST /api/admin/ai-generation-jobs` and its **public**
 * request is deliberately minimal:
 *
 *   { productName: string, steamAppId: number, operationType: string, productId: string|null }
 *
 * The create endpoint writes one row and returns immediately. **No
 * upstream call happens in the request path** — the generation is
 * performed later by the background worker. The browser therefore never
 * waits for a model, and the request body carries no free-text fact
 * block and no upstream URL.
 *
 * ── The Steam App ID normalization is reused, not duplicated ───────────────
 * The App ID range rule has exactly **one** implementation:
 * `normalizeAiDescriptionSteamAppId` in `aiDescriptionRequest.js`. It
 * is imported here rather than copied, so a change to the accepted range
 * can never be applied to one path and missed on the other.
 *
 * ── The operation type ──────────────────────────────────────────────────────
 * `Create` generates a description for a product that does not exist
 * yet; `Edit` regenerates the description of an existing product. The
 * two have different required fields, and the backend enforces the same
 * rule: a `Create` must not carry a product, and an `Edit` must.
 */

import { normalizeAiDescriptionSteamAppId } from './aiDescriptionRequest.js';
import { describeAiJobError } from './aiJobErrorMessages.js';

export { describeAiJobError };

/** The public backend route. React calls the .NET backend only. */
export const AI_JOB_ENDPOINT = '/api/admin/ai-generation-jobs';

/**
 * The maximum product-name length the backend accepts.
 *
 * The same limit the backend enforces (`AiLimits.MaxProductNameLength`).
 */
export const AI_JOB_MAX_PRODUCT_NAME_LENGTH = 200;

/**
 * The two operation types a job can perform.
 */
export const AI_JOB_OPERATION_TYPES = {
  Create: 'Create',
  Edit: 'Edit'
};

/**
 * Whether a value is one of the two accepted operation types.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export const isValidAiJobOperationType = (value) =>
  value === AI_JOB_OPERATION_TYPES.Create || value === AI_JOB_OPERATION_TYPES.Edit;

/**
 * Normalize a product id into the shape the backend expects.
 *
 * A product id is a GUID. The backend binds it into a `Guid?`, so a
 * value that is not a GUID can never address a product; it is
 * normalized to `null` here so the validation can report it rather
 * than letting the backend reject the whole request.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export const normalizeAiJobProductId = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;

  const text = String(value).trim();
  if (!text) return null;

  const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return guidPattern.test(text) ? text.toLowerCase() : null;
};

/**
 * Build the request body.
 *
 * The body carries the product name, the App ID, the operation type and
 * — for an `Edit` — the product id. Nothing else: no price, no image,
 * no Steam key, no customer data, no credential and no internal service
 * token is ever included.
 *
 * @param {object} source
 * @param {string} source.productName
 * @param {number|string|null|undefined} source.steamAppId
 * @param {string} source.operationType
 * @param {string|number|null|undefined} source.productId
 * @returns {{ productName: string, steamAppId: number|null, operationType: string, productId: string|null }}
 */
export const buildAiJobRequest = ({
  productName,
  steamAppId,
  operationType,
  productId
} = {}) => ({
  productName: typeof productName === 'string' ? productName.trim() : '',
  steamAppId: normalizeAiDescriptionSteamAppId(steamAppId),
  operationType: typeof operationType === 'string' && operationType.trim()
    ? operationType.trim()
    : AI_JOB_OPERATION_TYPES.Create,
  productId: normalizeAiJobProductId(productId)
});

/**
 * The sentinel for "the caller deliberately supplied no identity".
 *
 * A retry request that carries no identity is a **positive instruction**
 * to reuse the replaced job's own identity — it is the backend's
 * documented backward-compatible behaviour. It must therefore be
 * requested **explicitly**, never inferred from a field that failed to
 * normalize.
 */
export const AI_JOB_RETRY_IDENTITY_ABSENT = 'absent';

/**
 * The sentinel for "the caller is supplying a replacement identity".
 *
 * The pair must be complete and valid. Anything else is refused before
 * dispatch, so a malformed identity can never be mistaken for a request
 * to reuse the replaced job's identity.
 */
export const AI_JOB_RETRY_IDENTITY_PRESENT = 'identity';

/**
 * Build the retry request body.
 *
 * The body carries the **currently selected** Steam game's identity, so a
 * replacement job is generated for the game the administrator has
 * selected rather than the game the replaced job was generated for.
 *
 * The Steam App ID and the product name are one **atomic identity**:
 * the App ID identifies the Steam app, and the name is the title context
 * the upstream service compares that app's title against. A body that
 * carries one without the other is **incoherent** and the backend
 * rejects it. This helper therefore returns the two fields together and
 * never mixes one supplied field with an absent one.
 *
 * **This helper fails closed.** The backend reads a null/null body as
 * "reuse the replaced job's identity", so an invalid or partial
 * identity must never be normalized into that payload — doing so would
 * silently regenerate the previous game, which is the defect this whole
 * change exists to fix. Only an **explicitly absent** identity may
 * produce it; anything malformed or partial is **refused before
 * dispatch** instead.
 *
 * @param {object} source
 * @param {string} source.productName
 * @param {number|string|null|undefined} source.steamAppId
 * @param {'absent'|'identity'} [source.intent]
 *   `'absent'` (the default) means "the caller has no replacement
 *   identity to send" and yields the legacy null/null payload.
 *   `'identity'` means "the caller is supplying a replacement identity"
 *   and requires a **complete, valid** pair.
 * @returns {{ ok: true, productName: string|null, steamAppId: number|null }
 *   | { ok: false, reason: string }}
 */
export const buildAiJobRetryRequest = ({
  productName,
  steamAppId,
  intent = AI_JOB_RETRY_IDENTITY_ABSENT
} = {}) => {
  const rawAppId = steamAppId;
  const rawName = typeof productName === 'string' ? productName.trim() : '';

  // Did the caller supply an App ID **at all**? This is checked against
  // the **raw** value, before normalization, because normalization maps
  // a malformed App ID and an absent one onto the same `null`. Only the
  // raw value can tell "not supplied" from "supplied but unusable".
  const appIdSupplied = rawAppId !== null && rawAppId !== undefined && rawAppId !== '';
  const nameSupplied = typeof productName === 'string' && productName.trim() !== '';

  // ── An unknown intent is refused ─────────────────────────────────────
  //
  // The intent is the only thing that separates "no identity" from
  // "an unusable identity", so an intent the helper does not recognise
  // cannot be interpreted at all. It is refused — never defaulted.
  if (intent !== AI_JOB_RETRY_IDENTITY_ABSENT && intent !== AI_JOB_RETRY_IDENTITY_PRESENT) {
    return {
      ok: false,
      reason: 'The retry request does not declare a valid identity intent.'
    };
  }

  // ── Intent 1: the caller deliberately supplies no identity ──────────
  //
  // The legacy payload is produced **only** here, and only when the
  // caller asked for it. Nothing else may reach this return.
  if (intent === AI_JOB_RETRY_IDENTITY_ABSENT) {
    // A supplied identity combined with an absent intent is
    // **contradictory**: the caller says "there is nothing to send" while
    // sending something. The backend would read the legacy payload as
    // "reuse the replaced job's identity" and silently regenerate the
    // previous game — the very defect this change exists to fix. The
    // contradiction is refused rather than resolved in either
    // direction.
    if (appIdSupplied || nameSupplied) {
      return {
        ok: false,
        reason: 'The retry request supplies an identity while declaring it absent.'
      };
    }

    return { ok: true, productName: null, steamAppId: null };
  }

  // ── Intent 2: the caller is supplying a replacement identity ───────
  //
  // Both halves must be present and valid. A failure here is **refused**,
  // never normalized away, because the only payload the backend would
  // accept from a partial identity is the legacy one — and sending that
  // would regenerate the previous game.
  if (!appIdSupplied && !nameSupplied) {
    // Neither half was supplied, yet the caller asked for an identity.
    // That is a caller bug, not a legacy request: the legacy request
    // would have used the explicit `'absent'` intent.
    return {
      ok: false,
      reason: 'Select a Steam game before generating a description.'
    };
  }

  if (!appIdSupplied) {
    // A name with no App ID is an incomplete pair.
    return {
      ok: false,
      reason: 'A Steam App ID is required alongside the product name.'
    };
  }

  const normalizedAppId = normalizeAiDescriptionSteamAppId(rawAppId);

  if (normalizedAppId === null) {
    // The App ID was supplied but is malformed or out of range. It is
    // refused — it is **not** treated as absent, and the legacy payload
    // is **not** substituted.
    return {
      ok: false,
      reason: 'Select a valid Steam game before generating a description.'
    };
  }

  if (!nameSupplied) {
    // An App ID with no usable name is an incomplete pair.
    return {
      ok: false,
      reason: 'A product name is required alongside the Steam App ID.'
    };
  }

  return { ok: true, productName: rawName, steamAppId: normalizedAppId };
};

/**
 * Validate that a retry request body may be dispatched.
 *
 * Mirrors the builder's fail-closed rule: only an explicitly absent
 * identity — the legacy backward-compatible request — may produce the
 * null/null payload. An invalid or partial identity is refused here, so
 * it can never be sent and can never be mistaken for a request to reuse
 * the replaced job's identity.
 *
 * @param {object} body
 * @returns {{ ok: boolean, reason: string }}
 */
export const validateAiJobRetryRequest = (body = {}) => {
  if (body?.ok === false) {
    return { ok: false, reason: body.reason ?? '' };
  }

  if (body?.ok !== true) {
    return { ok: false, reason: 'The retry request could not be built.' };
  }

  const appId = body.steamAppId;
  const name = body.productName;

  // The legacy payload: both halves absent. Legal, and only reachable
  // through the explicit `'absent'` intent.
  if (appId === null && name === null) {
    return { ok: true, reason: '' };
  }

  // Anything else must be a complete, valid pair.
  if (appId === null || name === null) {
    return { ok: false, reason: 'The retry request carries an incomplete identity.' };
  }

  if (normalizeAiDescriptionSteamAppId(appId) === null) {
    return { ok: false, reason: 'The retry request carries an invalid Steam App ID.' };
  }

  if (typeof name !== 'string' || name.trim() === '') {
    return { ok: false, reason: 'The retry request carries an invalid product name.' };
  }

  return { ok: true, reason: '' };
};

/**
 * Decide whether the request may be sent.
 *
 * The rules follow the backend's own:
 *
 *   * the operation type must be one of the two accepted values;
 *   * a `Create` requires a product name (the backend reads the name
 *     from the request for a `Create`);
 *   * an `Edit` requires a product id (the backend reads the name from
 *     the product row for an `Edit`, so the client does not need one);
 *   * the Steam App ID must satisfy the shared range rule.
 *
 * @param {object} source
 * @param {string} source.productName
 * @param {number|string|null|undefined} source.steamAppId
 * @param {string} source.operationType
 * @param {string|number|null|undefined} source.productId
 * @returns {{ ok: boolean, reason: string }}
 */
export const validateAiJobRequest = ({
  productName,
  steamAppId,
  operationType,
  productId
} = {}) => {
  const operation = typeof operationType === 'string' && operationType.trim()
    ? operationType.trim()
    : AI_JOB_OPERATION_TYPES.Create;

  if (!isValidAiJobOperationType(operation)) {
    return {
      ok: false,
      reason: 'The operation type must be either "Create" or "Edit".'
    };
  }

  const name = typeof productName === 'string' ? productName.trim() : '';

  if (operation === AI_JOB_OPERATION_TYPES.Create) {
    if (!name) {
      return {
        ok: false,
        reason: 'Select a game first before generating a description.'
      };
    }

    if (name.length > AI_JOB_MAX_PRODUCT_NAME_LENGTH) {
      return {
        ok: false,
        reason: `The game name is too long. Keep it under ${AI_JOB_MAX_PRODUCT_NAME_LENGTH} characters.`
      };
    }
  }

  if (operation === AI_JOB_OPERATION_TYPES.Edit && normalizeAiJobProductId(productId) === null) {
    return {
      ok: false,
      reason: 'A game product is required to regenerate an existing description.'
    };
  }

  if (normalizeAiDescriptionSteamAppId(steamAppId) === null) {
    return {
      ok: false,
      reason: 'Select a Steam game first. The description is generated from the Steam store description.'
    };
  }

  return { ok: true, reason: '' };
};

/**
 * The AI generation job's **error message map** — one implementation,
 * shared by every caller.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 * The status→message mapping used to exist **twice**: once in
 * `utils/aiJobRequest.js` (used by the production service layer) and
 * once in `utils/aiJobState.js` (used only by the test suite). The two
 * copies had already **diverged**: the request module carried a `202`
 * branch — a `202 Accepted` cancellation acknowledgement is a
 * **success**, not a failure, and must never be described as an error —
 * while the state module did not, and fell through to the generic
 * default.
 *
 * Two copies of one contract is two places to maintain, and the
 * divergence is the proof that it already had gone wrong. The map now
 * lives here, once, and both modules import it.
 *
 * ── Why this module is separate ───────────────────────────────────────────
 * Both consumers of the map are deliberately **dependency-free** modules:
 *
 *   * `utils/aiJobRequest.js` imports nothing but the shared Steam App ID
 *     normalizer, so it can be exercised offline without a bundler;
 *   * `utils/aiJobState.js` imports **nothing at all**, so the whole job
 *     lifecycle can be exercised offline without a bundler, a browser, a
 *     network or a DOM.
 *
 * A module that both of them may import without breaking either of
 * their guarantees has to be dependency-free itself. That is the whole
 * reason the map is its own module rather than living in either of
 * them.
 *
 * ── The contract ───────────────────────────────────────────────────────────
 * The backend already sanitises its own error bodies, so the backend's
 * `message` is preferred when present. The fallbacks below cover the
 * cases where the body was empty or carried no message.
 *
 * The statuses follow the S3 contract:
 *
 *   202 the cancellation was accepted but is not yet terminal — **not an
 *      error**, so it never reaches this map as a failure
 *   400 invalid request
 *   401 the admin's session expired
 *   403 the caller is not an Admin
 *   404 the job does not exist, or does not belong to this Admin
 *   409 the Admin already has an active job, or the job is not eligible
 *   413 the request exceeded the upstream size limit
 *   422 the request was rejected as invalid
 *   429 the upstream is rate-limiting
 *   500 the server hit an unexpected problem
 *   502 the upstream service failed
 *   503 the feature is disabled or unconfigured
 *   504 the upstream timed out
 *   0   the request never reached the server
 */

/**
 * Map an HTTP status onto a message the administrator can act on.
 *
 * @param {number} status
 * @param {string} fallbackMessage
 * @returns {string}
 */
export const describeAiJobError = (status, fallbackMessage) => {
  switch (status) {
    case 202:
      // The cancellation of a processing job is acknowledged with 202:
      // the request is accepted, but the cancellation is not yet
      // terminal. It is a **success**, not a failure, so it never
      // reaches this mapper in practice — but if it ever did, it must
      // not be described as an error.
      return fallbackMessage || 'The request was accepted.';
    case 400:
      return fallbackMessage
        || 'The request was rejected. Check the product name, the Steam game and the operation.';
    case 401:
      return 'Your session has expired. Sign in again to manage AI description jobs.';
    case 403:
      return 'You do not have permission to manage AI description jobs.';
    case 404:
      return fallbackMessage
        || 'The job could not be found. It may have expired or belong to another administrator.';
    case 409:
      return fallbackMessage
        || 'You already have a description generation in progress. Cancel it before starting another.';
    case 413:
      return 'The request is too large to process. Shorten the product name and try again.';
    case 422:
      return 'The request was rejected as invalid. Check the job details and try again.';
    case 429:
      return 'The AI description service is busy right now. Please wait and try again.';
    case 500:
      return 'The server hit an unexpected problem. Please try again.';
    case 502:
      return 'The AI description service could not be reached. Please try again in a moment.';
    case 503:
      return fallbackMessage
        || 'The AI description service is currently disabled.';
    case 504:
      return 'The AI description service took too long to respond. You can try again.';
    case 0:
      return 'Network error. Please check your backend connection.';
    default:
      return fallbackMessage || 'The AI description job request failed. Please try again.';
  }
};

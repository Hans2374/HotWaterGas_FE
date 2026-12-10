/**
 * The AI translation **draft** lifecycle — pure state transitions.
 *
 * This module is deliberately **dependency-free**, so the whole lifecycle
 * can be exercised offline by the test suite without a DOM, a
 * browser, or a network — exactly like `utils/steamSearchState.js`.
 *
 * ── What this module owns, and what it does not ────────────────────────────
 * The generation is now **asynchronous**: the browser submits a job and
 * the backend performs the generation later. The request transitions —
 * the submission, its success and its failure — therefore belong to the
 * **job's** lifecycle, and they live in `utils/aiJobState.js`.
 *
 * What stays here is the **draft**: the text the administrator edits,
 * the replacement confirmation and the discard. Those rules are
 * unchanged, because the asynchronous model did not alter them.
 *
 * ── The rules this module owns ────────────────────────────────────────────
 * The interesting rules of this feature are all about *when* state may
 * change:
 *
 *   * a draft lives apart from the product form, and reaches it only
 *     through an explicit apply;
 *   * an edited draft must never be replaced without a confirmation;
 *   * a **retry** replaces the edited draft just as surely as a
 *     regeneration does, so it needs the same confirmation — and the
 *     confirmation must remember *which* action was asked for;
 *   * a **permanent discard** deletes the saved translation from the
 *     server, so it is confirmed too — the action cannot be undone;
 *   * a response for an old product name or an old Steam selection must
 *     never replace the current draft;
 *   * a discarded draft must leave the product form exactly as it was.
 *
 * There is deliberately **no platform choice** in this module. Steam is
 * the source of platform information, so the retrieved list is
 * authoritative and is resolved when the result is applied — there is
 * no administrator decision to record, and therefore no state to keep.
 *
 * Expressing those rules as pure functions — rather than as scattered
 * `setState` calls inside a component — is what makes them verifiable
 * without a DOM. The component owns the state and the request-id ref;
 * this module owns the rules.
 */

/**
 * The initial draft state.
 *
 * @returns {{
 *   translation: object|null,
 *   text: string,
 *   isConfirmingReplace: boolean,
 *   isConfirmingDiscard: boolean
 * }}
 */
export const createAiDescriptionState = () => ({
  translation: null,
  text: '',
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * Decide whether a response may still be applied.
 *
 * A response is stale when it belongs to a request that is no longer the
 * latest one — because a newer translation started, because the product
 * name changed, because a different Steam candidate was selected, or
 * because the draft was discarded.
 *
 * @param {number} responseRequestId The id the request was issued with.
 * @param {number} currentRequestId  The id of the latest issued request.
 * @returns {boolean} True when the response must be discarded.
 */
export const isStaleAiDescriptionResponse = (responseRequestId, currentRequestId) =>
  responseRequestId !== currentRequestId;

/**
 * A translation was installed as the draft.
 *
 * This is a *draft* transition, not a request transition: it says what
 * the draft becomes, and it never says how the result was obtained. The
 * request's own transitions live in `utils/aiJobState.js`.
 *
 * @param {object} state
 * @param {object} translation The translation response.
 * @param {string} text The translated text.
 * @returns {object} The next state.
 */
export const installAiDescriptionTranslation = (state, translation, text) => ({
  ...state,
  translation,
  text: typeof text === 'string' ? text : '',
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * The draft was discarded.
 *
 * Everything about the translation is cleared. The product form is not
 * touched by this transition at all — discarding a draft leaves the form
 * exactly as it was.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const discardAiDescription = (state) => ({
  ...state,
  translation: null,
  text: '',
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * The administrator edited the translated text.
 *
 * @param {object} state
 * @param {string} text The edited text.
 * @returns {object} The next state.
 */
export const editAiDescriptionText = (state, text) => ({
  ...state,
  text: typeof text === 'string' ? text : ''
});

/**
 * Ask for confirmation before replacing an edited draft.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const requestAiDescriptionReplaceConfirmation = (state) => ({
  ...state,
  isConfirmingReplace: true,
  isConfirmingDiscard: false
});

/**
 * Ask for confirmation before permanently discarding the saved draft.
 *
 * The discard deletes the translation from the server, and it cannot be
 * undone. It is therefore confirmed, and the confirmation states what
 * is lost and what is kept.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const requestAiDescriptionDiscardConfirmation = (state) => ({
  ...state,
  isConfirmingReplace: false,
  isConfirmingDiscard: true
});

/**
 * The administrator declined to replace the edited draft.
 *
 * The draft and its edits are untouched.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const cancelAiDescriptionReplaceConfirmation = (state) => ({
  ...state,
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * The administrator declined the permanent discard.
 *
 * The draft, its edits and the persisted translation all survive. The
 * request is never sent when the confirmation is declined.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const cancelAiDescriptionDiscardConfirmation = (state) => ({
  ...state,
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * The administrator confirmed the replacement.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const confirmAiDescriptionReplace = (state) => ({
  ...state,
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

/**
 * The administrator confirmed the permanent discard.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const confirmAiDescriptionDiscard = (state) => ({
  ...state,
  isConfirmingReplace: false,
  isConfirmingDiscard: false
});

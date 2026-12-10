/**
 * The asynchronous AI generation job lifecycle — pure state transitions.
 *
 * This module is deliberately **dependency-free**, so the whole lifecycle
 * can be exercised offline by the test suite without a bundler, a
 * browser, a network, or a DOM — exactly like `utils/aiDescriptionState.js`.
 *
 * ── The dependencies ───────────────────────────────────────────────────────
 * The module imports two things, and **both of them are themselves
 * dependency-free**:
 *
 *   * `utils/aiJobErrorMessages.js` — the status→message map, which
 *     used to be duplicated here and in `utils/aiJobRequest.js`. The
 *     copies had already diverged, so the map now lives in one place;
 *   * `utils/aiJobRequest.js` — for the product-id normalizer, so the
 *     product identity is compared with the very same rule the request
 *     builder uses.
 *
 * Neither module reaches outside `utils/`, so this module can still be
 * exercised offline by the test suite without a bundler, a browser, a
 * network or a DOM — exactly like `utils/aiDescriptionState.js`.
 *
 * ── Why the synchronous model needed a new state machine ───────────────────
 * The retired synchronous flow had exactly one interesting rule: a
 * failed translation must not destroy an existing draft. The
 * asynchronous model adds three more, and each of them has a failure
 * mode that only shows up under concurrency:
 *
 *   * the **server** owns the job's state, and the client owns the
 *     *edited* draft. A REST refetch returns the server's copy of the
 *     draft, which does not contain the administrator's unsaved edits —
 *     so a refetch must not overwrite local text while the local text is
 *     dirty;
 *   * the **notification channel is a hint**, not an event stream. A
 *     notification only ever *triggers* a REST fetch; it never carries
 *     the authoritative state, and it never carries the draft;
 *   * a **terminal job never returns to an active state**, and the
 *     backend owns that transition — so the client only ever *reflects*
 *     a status the server reported.
 *
 * Expressing those rules as pure functions — rather than as scattered
 * `setState` calls inside a component — is what makes them verifiable
 * without a DOM. The context owns the state and the timers; this module
 * owns the rules.
 *
 * ── The state shape ────────────────────────────────────────────────────────
 * The fields below mirror the backend's `AiGenerationJobResponse` (the
 * S3 contract) for the *metadata*, and add the two purely client-side
 * concepts the asynchronous model needs:
 *
 *   * `editedDraft` — the administrator's local working copy of the
 *     draft. It is authoritative only until the server confirms a save.
 *   * `editedDraftDirty` — whether that local copy differs from what the
 *     server has. It is the flag that protects unsaved edits from a
 *     REST refetch.
 *   * `discardError` — the failure of a **permanent** draft discard. It
 *     is kept apart from the generic `error` because it means something
 *     different: the draft is still on screen and still on the server.
 */

import { describeAiJobError } from './aiJobErrorMessages.js';
import { normalizeAiJobProductId } from './aiJobRequest.js';

export { describeAiJobError };

/* ── The status vocabulary ───────────────────────────────────────────────── */

/**
 * The literal status values a job can hold.
 *
 * These are plain strings, not an enum, and they match the backend's
 * `AiGenerationJobStatuses` exactly. The backend's database CHECK
 * constraint closes the vocabulary, and the client mirrors it rather
 * than inventing a second one.
 */
export const AI_JOB_STATUSES = {
  Queued: 'Queued',
  Processing: 'Processing',
  Completed: 'Completed',
  Failed: 'Failed',
  Cancelled: 'Cancelled'
};

/**
 * The literal stage values a job can report.
 *
 * In Phase 1 the backend never advances past `FetchingData`; the stage
 * describes the backend's own activity, not the model's. `Generating`
 * and `Regenerating` are reserved, and the renderer treats them
 * defensively rather than assuming they occur.
 */
export const AI_JOB_STAGES = {
  FetchingData: 'FetchingData',
  Generating: 'Generating',
  Regenerating: 'Regenerating'
};

/**
 * The literal operation types a job can perform.
 */
export const AI_JOB_OPERATION_TYPES = {
  Create: 'Create',
  Edit: 'Edit'
};

/**
 * The draft-save state the UI shows.
 *
 * `idle` — nothing to save.
 * `saving` — a save is in flight.
 * `saved` — the last save succeeded.
 * `error` — the last save failed; the client is retrying.
 */
export const AI_DRAFT_SAVE_STATES = {
  Idle: 'idle',
  Saving: 'saving',
  Saved: 'saved',
  Error: 'error'
};

/**
 * The statuses that mean the job occupies its Admin's one-active-job slot.
 */
export const AI_JOB_ACTIVE_STATUSES = [AI_JOB_STATUSES.Queued, AI_JOB_STATUSES.Processing];

/**
 * The statuses that mean the job has reached a terminal state and can no
 * longer change.
 */
export const AI_JOB_TERMINAL_STATUSES = [
  AI_JOB_STATUSES.Completed,
  AI_JOB_STATUSES.Failed,
  AI_JOB_STATUSES.Cancelled
];

/**
 * The labels the single generation control can carry.
 *
 * The control is labelled by what the administrator is **doing**, not by
 * the job's own vocabulary: "Generate" for a first translation, and
 * "Regenerate" for a replacement of one that already exists.
 */
export const AI_GENERATION_BUTTON_LABELS = {
  Generate: 'Generate Translation',
  Regenerate: 'Regenerate Translation',
  Translating: 'Translating...',
  Cancelling: 'Cancelling...'
};

/**
 * How many times the client re-fetches a job while waiting for a
 * cancellation to be confirmed terminal.
 *
 * The wait is bounded so a backend that never confirms the terminal
 * state cannot leave the client polling forever. After the bound is
 * reached, the ordinary polling fallback takes over: the job is still
 * tracked, and the polling loop keeps it up to date.
 */
export const AI_JOB_CANCEL_RECONCILE_ATTEMPTS = 60;

/**
 * The delay between two post-cancellation reconciliation attempts, in
 * milliseconds.
 */
export const AI_JOB_CANCEL_RECONCILE_INTERVAL_MS = 1000;

/* ── The initial state ───────────────────────────────────────────────────── */

/**
 * The initial job state.
 *
 * @returns {{
 *   jobId: string|null,
 *   operationType: string|null,
 *   steamAppId: number|null,
 *   productId: string|null,
 *   productName: string,
 *   status: string|null,
 *   stage: string|null,
 *   progressMessage: string,
 *   attemptCount: number,
 *   cancelRequested: boolean,
 *   lastSuccessfulTranslation: object|null,
 *   lastSuccessfulProductName: string,
 *   nextAttemptAt: string|null,
 *   error: { status: number, message: string }|null,
 *   errorCode: string|null,
 *   errorMessage: string|null,
 *   translation: object|null,
 *   editedDraft: string,
 *   editedDraftDirty: boolean,
 *   isSubmitting: boolean,
 *   isCancelling: boolean,
 *   isRestoring: boolean,
 *   isSavingDraft: boolean,
 *   isDiscardingDraft: boolean,
 *   discardError: { status: number, message: string }|null,
 *   draftSaveState: string,
 *   startedAt: string|null,
 *   completedAt: string|null,
 *   createdAt: string|null,
 *   updatedAt: string|null
 * }}
 */
export const createAiJobState = () => ({
  jobId: null,
  operationType: null,
  steamAppId: null,
  productId: null,
  productName: '',
  status: null,
  stage: null,
  progressMessage: '',
  attemptCount: 0,
  cancelRequested: false,
  lastSuccessfulTranslation: null,
  lastSuccessfulProductName: '',
  nextAttemptAt: null,
  error: null,
  errorCode: null,
  errorMessage: null,
  translation: null,
  editedDraft: '',
  editedDraftDirty: false,
  isSubmitting: false,
  isCancelling: false,
  isRestoring: false,
  isSavingDraft: false,
  isDiscardingDraft: false,
  discardError: null,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle,
  startedAt: null,
  completedAt: null,
  createdAt: null,
  updatedAt: null
});

/* ── Helpers ─────────────────────────────────────────────────────────────── */

/**
 * Whether a status is one of the two active statuses.
 *
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export const isActiveAiJobStatus = (status) =>
  AI_JOB_ACTIVE_STATUSES.includes(status);

/**
 * Whether a status is one of the three terminal statuses.
 *
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export const isTerminalAiJobStatus = (status) =>
  AI_JOB_TERMINAL_STATUSES.includes(status);

/**
 * Whether the state currently tracks an active job.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const hasActiveAiJob = (state) =>
  isActiveAiJobStatus(state?.status);

/**
 * Whether the tracked job has reached a terminal state.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const isTerminalAiJob = (state) =>
  isTerminalAiJobStatus(state?.status);

/**
 * Whether a cancellation is **pending** — requested, but not yet
 * confirmed terminal.
 *
 * ── Why this is not the raw `cancelRequested` flag ─────────────────────────
 * The backend's `CancelRequested` flag is **durable**: once a
 * cancellation has been requested it stays set on the row, even after the
 * job has reached the terminal `Cancelled` state. The flag therefore
 * answers "has a cancellation ever been requested for this job?", and
 * **not** "is a cancellation in flight right now?".
 *
 * Conflating the two is what produced two distinct bugs:
 *
 *   * the Generate control stayed disabled **forever** after a
 *     cancellation had been confirmed terminal, because the flag was
 *     still set — and the flag was never cleared;
 *   * the button showed a "cancelling" label for a job that had already
 *     been cancelled, because the flag was still set.
 *
 * A cancellation is pending only while the job is **still active** — the
 * upstream request is still in flight and the backend has not yet
 * confirmed a terminal state. Once the job is terminal the cancellation
 * has been *completed*, and the two must never be confused.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const isAiJobCancellationPending = (state) => {
  if (!state?.cancelRequested) return false;
  // A terminal job has already resolved its cancellation. The flag is
  // still set on the row, but nothing is pending any more.
  if (isTerminalAiJobStatus(state?.status)) return false;
  return true;
};

/**
 * Whether a **successful** translation exists for this Admin.
 *
 * ── Why the existence of a translation is tracked separately ─────────────
 * The button's label depends on whether a successful translation
 * **exists**, and that must never be inferred from the *latest* job's
 * status alone. The two are genuinely different facts:
 *
 *   * the **latest job** may be a failed regeneration, a cancelled
 *     regeneration, or a brand new queued job;
 *   * the **last successful translation** may still be perfectly good
 *     and still on screen.
 *
 * Inferring one from the other produces the wrong label in four of the
 * eight documented states:
 *
 *   * a failed **regeneration** leaves the previous successful
 *     translation in place — the label must still say "Regenerate",
 *     even though the latest job failed;
 *   * a cancelled **regeneration** is the same case;
 *   * a **first** generation that failed or was cancelled leaves no
 *     successful translation at all — the label must say "Generate",
 *     even though a job exists.
 *
 * The successful translation is therefore remembered separately, and it
 * survives a failed or cancelled attempt.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const hasSuccessfulAiJobTranslation = (state) => {
  // The remembered translation is the authoritative answer.
  if (state?.lastSuccessfulTranslation) return true;

  // A job that is currently showing a translation is showing a
  // successful one: only a `Completed` job carries a translation.
  if (state?.translation && state?.status === AI_JOB_STATUSES.Completed) {
    return true;
  }

  return false;
};

/**
 * Derive the single generation control's label and enabled state.
 *
 * ── The eight documented states ────────────────────────────────────────────
 * | Condition                                        | Label                  | Enabled |
 * |---------------------------------------------------|------------------------|---------|
 * | No successful translation; idle                   | Generate Translation   | Yes     |
 * | Successful translation exists                    | Regenerate Translation | Yes     |
 * | Generation running                               | Translating...         | No      |
 * | Cancellation pending                             | Cancelling...          | No      |
 * | First generation failed                           | Generate Translation   | Yes     |
 * | First generation cancelled                        | Generate Translation   | Yes     |
 * | Regeneration failed, previous translation retained | Regenerate Translation | Yes     |
 * | Regeneration cancelled, previous translation kept  | Regenerate Translation | Yes     |
 *
 * ── The order of the checks is load-bearing ───────────────────────────────
 * The **cancellation pending** check comes before the **running** check,
 * because a job that is being cancelled is *also* still running: the
 * upstream request has not returned yet. The cancellation is the more
 * specific fact, and the administrator needs to see it.
 *
 * The **running** check comes before the existence check, because a
 * regeneration that is still running must not be described by the
 * translation it has not produced yet.
 *
 * ── The existence check comes last ────────────────────────────────────────
 * By the time it is reached the job is neither running nor being
 * cancelled, so the question is the only one left: is there a
 * successful translation to replace? The answer decides between the two
 * labels, and the control is always enabled in this branch — the
 * backend's own eligibility rules are enforced separately, by
 * `canSubmitAiJob` and `resolveAiJobGenerationAction`.
 *
 * @param {object} state
 * @returns {{
 *   label: string,
 *   disabled: boolean,
 *   cancellationPending: boolean,
 *   running: boolean,
 *   hasSuccessfulTranslation: boolean
 * }}
 */
export const resolveAiJobGenerationButton = (state) => {
  // ── 1. A cancellation that has not been confirmed terminal ─────────────
  //
  // The upstream request is still in flight, so the control is disabled
  // and the label says the cancellation is in progress. This is
  // deliberately distinct from a *completed* cancellation.
  if (isAiJobCancellationPending(state)) {
    return {
      label: AI_GENERATION_BUTTON_LABELS.Cancelling,
      disabled: true,
      cancellationPending: true,
      running: true,
      hasSuccessfulTranslation: hasSuccessfulAiJobTranslation(state)
    };
  }

  // ── 2. A generation that is running ────────────────────────────────────
  if (hasActiveAiJob(state)) {
    return {
      label: AI_GENERATION_BUTTON_LABELS.Translating,
      disabled: true,
      cancellationPending: false,
      running: true,
      hasSuccessfulTranslation: hasSuccessfulAiJobTranslation(state)
    };
  }

  // ── 3. Idle, failed or cancelled ───────────────────────────────────────
  //
  // The only remaining question is whether a successful translation
  // exists. A first generation that failed or was cancelled leaves
  // none, so the label says "Generate"; a failed or cancelled
  // *regeneration* keeps the previous one, so the label says
  // "Regenerate".
  const hasTranslation = hasSuccessfulAiJobTranslation(state);

  return {
    label: hasTranslation
      ? AI_GENERATION_BUTTON_LABELS.Regenerate
      : AI_GENERATION_BUTTON_LABELS.Generate,
    disabled: false,
    cancellationPending: false,
    running: false,
    hasSuccessfulTranslation: hasTranslation
  };
};

/**
 * Whether an incoming job response is **older** than the one the client
 * already has.
 *
 * ── Why the guard exists ──────────────────────────────────────────────────
 * Four things can fetch a job concurrently: the initial restoration, a
 * SignalR notification, a reconnect and a polling tick. A response for
 * an **older** job can therefore arrive after a **newer** job has
 * already been installed — and installing it would replace the newer
 * job's result with the older job's, which is exactly the "a late
 * response from an older job overwrites a newer successful draft" bug.
 *
 * The guard compares the two jobs' creation timestamps. It is a
 * **monotonicity** guard, not an identity guard: a response for the
 * *same* job is always accepted (that is an ordinary polling tick),
 * and a response for a **different** job is accepted only when it is
 * newer than the job the client is tracking.
 *
 * @param {object} state
 * @param {object} incomingJob The job, as the backend returned it.
 * @returns {boolean} True when the response must be discarded.
 */
export const isStaleAiJobResponse = (state, incomingJob) => {
  const incomingJobId = incomingJob?.id ?? incomingJob?.jobId ?? null;
  if (!incomingJobId) return false;

  // The same job: an ordinary refetch. Never stale.
  if (incomingJobId === state?.jobId) return false;

  // The client tracks no job: there is nothing to be stale against.
  if (!state?.jobId) return false;

  const incomingCreatedAt = Date.parse(incomingJob?.createdAt ?? '');
  const currentCreatedAt = Date.parse(state?.createdAt ?? '');

  // A timestamp that cannot be read is not evidence of staleness. The
  // response is accepted, and the ordinary replacement rules apply.
  if (Number.isNaN(incomingCreatedAt) || Number.isNaN(currentCreatedAt)) {
    return false;
  }

  return incomingCreatedAt < currentCreatedAt;
};

/**
 * Whether a new job may be submitted.
 *
 * A new job may be submitted only when there is **no active job** and no
 * cancellation is still awaiting the backend's terminal confirmation.
 *
 * The second condition matters: a cancel request against a *processing*
 * job only marks the job cancel-requested — the backend keeps the
 * upstream request in flight until it genuinely returns. Issuing a new
 * job in that window would collide with the backend's one-active-job
 * rule, so the UI keeps the Generate control disabled until the
 * cancellation is confirmed terminal.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const canSubmitAiJob = (state) => {
  if (hasActiveAiJob(state)) return false;
  if (state?.isCancelling) return false;
  if (isAiJobCancellationPending(state)) return false;
  return true;
};

/**
 * Whether the Steam search results list must be hidden.
 *
 * ── Why the list is hidden at all ──────────────────────────────────────────
 * The results list is the only control that changes the **selected Steam
 * game**, and the selected game is the *source* of a running generation.
 * Changing it while a generation is in flight would be incoherent: the
 * administrator would be looking at a generation for Game A while the
 * panel claimed Game B was the source. So the list is hidden for the
 * duration of the operation.
 *
 * ── Why this is derived, never timed ───────────────────────────────────────
 * The visibility is derived from the **actual job lifecycle state**, and
 * never from a timeout or a delay. A timeout would restore the list at a
 * moment unrelated to the job's real state — either too early (the
 * generation is still running) or too late (the generation has finished
 * and the administrator is left staring at a hidden list). The lifecycle
 * state is the only fact that knows when the operation is over.
 *
 * ── The pending cancellation is still an operation ─────────────────────────
 * A cancellation request that has **not** been confirmed terminal means
 * the upstream request is still in flight. The job is still active, so
 * the list stays hidden. Restoring it merely because the cancel endpoint
 * answered `202 Accepted` would be wrong: the request was only
 * *recorded*, and the operation is still running.
 *
 * ── The terminal states restore the list ───────────────────────────────────
 * `Completed`, `Failed` and `Cancelled` are all terminal, and all three
 * restore the list — including `Failed` and `Cancelled`, where there is
 * no successful draft to show but the administrator may well want to
 * pick a different game and try again.
 *
 * @param {object} state
 * @returns {boolean} True when the results list must be hidden.
 */
export const shouldHideSteamSearchResults = (state) => {
  // A job is running.
  if (hasActiveAiJob(state)) return true;

  // A cancellation has been requested but the backend has not yet
  // confirmed a terminal state: the upstream request is still in flight,
  // so the operation is still active.
  if (isAiJobCancellationPending(state)) return true;

  // The cancel request itself is still in flight.
  if (state?.isCancelling) return true;

  // A job has reached a terminal state — `Completed`, `Failed` or
  // `Cancelled` — or there is no job at all. Either way the operation is
  // over and the list is restored.
  return false;
};

/**
 * Whether the current job is eligible for a manual retry.
 *
 * A retry creates a *new* job, so it is only offered for a job that has
 * reached a terminal state.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const canRetryAiJob = (state) =>
  isTerminalAiJobStatus(state?.status);

/**
 * Decide how the single generation control must act.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * The admin UI exposes exactly **one** generation action, labelled
 * "Regenerate Translation". It has to cover three situations:
 *
 *   * there is **no** job at all — the administrator wants a first
 *     translation;
 *   * there is a **terminal** job (completed, failed or cancelled) —
 *     the administrator wants another attempt;
 *   * there is an **active** job — the control must not start anything.
 *
 * ── The two terminal situations differ in the endpoint they use ───────────
 * A **failed or cancelled** job has no result to replace, so a fresh
 * *create* request is the honest operation: it starts a new job from
 * the currently selected Steam game.
 *
 * A **completed** job *does* have a result, and the administrator is
 * asking for that result to be replaced. The backend's *retry* endpoint
 * is exactly that operation: it creates a **new** job that points back
 * at the job it replaces, so the attempt chain stays readable while the
 * old row is never reset, revived or reactivated.
 *
 * The retry endpoint refuses a job that is not terminal, so it is
 * exactly right for the completed case and exactly wrong for the
 * failed case — where the create endpoint is used instead.
 *
 * @param {object} state
 * @returns {'create'|'retry'|null}
 *   The operation to perform, or `null` when no generation may start.
 */
export const resolveAiJobGenerationAction = (state) => {
  // An active job occupies the Admin's one-active-job slot.
  if (hasActiveAiJob(state)) return null;

  // A cancel request that has not been confirmed terminal still holds
  // the upstream request, so nothing may be started in that window.
  if (state?.isCancelling) return null;
  if (isAiJobCancellationPending(state)) return null;

  // No job at all: a first translation is a create.
  if (!state?.jobId) return 'create';

  // A completed job is replaced through the retry endpoint, which
  // preserves the attempt chain.
  if (state?.status === AI_JOB_STATUSES.Completed) return 'retry';

  // A failed or cancelled job has nothing to replace: a fresh create
  // starts over from the currently selected Steam game.
  if (isTerminalAiJobStatus(state?.status)) return 'create';

  return null;
};

/**
 * Whether a draft edit may be persisted right now.
 *
 * The backend refuses a draft save for a job that is not `Completed`
 * (it answers 409), so the auto-save only runs for a completed job.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const canSaveAiJobDraft = (state) =>
  state?.status === AI_JOB_STATUSES.Completed && Boolean(state?.jobId);

/**
 * Whether the draft editor may accept input right now.
 *
 * The backend refuses a draft save for a job that is not `Completed`
 * (it answers 409), so a `Failed` or `Cancelled` job's draft can never
 * be persisted. The editor must therefore be read-only in those
 * states: accepting input that could never be saved would be silently
 * accepting unsavable work.
 *
 * A `Completed` job keeps the normal editing and the debounced
 * auto-save. A state with no job at all — the panel rendered
 * standalone — is editable too, because there is nothing to persist
 * and nothing to refuse.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const canEditAiJobDraft = (state) => {
  if (!state?.jobId) return true;
  return state?.status === AI_JOB_STATUSES.Completed;
};

/**
 * Whether a job's draft belongs to the product that is on screen.
 *
 * ── Why this is needed ─────────────────────────────────────────────────────
 * The `AiJobProvider` is mounted **once** around the admin `Outlet`, so
 * the job context is shared across **all** admin pages and it survives
 * product navigation. The provider also restores the Admin's most recent
 * job on mount, and it deliberately restores a `Completed` job — that
 * job may carry a persisted draft.
 *
 * The consequence is that the job on screen can describe a **different**
 * product from the one the form is editing. Applying such a draft
 * writes the other product's description — and, when the name field is
 * blank, the other product's Steam title — into this product's form.
 * That is a data-integrity defect, not a cosmetic one.
 *
 * ── The rule ───────────────────────────────────────────────────────────────
 * A job is **scoped to a product** when it was created as an `Edit` of
 * that exact product. Two facts decide it:
 *
 *   * the job's **operation type** — an `Edit` job is bound to a
 *     product; a `Create` job is not bound to any product, because the
 *     product it describes does not exist yet. A `Create` job is
 *     therefore never scoped to a product, and it is never *applicable*
 *     to an `Edit` form;
 *   * the job's **product id** — it must be the very product the form
 *     is editing.
 *
 * The comparison is on the **normalized** identifiers, so a
 * differently-cased GUID still matches the product it names.
 *
 * ── Failing closed ─────────────────────────────────────────────────────────
 * The rule is deliberately **strict** in the safe direction. When the
 * job's own identity is missing — it carries no operation type, or an
 * operation type that is neither `Create` nor `Edit` — the job is
 * treated as **not** scoped to any product. An unknown identity is not
 * evidence of a match.
 *
 * @param {object} job The job's identity — `operationType`, `productId`.
 * @param {string|null|undefined} productId The product the form edits.
 * @returns {boolean} True when the job belongs to that product.
 */
export const isAiJobScopedToProduct = (job, productId) => {
  const target = normalizeAiJobProductId(productId);
  if (!target) return false;

  const operationType = typeof job?.operationType === 'string'
    ? job.operationType.trim()
    : '';

  // Only an `Edit` job is bound to a product.
  if (operationType !== AI_JOB_OPERATION_TYPES.Edit) return false;

  // The job must name the very product the form is editing.
  return normalizeAiJobProductId(job?.productId) === target;
};

/**
 * Whether a draft may be applied to the product that is on screen.
 *
 * ── The rule ───────────────────────────────────────────────────────────────
 * A draft is applicable when it belongs to the product on screen, **or**
 * when it belongs to no product at all and the form is creating one.
 *
 * The second clause matters: a `Create` job is not bound to a product —
 * the product it describes does not exist yet — so on the **Create**
 * page the draft is applicable, and on the **Edit** page it is not.
 * The draft still describes a Steam game, and the administrator chose
 * that game; the product the form creates is the one being described.
 *
 * An `Edit` job, by contrast, is bound to exactly one product. It may
 * only be applied to **that** product.
 *
 * @param {object} job The job's identity — `operationType`, `productId`.
 * @param {string|null|undefined} productId The product the form edits.
 * @param {string|null|undefined} operationType The form's operation type.
 * @returns {boolean} True when the draft may be applied.
 */
export const isAiJobDraftApplicableToProduct = (job, productId, operationType) => {
  const formOperation = typeof operationType === 'string'
    ? operationType.trim()
    : '';

  // The form creates a product: a `Create` draft applies, and an
  // `Edit` draft does not — it describes a product that already exists.
  if (formOperation === AI_JOB_OPERATION_TYPES.Create) {
    const jobOperation = typeof job?.operationType === 'string'
      ? job.operationType.trim()
      : '';

    return jobOperation === AI_JOB_OPERATION_TYPES.Create;
  }

  // The form edits a product: only that product's own draft applies.
  return isAiJobScopedToProduct(job, productId);
};

/**
 * Decide which operation the single generation control must perform,
 * **scoped to the product on screen**.
 *
 * ── Why the scoping matters ────────────────────────────────────────────────
 * `resolveAiJobGenerationAction` decides between a **retry** (replace
 * the visible result, through the retry endpoint) and a **create** (start
 * a fresh attempt).
 *
 * The retry endpoint creates a replacement that **inherits the replaced
 * job's identity** — the backend preserves the replaced job's
 * `operationType` and `productId` on the replacement. That is exactly
 * right when the replaced job belongs to the product being edited, and
 * exactly wrong when it does not: retrying Product A's completed job
 * while editing Product B would create a replacement bound to **Product
 * A**, and its result would then be offered as Product B's draft.
 *
 * The rule is therefore:
 *
 *   * a completed job that **belongs to this product** → a **retry**;
 *   * a completed job that belongs to **another** product → a **create**,
 *     because a replacement must be created *for this product*.
 *
 * The second clause is the important one: the job is never discarded and
 * never mutated. It simply does not act as the basis of a replacement
 * for a different product.
 *
 * @param {object} state The job state.
 * @param {string|null|undefined} productId The product the form edits.
 * @param {string|null|undefined} operationType The form's operation type.
 * @returns {'create'|'retry'|null}
 */
export const resolveAiJobGenerationActionForProduct = (
  state,
  productId,
  operationType
) => {
  const action = resolveAiJobGenerationAction(state);
  if (action !== 'retry') return action;

  // The completed job is the basis of the replacement. It may only be
  // that basis when it belongs to the product being edited.
  if (isAiJobDraftApplicableToProduct(state, productId, operationType)) {
    return 'retry';
  }

  return 'create';
};

/**
 * Whether the draft holds administrator edits.
 *
 * The comparison is against the *generated* text, so an edit that
 * happens to restore the original text is not reported as an edit.
 * An empty draft is never an edit.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const hasEditedAiJobDraft = (state) => {
  const edited = typeof state?.editedDraft === 'string' ? state.editedDraft : '';
  if (edited.trim().length === 0) return false;

  const generated = readAiJobTranslationText(state?.translation);
  if (generated.length === 0) return false;

  return edited.trim() !== generated.trim();
};

/**
 * Whether a permanent draft discard may be attempted.
 *
 * The discard clears the generated result and the edited draft, and it
 * is refused by the backend for a job that is not `Completed` — the
 * same eligibility rule the draft save uses.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const canDiscardAiJobDraft = (state) =>
  state?.status === AI_JOB_STATUSES.Completed && Boolean(state?.jobId);

/**
 * Whether the job is waiting for a backoff-delayed retry.
 *
 * A queued job that has already been attempted and carries a
 * `nextAttemptAt` is waiting for the backoff window to elapse.
 *
 * @param {object} state
 * @returns {boolean}
 */
export const isAwaitingAiJobRetry = (state) =>
  state?.status === AI_JOB_STATUSES.Queued
  && Number(state?.attemptCount) > 0
  && Boolean(state?.nextAttemptAt);

/**
 * The number of milliseconds a job has been running, derived from the
 * backend's own timestamps.
 *
 * The elapsed time is **never** an invented progress estimate: it is
 * `completedAt - startedAt` for a terminal job and `now - startedAt`
 * for a running one. When the backend supplied no start timestamp the
 * elapsed time is unknown, and `null` is returned rather than a
 * fabricated number.
 *
 * @param {object} state
 * @param {number} [now] The current epoch milliseconds.
 * @returns {number|null}
 */
export const aiJobElapsedMs = (state, now = Date.now()) => {
  const startedAt = state?.startedAt;
  if (!startedAt) return null;

  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return null;

  if (state?.status && isTerminalAiJobStatus(state.status) && state?.completedAt) {
    const completed = Date.parse(state.completedAt);
    if (!Number.isNaN(completed)) return Math.max(0, completed - started);
  }

  return Math.max(0, now - started);
};

/* ── Submission ──────────────────────────────────────────────────────────── */

/**
 * A job-creation request was issued.
 *
 * The previous error is cleared, so a retry never shows a stale
 * outcome.
 *
 * ── The pending draft ──────────────────────────────────────────────────────
 * The **previous** translation and the administrator's edits to it are
 * deliberately **preserved** while the new job runs. A generation that
 * has not succeeded yet must never be able to destroy a draft that is
 * still perfectly good: the administrator may be looking at the old
 * text while the new one is being produced, and if the new one fails
 * the old one has to still be there.
 *
 * The draft therefore survives the *start* of a generation, and is
 * replaced only when the new generation **succeeds** — which is what
 * `succeedAiJobFetch` and `succeedAiJobSubmission` do.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const startAiJobSubmission = (state) => ({
  ...state,
  isSubmitting: true,
  error: null
});

/**
 * The job was created.
 *
 * The job is `Queued`: the backend accepted the request and the worker
 * has not claimed it yet. No upstream call has happened.
 *
 * ── The one-current-draft rule ─────────────────────────────────────────────
 * The new job is a **different** job from the one the client was
 * showing, so the previous translation stops being the current draft.
 * It is cleared here — not when the new result arrives — because from
 * this moment on the previous translation is **not** the one the
 * administrator is working with, and it must not remain applicable
 * through "Apply to Form".
 *
 * The history is not touched: the previous job record still exists on
 * the server, with its own status and its own result, for the
 * retention period.
 *
 * @param {object} state
 * @param {object} job The created job, as the backend returned it.
 * @returns {object} The next state.
 */
export const succeedAiJobSubmission = (state, job) => ({
  ...state,
  ...projectAiJobMetadata(job),
  status: job?.status || AI_JOB_STATUSES.Queued,
  stage: job?.stage ?? null,
  progressMessage: job?.progressMessage ?? '',
  attemptCount: Number(job?.attemptCount) || 0,
  cancelRequested: job?.cancelRequested === true,
  nextAttemptAt: job?.nextAttemptAt ?? null,
  error: null,
  errorCode: job?.errorCode ?? null,
  errorMessage: job?.errorMessage ?? null,
  // The new job is the one current draft. The previous translation is
  // no longer shown and no longer applicable.
  translation: null,
  // The **last successful** translation is remembered even though the
  // current draft is cleared: the generation button's label depends on
  // whether a successful translation exists, and a regeneration that
  // has not succeeded yet does not make the previous one disappear.
  lastSuccessfulTranslation: state?.lastSuccessfulTranslation ?? null,
  // The remembered **name** is remembered with it, for the same reason.
  // A regeneration that has not succeeded yet must not change which
  // game the remembered draft describes.
  lastSuccessfulProductName: state?.lastSuccessfulProductName ?? '',
  editedDraft: '',
  editedDraftDirty: false,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle,
  isSubmitting: false,
  isCancelling: false,
  isRestoring: false
});

/**
 * The job creation failed.
 *
 * The failure sets the error and nothing else. The existing draft and
 * the administrator's edits to it survive: losing a draft because a
 * submission failed would be the worst possible outcome.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} error The controlled error.
 * @returns {object} The next state.
 */
export const failAiJobSubmission = (state, error) => ({
  ...state,
  isSubmitting: false,
  error: error || null
});

/* ── REST fetch and notification ─────────────────────────────────────────── */

/**
 * Read the translated description text out of a job's translation.
 *
 * The job's `translation` block is the upstream translation response,
 * and the description text lives at `description.text`. The read is
 * done here with plain property access rather than through
 * `aiDescriptionMapping`, so this module stays dependency-free.
 *
 * @param {object|null|undefined} translation
 * @returns {string} The translated text, or '' when absent.
 */
export const readAiJobTranslationText = (translation) => {
  const text = translation?.description?.text;
  return typeof text === 'string' ? text : '';
};

/**
 * Read the product name out of a job's persisted draft.
 *
 * The name is stored **inside the draft's own payload** by the backend,
 * so it travels with the translated description. That is what makes the
 * name and the description one indivisible snapshot: they always
 * describe the same game, and the name survives a refresh, a
 * navigation, or a logout and a later login, because it is persisted
 * with the draft rather than held in the browser's memory.
 *
 * A draft persisted before the name was stored carries no name, and this
 * reads it as an empty string — no name is invented for a legacy draft.
 *
 * @param {object|null|undefined} translation
 * @returns {string} The draft's product name, or '' when absent.
 */
export const readAiJobProductName = (translation) => {
  const name = translation?.productName;
  return typeof name === 'string' ? name.trim() : '';
};

/**
 * Project a backend job onto the client's metadata fields.
 *
 * The draft fields are **deliberately excluded**: the draft is managed
 * by its own transitions, which own the dirty-flag rule.
 *
 * @param {object} job
 * @returns {object}
 */
const projectAiJobMetadata = (job) => ({
  jobId: job?.id ?? job?.jobId ?? null,
  operationType: job?.operationType ?? null,
  steamAppId: job?.steamAppId ?? null,
  productId: job?.productId ?? null,
  productName: job?.productName ?? '',
  createdAt: job?.createdAt ?? null,
  updatedAt: job?.updatedAt ?? null,
  startedAt: job?.startedAt ?? null,
  completedAt: job?.completedAt ?? null
});

/**
 * A SignalR notification arrived.
 *
 * The notification is **metadata only**. It carries the job's status and
 * stage, never the draft, never the translation, never the result. So
 * this transition advances the *state* and never touches the draft.
 *
 * The notification is also not authoritative: it says "something
 * changed", and the client answers that by fetching the job through
 * REST. That is why this transition never replaces the translation
 * either — the translation comes from the REST fetch, and only the REST
 * fetch is allowed to set it.
 *
 * ── The correlation key ────────────────────────────────────────────────────
 * The notification's job id is the **correlation key**, and the check
 * is **fail-closed**: a notification is applied only when it carries a
 * job id **and** that id is the id of the job the client is tracking.
 *
 * The previous check — "ignore the notification only when the payload's
 * id is present, differs from the tracked id, **and** the client tracks
 * a job" — let a payload **without** a usable id through whenever the
 * client tracked no job. That notification then installed its status
 * onto an empty state, which disabled the Generate control and hid the
 * Steam results for a job the client never had. The backend always
 * stamps `jobId` on the payload (see
 * `Services/DTOs/AiGenerationJobNotification.cs`), so a payload without
 * one is a contract violation, and a contract violation must never
 * mutate the state.
 *
 * ── The terminal-never-reactivates rule ────────────────────────────────────
 * The transition is **terminal-monotone**, exactly like
 * `succeedAiJobFetch`: a terminal status is never replaced by an active
 * one. The backend owns the state machine, and the backend never
 * reactivates a terminal job — so a stale or out-of-order notification
 * must not resurrect a finished job.
 *
 * The protocol carries no sequence number, so the client has **no
 * ordering guarantee** on notifications. A notification for the tracked
 * job that carries `Queued` or `Processing` may therefore arrive *after*
 * the notification that carried the terminal status. Without this guard
 * the job goes back to active, the control reads "Translating…" forever,
 * and the Steam results list stays hidden.
 *
 * @param {object} state
 * @param {object} payload The notification payload.
 * @returns {object} The next state.
 */
export const applyJobNotification = (state, payload) => {
  if (!payload || typeof payload !== 'object') return state;

  // ── The correlation check ────────────────────────────────────────────
  //
  // Fail-closed: without a usable job id on **both** sides, there is no
  // correlation key, and an uncorrelated notification is discarded.
  const jobId = payload.jobId ?? null;
  if (!jobId || !state.jobId || jobId !== state.jobId) {
    return state;
  }

  const next = { ...state };

  if (typeof payload.status === 'string' && payload.status) {
    // ── The terminal-monotone guard ───────────────────────────────────
    //
    // A terminal job never returns to an active status. The guard is
    // applied to the **incoming** status, exactly as the REST path
    // applies it, so both paths agree on the invariant.
    const incomingStatus = payload.status;
    const reactivatesTerminal = isTerminalAiJobStatus(state.status)
      && isActiveAiJobStatus(incomingStatus);

    if (!reactivatesTerminal) {
      next.status = incomingStatus;
    }
  }

  if ('stage' in payload) {
    next.stage = payload.stage ?? null;
  }

  if (typeof payload.progressMessage === 'string') {
    next.progressMessage = payload.progressMessage;
  }

  if (Number.isFinite(Number(payload.attemptCount))) {
    next.attemptCount = Number(payload.attemptCount);
  }

  if (typeof payload.completedAt === 'string') {
    next.completedAt = payload.completedAt;
  }

  if (typeof payload.updatedAt === 'string') {
    next.updatedAt = payload.updatedAt;
  }

  if (typeof payload.errorCode === 'string') {
    next.errorCode = payload.errorCode;
  }

  // A notification never clears the draft, the translation, the dirty
  // flag, or the edited text. It only advances the status metadata.
  return next;
};

/**
 * A REST fetch returned the job.
 *
 * This is the **authoritative** transition: REST is the source of truth,
 * and the SignalR notification only ever triggers this call.
 *
 * ── The draft replacement rule ─────────────────────────────────────────────
 * The client shows exactly **one** current translation draft. A job
 * that has produced a result *is* that draft, so when the fetch
 * installs a **different** job than the one the client was showing,
 * the previous draft is replaced by the new one.
 *
 * The replacement is keyed on the **job id**, not on the status:
 *
 *   * the **same** job (a plain refetch of the job already on screen)
 *     keeps the local draft exactly as it was — this is the ordinary
 *     polling tick, and it must never fight the administrator's
 *     unsaved edits;
 *   * a **different** job is a *replacement*. The previous job's
 *     translation and the administrator's edits to it are dropped, and
 *     the new job's own draft becomes the working copy.
 *
 * The administrator's unsaved edits are only ever lost to a
 * **replacement**, which is exactly the case the "Replace your edited
 * translation?" confirmation exists for.
 *
 * ── The edited-draft preservation rule ────────────────────────────────────
 * The server's copy of the draft does not contain the administrator's
 * unsaved edits. So the server's draft replaces the local one **only
 * when the client holds no unsaved edits** (`editedDraftDirty` is
 * false). While the flag is true, the local text is kept verbatim and
 * the auto-save continues to drive it towards the server.
 *
 * The transition is also **terminal-monotone**: a terminal status is
 * never replaced by an active one. The backend owns the state machine,
 * and the backend never reactivates a terminal job — so a stale
 * response (or a notification that arrived out of order) must not
 * resurrect a finished job.
 *
 * @param {object} state
 * @param {object} job The job, as the backend returned it.
 * @returns {object} The next state.
 */
export const succeedAiJobFetch = (state, job) => {
  if (!job || typeof job !== 'object') return state;

  // ── The stale-response guard ───────────────────────────────────────────
  //
  // A response for an **older** job must never overwrite a newer job's
  // result. Four things can fetch a job concurrently, so a late response
  // for a superseded job can arrive after its replacement has already
  // been installed.
  if (isStaleAiJobResponse(state, job)) {
    return state;
  }

  const next = {
    ...state,
    ...projectAiJobMetadata(job),
    status: job?.status ?? state.status,
    stage: job?.stage ?? null,
    progressMessage: job?.progressMessage ?? '',
    attemptCount: Number(job?.attemptCount) || 0,
    cancelRequested: job?.cancelRequested === true,
    nextAttemptAt: job?.nextAttemptAt ?? null,
    errorCode: job?.errorCode ?? null,
    errorMessage: job?.errorMessage ?? null,
    translation: job?.translation ?? null,
    isRestoring: false
  };

  // The terminal-never-reactivates rule.
  if (isTerminalAiJobStatus(state.status) && isActiveAiJobStatus(next.status)) {
    next.status = state.status;
    next.stage = state.stage;
    next.progressMessage = state.progressMessage;
    next.cancelRequested = state.cancelRequested;
    next.nextAttemptAt = state.nextAttemptAt;
    next.completedAt = state.completedAt;
    next.errorCode = state.errorCode;
    next.errorMessage = state.errorMessage;
  }

  // The replacement detection. A fetch for a **different** job is a
  // replacement: the new job's result becomes the one current draft,
  // and the previous job's translation and edits are dropped.
  const incomingJobId = job?.id ?? job?.jobId ?? null;
  const isReplacement = Boolean(incomingJobId)
    && Boolean(state.jobId)
    && incomingJobId !== state.jobId;

  // ── The last successful translation ────────────────────────────────────
  //
  // A job that completed **with a translation** is the newest successful
  // translation there is, and it becomes the remembered one. A job that
  // failed, was cancelled, or completed without a translation does **not**
  // change it: the previous successful translation survives, which is
  // exactly what makes a failed or cancelled *regeneration* still say
  // "Regenerate Translation".
  const incomingSucceeded = next.status === AI_JOB_STATUSES.Completed
    && Boolean(job?.translation)
    && readAiJobTranslationText(job?.translation).length > 0;

  next.lastSuccessfulTranslation = incomingSucceeded
    ? job.translation
    : (state?.lastSuccessfulTranslation ?? null);

  // ── The last successful product name ────────────────────────────────────
  //
  // The name travels with the translation, inside the draft's own
  // payload. A job that completed **with a translation** therefore
  // brings its own name with it, and that name becomes the remembered
  // one. A job that failed, was cancelled, or completed without a
  // translation does **not** change it: the previous successful draft's
  // name survives, so a failed or cancelled regeneration can never
  // overwrite the name of the draft that is still on screen.
  next.lastSuccessfulProductName = incomingSucceeded
    ? readAiJobProductName(job?.translation)
    : (state?.lastSuccessfulProductName ?? '');

  // The draft preservation rule.
  if (isReplacement || !state.editedDraftDirty) {
    const serverDraft = typeof job?.editedDraft === 'string' ? job.editedDraft : '';
    const generatedText = readAiJobTranslationText(job?.translation);

    if (serverDraft.length > 0) {
      // The administrator has already saved an edit: the server's copy
      // of the draft is the working copy.
      next.editedDraft = serverDraft;
      next.draftSaveState = AI_DRAFT_SAVE_STATES.Saved;
    } else {
      // No draft has been saved yet: the generated text is the working
      // copy. The generated text is **not** dirty — it is the server's
      // own content, not an unsaved edit.
      next.editedDraft = generatedText;
      next.draftSaveState = AI_DRAFT_SAVE_STATES.Idle;
    }

    if (isReplacement) {
      // The replacement carries its own working copy, so the previous
      // job's unsaved edits are no longer dirty — they belonged to a
      // draft that no longer exists.
      next.editedDraftDirty = false;
    }
  }

  return next;
};

/**
 * A REST fetch failed.
 *
 * The state is preserved. A failed fetch must never clear the draft,
 * the edited text, or the last known status: the client would then
 * have nothing to show and nothing to save.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} error
 * @returns {object} The next state.
 */
export const failAiJobFetch = (state, error) => ({
  ...state,
  isRestoring: false,
  error: error || null
});

/**
 * Choose the job to restore from the backend's active-jobs response.
 *
 * The restore covers two situations:
 *
 *   * there **is** an active job — a `Queued` or `Processing` one — and
 *     it is what the Admin must see, including a job that is waiting
 *     for a backoff-delayed retry (`attemptCount > 0` with a
 *     `nextAttemptAt`);
 *   * there is **no** active job, but the Admin's most recent job
 *     `Completed`. A completed job may carry a **persisted draft** and
 *     the administrator's edits to it, so it must survive a browser
 *     refresh: the refresh would otherwise destroy the administrator's
 *     work.
 *
 * A recent job that is `Failed` or `Cancelled` is **not** restored: it
 * carries no draft, and restoring it would put a dead job on screen
 * where the Admin expects a clean form.
 *
 * @param {{ activeJob: object|null, jobs: object[] }} result
 * @returns {object|null} The job to install, or null.
 */
export const selectRestoredAiJob = (result) => {
  const activeJob = result?.activeJob ?? null;

  if (activeJob) {
    return activeJob;
  }

  const jobs = Array.isArray(result?.jobs) ? result.jobs : [];
  if (jobs.length === 0) {
    return null;
  }

  const latest = jobs[0];
  if (latest?.status === AI_JOB_STATUSES.Completed) {
    return latest;
  }

  return null;
};

/**
 * Choose the job to reconcile from the backend's active-jobs response
 * **during a live session**.
 *
 * ── Why this is not `selectRestoredAiJob` ──────────────────────────────────
 * The restore selector answers "what should a freshly loaded page show?".
 * This one answers "what has become of the job I am already watching?".
 * The two questions have different answers for a terminal job:
 *
 *   * a freshly loaded page must **not** put a dead `Failed` or
 *     `Cancelled` job on screen — it carries no draft, and the Admin
 *     expects a clean form. That is the restore rule, and it is
 *     unchanged;
 *   * a page that is **already watching** a running job **must** learn
 *     that the job failed or was cancelled. The backend drops the job
 *     from `activeJob` as soon as it becomes terminal, so the terminal
 *     job survives only in the recent-jobs list. Discarding it there
 *     left the UI showing a stale `Processing` state forever, with an
 *     elapsed time that kept growing — the job had already ended, but
 *     the client never learned.
 *
 * ── The matching rule ──────────────────────────────────────────────────────
 * The terminal job is matched **by its id**, against the job the client
 * is already tracking — never by position in the list and never by
 * "the most recent terminal job". The recent-jobs list is ordered
 * newest-first and holds up to ten historical jobs, so a positional or
 * a recency-based rule could apply a *different* job's terminal status
 * to the job on screen. Matching by id makes the reconciliation
 * exact: only the tracked job can move the client to a terminal state.
 *
 * @param {{ activeJob: object|null, jobs: object[] }} result
 * @param {string|null} currentJobId The id of the job the client is
 *   currently tracking, or null when it tracks none.
 * @returns {object|null} The job to reconcile, or null.
 */
export const selectReconciledAiJob = (result, currentJobId = null) => {
  const activeJob = result?.activeJob ?? null;

  if (activeJob) {
    return activeJob;
  }

  // Without a tracked job there is nothing to reconcile: the response
  // is a page-load restoration, and that keeps the restore rules.
  if (!currentJobId) {
    return selectRestoredAiJob(result);
  }

  const jobs = Array.isArray(result?.jobs) ? result.jobs : [];
  const tracked = jobs.find((candidate) => (candidate?.id ?? candidate?.jobId) === currentJobId);

  if (!tracked) {
    return null;
  }

  // The tracked job is matched, so its status is authoritative — including
  // `Failed` and `Cancelled`. A job that is still running is not
  // installed twice: it would have been reported as the `activeJob`.
  return tracked;
};

/**
 * A REST restoration has started.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const startAiJobRestore = (state) => ({
  ...state,
  isRestoring: true
});

/* ── Cancellation ────────────────────────────────────────────────────────── */

/**
 * A cancel request was issued.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const startAiJobCancel = (state) => ({
  ...state,
  isCancelling: true,
  // The cancellation is **requested** from this moment on, even before
  // the backend has answered. The button must read "Cancelling..."
  // immediately, not after a round-trip.
  //
  // The pending/terminal distinction is derived — not stored — so a
  // cancellation that the backend has already confirmed terminal is
  // never reported as pending.
  cancelRequested: true,
  error: null
});

/**
 * The backend acknowledged the cancel request.
 *
 * Two outcomes are genuinely different and are reflected faithfully:
 *
 *   * a **queued** job is cancelled immediately and is terminal on
 *     return, so the status becomes `Cancelled`;
 *   * a **processing** job is only *cancel-requested*: the upstream
 *     request is still in flight, and the job becomes terminal only
 *     once that request genuinely returns.
 *
 * The acknowledgement therefore never *claims* a terminal cancellation
 * it was not given.
 *
 * @param {object} state
 * @param {object} response The cancel response.
 * @returns {object} The next state.
 */
export const succeedAiJobCancel = (state, response) => {
  const status = response?.status || state.status;

  return {
    ...state,
    status,
    cancelRequested: response?.cancelRequested ?? state.cancelRequested,
    isCancelling: false
  };
};

/**
 * The cancel request failed.
 *
 * The state is preserved: the job may still be running, and the
 * administrator must be able to try again.
 *
 * ── The request flag is rolled back ──────────────────────────────────────
 * The `cancelRequested` flag is set optimistically by
 * `startAiJobCancel`, so the button could read "Cancelling..."
 * immediately. A **failed** request must undo that: nothing was
 * requested, so nothing is pending, and the control must become
 * available again.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} error
 * @returns {object} The next state.
 */
export const failAiJobCancel = (state, error) => ({
  ...state,
  isCancelling: false,
  // The request never reached the backend, so the optimistic flag is
  // withdrawn. A flag the backend never set must not linger.
  cancelRequested: false,
  error: error || null
});

/* ── Retry ───────────────────────────────────────────────────────────────── */

/**
 * A manual retry created a replacement job.
 *
 * A retry never revives the old row: the backend creates a **new** job
 * with a fresh id that points back at the one it replaces. The client
 * therefore tracks the new id, and the old job's history stays
 * readable.
 *
 * ── The one-current-draft rule ─────────────────────────────────────────────
 * The replacement job becomes the **one** current draft. The previous
 * job's translation is cleared here, so it is neither displayed nor
 * applicable through "Apply to Form" from this moment on. The old job's
 * record itself is untouched on the server.
 *
 * @param {object} state
 * @param {object} job The replacement job.
 * @returns {object} The next state.
 */
export const succeedAiJobRetry = (state, job) => ({
  ...state,
  ...projectAiJobMetadata(job),
  status: job?.status || AI_JOB_STATUSES.Queued,
  stage: job?.stage ?? null,
  progressMessage: job?.progressMessage ?? '',
  attemptCount: Number(job?.attemptCount) || 0,
  cancelRequested: job?.cancelRequested === true,
  nextAttemptAt: job?.nextAttemptAt ?? null,
  error: null,
  errorCode: job?.errorCode ?? null,
  errorMessage: job?.errorMessage ?? null,
  // The replacement is a different job: the old job's draft does not
  // carry over. The replacement's own draft becomes the working copy.
  translation: job?.translation ?? null,
  // The previous successful translation is remembered: the replacement
  // has not succeeded yet, so the label still says "Regenerate".
  lastSuccessfulTranslation: state?.lastSuccessfulTranslation ?? null,
  // The remembered name is remembered with it: the replacement has not
  // succeeded yet, so it must not change which game the remembered
  // draft describes.
  lastSuccessfulProductName: state?.lastSuccessfulProductName ?? '',
  editedDraft: typeof job?.editedDraft === 'string' && job.editedDraft.length > 0
    ? job.editedDraft
    : readAiJobTranslationText(job?.translation),
  editedDraftDirty: false,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle,
  isSubmitting: false,
  isCancelling: false
});

/**
 * The manual retry failed.
 *
 * The failed job's state is preserved, including its draft and the
 * administrator's edits.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} error
 * @returns {object} The next state.
 */
export const failAiJobRetry = (state, error) => ({
  ...state,
  isSubmitting: false,
  error: error || null
});

/* ── The draft ───────────────────────────────────────────────────────────── */

/**
 * The administrator edited the draft.
 *
 * The edit lives in the job state, not in the product form, so editing
 * can never modify the form prematurely.
 *
 * @param {object} state
 * @param {string} text The edited text.
 * @returns {object} The next state.
 */
export const editAiJobDraft = (state, text) => ({
  ...state,
  editedDraft: typeof text === 'string' ? text : '',
  editedDraftDirty: true,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle
});

/**
 * A draft save was issued.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const startAiJobDraftSave = (state) => ({
  ...state,
  isSavingDraft: true,
  draftSaveState: AI_DRAFT_SAVE_STATES.Saving
});

/**
 * The draft was persisted.
 *
 * The dirty flag clears: the server now holds the administrator's text,
 * so a later REST refetch may safely replace the local copy.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const succeedAiJobDraftSave = (state) => ({
  ...state,
  isSavingDraft: false,
  editedDraftDirty: false,
  draftSaveState: AI_DRAFT_SAVE_STATES.Saved
});

/**
 * The draft save failed.
 *
 * The dirty flag **stays true** and the edited text is untouched: the
 * administrator's work is never silently discarded. The client retries
 * with a bounded backoff, and if the retries are exhausted the UI
 * shows a persistent warning.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} [error]
 * @returns {object} The next state.
 */
export const failAiJobDraftSave = (state, error) => ({
  ...state,
  isSavingDraft: false,
  editedDraftDirty: true,
  draftSaveState: AI_DRAFT_SAVE_STATES.Error,
  error: error || null
});

/**
 * The administrator discarded the draft.
 *
 * Everything about the *draft* is cleared. The **job identity is
 * preserved**: the job still exists, still has a status, and the
 * administrator must still be able to cancel it or retry it.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const discardAiJob = (state) => ({
  ...state,
  translation: null,
  // The local discard removes the translation from the screen, so no
  // successful translation remains known to the client.
  lastSuccessfulTranslation: null,
  // The remembered name goes with it: there is no successful draft
  // left, so there is no name to remember.
  lastSuccessfulProductName: '',
  editedDraft: '',
  editedDraftDirty: false,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle,
  error: null
});

/* ── The permanent discard ───────────────────────────────────────────────── */

/**
 * A permanent draft discard was issued.
 *
 * The draft is **still on screen** while the request is in flight: the
 * local state is cleared only once the server confirms that the
 * persisted draft is gone.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const startAiJobDraftDiscard = (state) => ({
  ...state,
  isDiscardingDraft: true,
  discardError: null
});

/**
 * The server confirmed the permanent discard.
 *
 * The generated result and the edited draft are gone from the server,
 * so the translation does not come back when the page is refreshed or
 * reopened.
 *
 * The **job identity and status are preserved**: the job still exists,
 * it is still `Completed`, it still belongs to this Admin, and its
 * timestamps and its replacement link are untouched. Only the content
 * was discarded.
 *
 * @param {object} state
 * @param {object} job The job, as the backend returned it.
 * @returns {object} The next state.
 */
export const succeedAiJobDraftDiscard = (state, job) => ({
  ...state,
  ...projectAiJobMetadata(job),
  translation: null,
  // The generated result and the edited draft are gone from the server,
  // so no successful translation remains known to the client either.
  lastSuccessfulTranslation: null,
  // The remembered name goes with it: the draft it belonged to is gone.
  lastSuccessfulProductName: '',
  editedDraft: '',
  editedDraftDirty: false,
  draftSaveState: AI_DRAFT_SAVE_STATES.Idle,
  isDiscardingDraft: false,
  discardError: null,
  error: null
});

/**
 * The permanent discard failed.
 *
 * The draft is **retained**: the translation stays on screen and the
 * persisted draft stays on the server. A discard that the server
 * rejected must never look like a discard that succeeded.
 *
 * @param {object} state
 * @param {{ status: number, message: string }} error
 * @returns {object} The next state.
 */
export const failAiJobDraftDiscard = (state, error) => ({
  ...state,
  isDiscardingDraft: false,
  discardError: error || null
});

/**
 * The job's applicability was invalidated.
 *
 * This is what a product-name change or a Steam-selection change does:
 * the job was generated for a *different* product description, so its
 * result no longer describes this product.
 *
 * The translation is cleared, because it describes the previous name.
 * The **unsaved local text is preserved** when there is any: the
 * administrator's edits are real work, and a rename is never a reason
 * to throw them away silently. The draft stays dirty, so the auto-save
 * continues to drive it towards the server.
 *
 * The job's **identity and status are preserved**: the job still exists
 * on the backend, it may still be running, and it may still have to be
 * cancelled.
 *
 * @param {object} state
 * @returns {object} The next state.
 */
export const invalidateAiJobApplicability = (state) => {
  const next = {
    ...state,
    translation: null,
    // The translation described the previous name, so it is no longer a
    // successful translation **of this product**. The remembered one is
    // cleared with it, so the label falls back to "Generate".
    lastSuccessfulTranslation: null,
    // The remembered name is cleared with it: the draft it belonged to
    // no longer describes this product.
    lastSuccessfulProductName: '',
    error: null
  };

  if (!state.editedDraftDirty) {
    next.editedDraft = '';
    next.draftSaveState = AI_DRAFT_SAVE_STATES.Idle;
  }

  return next;
};

/* ── Error classification ────────────────────────────────────────────────── */

/**
 * The message shown when a cancellation has been requested but the
 * backend has not yet confirmed a terminal cancellation.
 *
 * The wording is deliberate: the upstream request is **still being
 * awaited**. It must never imply that the inference has already
 * stopped, because it has not.
 *
 * @returns {string}
 */
export const AI_JOB_CANCEL_REQUESTED_MESSAGE =
  'Cancellation requested. Waiting for the current AI request to finish before the job is marked cancelled.';

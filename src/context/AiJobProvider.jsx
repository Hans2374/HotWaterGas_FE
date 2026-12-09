import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';

import {
  AI_JOB_DRAFT_SAVE_DEBOUNCE_MS,
  AI_JOB_DRAFT_SAVE_MAX_ATTEMPTS,
  AI_JOB_DRAFT_SAVE_RETRY_DELAY_MS,
  AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS,
  AI_JOB_POLL_INTERVAL_CONNECTED_MS,
  AI_JOB_POLL_INTERVAL_MS,
  AiJobContext
} from './aiJobContextObject';

import {
  AI_DRAFT_SAVE_STATES,
  AI_JOB_CANCEL_RECONCILE_ATTEMPTS,
  AI_JOB_CANCEL_RECONCILE_INTERVAL_MS,
  AI_JOB_STATUSES,
  applyJobNotification,
  canSaveAiJobDraft,
  createAiJobState,
  discardAiJob,
  editAiJobDraft,
  failAiJobCancel,
  failAiJobDraftDiscard,
  failAiJobDraftSave,
  failAiJobFetch,
  failAiJobRetry,
  failAiJobSubmission,
  invalidateAiJobApplicability,
  isTerminalAiJobStatus,
  isAiJobCancellationPending,
  resolveAiJobGenerationActionForProduct,
  selectReconciledAiJob,
  selectRestoredAiJob,
  startAiJobCancel,
  startAiJobDraftDiscard,
  startAiJobDraftSave,
  startAiJobRestore,
  startAiJobSubmission,
  succeedAiJobCancel,
  succeedAiJobDraftDiscard,
  succeedAiJobDraftSave,
  succeedAiJobFetch,
  succeedAiJobRetry,
  succeedAiJobSubmission
} from '../utils/aiJobState';

import {
  AI_JOB_OPERATION_TYPES,
  AI_JOB_RETRY_IDENTITY_PRESENT,
  validateAiJobRequest
} from '../utils/aiJobRequest';

import {
  cancelAiGenerationJob,
  createAiGenerationJob,
  discardAiGenerationJobDraft,
  getActiveAiGenerationJobs,
  getAiGenerationJob,
  retryAiGenerationJob,
  updateAiGenerationJobDraft
} from '../services/aiJobService';

import { createAiJobHubConnection } from '../services/aiJobSignalRClient';

import { AUTH_EXPIRED_LISTENER } from '../utils/authEventBridge';

/**
 * The admin-scoped AI generation job provider.
 *
 * ── What this provider owns ─────────────────────────────────────────────────
 *   * the current Admin's job state;
 *   * the SignalR connection lifecycle, including the bounded retry of a
 *     failed **initial** connection;
 *   * the initial REST restoration;
 *   * the REST reconciliation after a SignalR notification;
 *   * the REST reconciliation after a reconnect;
 *   * the polling safety net while a job is active;
 *   * the debounced draft auto-save;
 *   * the cleanup of every timer, event handler and connection.
 *
 * ── REST is authoritative ────────────────────────────────────────────────────
 * SignalR is a **notification mechanism, not a durable event stream**. A
 * notification says "something changed"; the client answers it by
 * fetching the job through REST. A missed notification therefore cannot
 * leave the UI permanently stale, because the polling fallback covers
 * the window in which no notification arrives.
 *
 * The polling runs whenever an active job exists — **including** while
 * the hub is connected. The hub is an optimisation, not a correctness
 * dependency: it is the *primary* update path, but it is never the
 * *only* one. When the hub is connected the poll runs at a much slower
 * **safety-net** interval, so a single dropped notification cannot
 * strand the UI.
 *
 * ── The race guard ──────────────────────────────────────────────────────────
 * Four things can fetch the job concurrently: the initial restoration, a
 * notification, a reconnect and a polling tick. Each fetch carries a
 * monotonically increasing id, and a response whose id is not the
 * latest one is discarded. An older response therefore never overwrites
 * newer state, and never overwrites unsaved local text.
 *
 * ── The draft ───────────────────────────────────────────────────────────────
 * The draft lives here, not in the product form. The auto-save is
 * debounced by 800 ms, only runs for a `Completed` job, sends the
 * **complete** edited text, allows only **one** save in flight, and
 * schedules a **trailing** save when a keystroke arrives during a save.
 * A failed save keeps the text dirty and retries with a bounded
 * backoff; the text is never silently discarded.
 */

export const AiJobProvider = ({ children }) => {
  const [jobState, setJobState] = useState(createAiJobState);
  const [hubConnected, setHubConnected] = useState(false);
  // Whether the draft auto-save has exhausted its retries. Once it has,
  // the "Not saved — copy your text before leaving" warning is shown
  // and stays visible until the text is saved or discarded.
  const [draftSaveExhausted, setDraftSaveExhausted] = useState(false);

  /* ── Refs: every mutable handle the effects and handlers share ──────────── */

  // The connection, so it can be stopped exactly once on unmount and so
  // the effect never creates a second one.
  const connectionRef = useRef(null);
  // Whether a connection is currently being established. A second mount
  // effect (React StrictMode) must not start a second connection.
  const isConnectingRef = useRef(false);
  // The timer for the next **initial** connection attempt. It is a ref so
  // that the timer can be cancelled from anywhere that tears the
  // connection down — the unmount cleanup and the auth-expired handler.
  const connectRetryTimerRef = useRef(null);
  // The monotonic fetch id. A response whose id is not the latest is
  // discarded.
  const fetchIdRef = useRef(0);
  // The polling timer.
  const pollTimerRef = useRef(null);
  // The draft auto-save debounce timer.
  const saveDebounceRef = useRef(null);
  // The draft auto-save retry timer.
  const saveRetryRef = useRef(null);
  // Whether a draft save is currently in flight. Only one may be.
  const isSavingDraftRef = useRef(false);
  // The in-flight draft save's promise. The permanent discard awaits
  // it, so a late save can never re-persist the draft *after* the
  // discard has emptied it.
  const savePromiseRef = useRef(null);
  // Whether a permanent discard is in flight. While it is, no new save
  // may be scheduled: a save that started after the delete would put
  // the draft back on the server.
  const isDiscardingRef = useRef(false);
  // Whether a cancellation request is in flight. The guard is a
  // **ref**, not a state field, so two clicks in the same tick are
  // caught: the state update that would disable the control has not
  // been applied yet when the second click arrives.
  const isCancellingRef = useRef(false);
  // The number of auto-save attempts already made for the current
  // pending text.
  const saveAttemptRef = useRef(0);
  // A trailing save is pending because a keystroke arrived during a save.
  const saveTrailingRef = useRef(false);
  // The latest job state, readable from timers and handlers without
  // re-creating them on every render.
  const stateRef = useRef(jobState);
  // The hub's connection state, so the polling effect can read it
  // without a stale closure.
  const hubConnectedRef = useRef(false);

  stateRef.current = jobState;

  /* ── REST reconciliation ────────────────────────────────────────────────── */

  /**
   * Fetch the jobs, select one, and fold it into the state.
   *
   * The fetch id guards the race: an older response is discarded.
   *
   * @param {(result: object) => object|null} select The selector that
   *   picks the job to install out of the active-jobs response.
   * @returns {Promise<object|null>} The job that was installed, or null.
   */
  const fetchAndApply = useCallback(async (select) => {
    const fetchId = fetchIdRef.current + 1;
    fetchIdRef.current = fetchId;

    try {
      const result = await getActiveAiGenerationJobs();
      const job = select(result);

      // A newer fetch started while this one was in flight.
      if (fetchId !== fetchIdRef.current) return null;

      setJobState((prev) => (job ? succeedAiJobFetch(prev, job) : prev));

      return job;
    } catch (apiError) {
      if (fetchId !== fetchIdRef.current) return null;

      setJobState((prev) => failAiJobFetch(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to load the AI description job.'
      }));

      return null;
    }
  }, []);

  /**
   * Fetch the job through REST and fold the result into the state.
   *
   * ── The restore/reconcile split ──────────────────────────────────────────
   * The same endpoint answers two different questions, so the selector
   * depends on what the client is doing:
   *
   *   * **restore** — a fresh page load tracks no job. A previous
   *     `Failed` or `Cancelled` job is deliberately **not** installed:
   *     it carries no draft, and the Admin expects a clean form. This
   *     is `selectRestoredAiJob`.
   *   * **reconcile** — the client is already watching a job. The
   *     backend drops a job from `activeJob` the moment it becomes
   *     terminal, so a failed or cancelled job survives only in the
   *     recent-jobs list. The terminal job must then be recognised and
   *     installed, or the UI would show a stale `Processing` state
   *     forever, with an elapsed time that keeps growing. This is
   *     `selectReconciledAiJob`, which matches the tracked job **by
   *     id** — so an unrelated historical job in the same list can
   *     never be applied to the job on screen.
   *
   * @param {string|null} jobId The job to fetch, or null to fetch the
   *   Admin's active job.
   */
  const reconcileFromRest = useCallback(async (jobId = null) => {
    if (jobId) {
      const fetchId = fetchIdRef.current + 1;
      fetchIdRef.current = fetchId;

      try {
        const job = await getAiGenerationJob(jobId);

        // A newer fetch started while this one was in flight.
        if (fetchId !== fetchIdRef.current) return null;

        setJobState((prev) => (job ? succeedAiJobFetch(prev, job) : prev));

        return job;
      } catch (apiError) {
        if (fetchId !== fetchIdRef.current) return null;

        setJobState((prev) => failAiJobFetch(prev, {
          status: apiError?.status ?? 0,
          message: apiError?.message || 'Failed to load the AI description job.'
        }));

        return null;
      }
    }

    return fetchAndApply((result) => selectReconciledAiJob(result, stateRef.current.jobId));
  }, [fetchAndApply]);

  /* ── The post-cancellation reconciliation ──────────────────────────────── */

  /**
   * Keep watching a job until its cancellation is **confirmed** terminal.
   *
   * ── Why this exists ──────────────────────────────────────────────────────
   * A `202 Accepted` from the cancel endpoint means the backend has only
   * *recorded* the request: the upstream request is still in flight and
   * the job is still `Processing`. Reporting the cancellation as
   * complete at that point would be a false claim — the work is still
   * running.
   *
   * The reconciliation therefore keeps fetching the job until the
   * backend reports a **terminal** state. A `Cancelled` job is terminal,
   * and so is a `Completed` or `Failed` one: a job that finished before
   * the cancellation reached it is also terminal, and the client stops
   * watching it too.
   *
   * The loop is bounded: it gives up after
   * `AI_JOB_CANCEL_RECONCILE_ATTEMPTS` attempts, and the ordinary
   * polling fallback covers the window after that — the job is still
   * tracked, and the polling loop keeps it up to date.
   *
   * @param {string} jobId The job to watch.
   */
  const reconcileAfterCancel = useCallback(async (jobId) => {
    for (let attempt = 0; attempt < AI_JOB_CANCEL_RECONCILE_ATTEMPTS; attempt++) {
      // The administrator may have navigated away, or a new job may
      // have started. Either way, this watch no longer applies.
      if (stateRef.current.jobId !== jobId) return;

      const job = await reconcileFromRest(jobId);

      // The job reached a terminal state: the cancellation is confirmed
      // (or the job finished on its own before the cancellation landed).
      if (job && isTerminalAiJobStatus(job.status)) return;

      await new Promise((resolve) => {
        setTimeout(resolve, AI_JOB_CANCEL_RECONCILE_INTERVAL_MS);
      });
    }
  }, [reconcileFromRest]);

  /* ── The initial restoration ────────────────────────────────────────────── */

  /**
   * Restore the Admin's view from the server on a fresh page load.
   *
   * This is deliberately **not** the reconciliation path. A page load
   * tracks no job, so a previous `Failed` or `Cancelled` job must not be
   * installed — it carries no draft, and the Admin expects a clean
   * form. The completed job is still restored, because it may carry the
   * administrator's persisted draft and their edits to it.
   */
  const restoreFromRest = useCallback(
    () => fetchAndApply(selectRestoredAiJob),
    [fetchAndApply]
  );

  /* ── The draft auto-save ────────────────────────────────────────────────── */

  const clearSaveTimers = useCallback(() => {
    if (saveDebounceRef.current) {
      clearTimeout(saveDebounceRef.current);
      saveDebounceRef.current = null;
    }
    if (saveRetryRef.current) {
      clearTimeout(saveRetryRef.current);
      saveRetryRef.current = null;
    }
  }, []);

  /**
   * Cancel a pending **initial connection** retry.
   *
   * The retry must never fire after the connection has been torn down:
   * after an unmount there is no provider left to own it, and after an
   * expired session the connection can no longer be authenticated, so
   * retrying it would only produce another failure.
   */
  const clearConnectRetryTimer = useCallback(() => {
    if (connectRetryTimerRef.current) {
      clearTimeout(connectRetryTimerRef.current);
      connectRetryTimerRef.current = null;
    }
  }, []);

  /**
   * Schedule the debounced auto-save.
   *
   * The debounce is 800 ms after the **last** keystroke, so a burst of
   * typing produces one save.
   */
  const scheduleDraftSave = useCallback(() => {
    if (saveDebounceRef.current) {
      clearTimeout(saveDebounceRef.current);
    }

    saveDebounceRef.current = setTimeout(() => {
      saveDebounceRef.current = null;
      runDraftSaveRef.current();
    }, AI_JOB_DRAFT_SAVE_DEBOUNCE_MS);
  }, []);

  /**
   * Persist the edited draft.
   *
   * Only one save is in flight at a time. A keystroke that arrives
   * during a save schedules a **trailing** save, so saves are never
   * lost and never overlap.
   */
  const runDraftSave = useCallback(async () => {
    if (isSavingDraftRef.current) {
      // A save is already running: remember that another one is due.
      saveTrailingRef.current = true;
      return;
    }

    // A permanent discard is in flight. A save issued now would
    // re-persist the draft the discard is about to erase.
    if (isDiscardingRef.current) return;

    const current = stateRef.current;

    // The backend refuses a draft save for a job that is not
    // `Completed`, so the auto-save only runs for a completed job.
    if (!canSaveAiJobDraft(current)) return;

    const jobId = current.jobId;
    const text = current.editedDraft;

    isSavingDraftRef.current = true;
    setJobState((prev) => startAiJobDraftSave(prev));

    const savePromise = (async () => {
    try {
      await updateAiGenerationJobDraft(jobId, text);

      saveAttemptRef.current = 0;
      isSavingDraftRef.current = false;
      setDraftSaveExhausted(false);

      // The trailing flag is read **before** the state update, so the
      // decision is made against a stable value and not against a flag
      // a state updater might still mutate.
      const hasTrailingSave = saveTrailingRef.current;
      saveTrailingRef.current = false;

      setJobState((prev) => {
        const next = succeedAiJobDraftSave(prev);
        if (hasTrailingSave) {
          next.draftSaveState = AI_DRAFT_SAVE_STATES.Idle;
        }
        return next;
      });

      if (hasTrailingSave) {
        // A keystroke arrived while the save was in flight: the text
        // that was just saved is already stale, so it is saved again.
        scheduleDraftSave();
      }
    } catch (apiError) {
      isSavingDraftRef.current = false;

      const attempt = saveAttemptRef.current + 1;
      saveAttemptRef.current = attempt;

      setJobState((prev) => failAiJobDraftSave(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to save the edited description.'
      }));

      // The text stays dirty and intact. The save is retried with a
      // bounded backoff; after the retries are exhausted the UI shows
      // the persistent "Not saved" warning.
      if (attempt < AI_JOB_DRAFT_SAVE_MAX_ATTEMPTS) {
        saveRetryRef.current = setTimeout(() => {
          saveRetryRef.current = null;
          runDraftSaveRef.current();
        }, AI_JOB_DRAFT_SAVE_RETRY_DELAY_MS);
      } else {
        // The retries are exhausted. The text is still unsaved, so the
        // warning is persistent and the administrator is told to copy
        // the text before leaving.
        setDraftSaveExhausted(true);
      }
    }
    })();

    // The promise is published so a permanent discard can await it.
    savePromiseRef.current = savePromise;

    try {
      await savePromise;
    } finally {
      if (savePromiseRef.current === savePromise) {
        savePromiseRef.current = null;
      }
    }
  }, [scheduleDraftSave]);

  // The mutual reference between the schedule and the run is resolved
  // through a ref, so neither closure captures a stale binding.
  const runDraftSaveRef = useRef(runDraftSave);
  runDraftSaveRef.current = runDraftSave;

  /* ── The public actions ─────────────────────────────────────────────────── */

  /**
   * Submit a new generation job.
   *
   * The request returns as soon as the backend has written the row. No
   * upstream call is awaited.
   *
   * The operation context comes from the caller — the provider is
   * mounted in the admin layout and is therefore deliberately
   * operation-agnostic, while the operation belongs to the page that
   * renders the form.
   *
   * @param {object} source
   * @param {string} source.productName
   * @param {number|null} source.steamAppId
   * @param {string} [source.operationType]
   * @param {string|null} [source.productId]
   */
  const submitJob = useCallback(async ({
    productName,
    steamAppId,
    operationType: operation = AI_JOB_OPERATION_TYPES.Create,
    productId: targetProductId = null
  }) => {
    const validation = validateAiJobRequest({
      productName,
      steamAppId,
      operationType: operation,
      productId: targetProductId
    });

    if (!validation.ok) {
      setJobState((prev) => failAiJobSubmission(prev, {
        status: 400,
        message: validation.reason
      }));
      return null;
    }

    setJobState((prev) => startAiJobSubmission(prev));

    try {
      const job = await createAiGenerationJob({
        productName,
        steamAppId,
        operationType: operation,
        productId: targetProductId
      });

      setJobState((prev) => succeedAiJobSubmission(prev, job));
      return job;
    } catch (apiError) {
      setJobState((prev) => failAiJobSubmission(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to start the AI description generation.'
      }));
      return null;
    }
  }, []);

  /**
   * Request the cancellation of the current job.
   *
   * ── The three rules this method enforces ───────────────────────────────
   *   * **Immediate.** The state changes to "cancelling" before the
   *     request is issued, so the administrator sees the change at once
   *     rather than after a round-trip.
   *   * **Once.** A second click while the first request is in flight is
   *     refused. The guard is a ref, so the check is synchronous and
   *     catches the second click in the same tick as the first.
   *   * **Not completed.** A `202 Accepted` means the backend has only
   *     *recorded* the request: the upstream request is still in
   *     flight. The client therefore keeps reconciling until the job
   *     actually reaches a terminal state, and only then is the
   *     cancellation complete.
   *
   * @returns {Promise<object|null>} The cancel response, or null.
   */
  const cancelJob = useCallback(async () => {
    const jobId = stateRef.current.jobId;
    if (!jobId) return null;

    // A cancellation is already in flight: the second request is
    // refused. The ref is read and written synchronously, so two
    // clicks in the same tick cannot both get through.
    if (isCancellingRef.current) return null;

    // A cancellation has already been requested for this job and the
    // backend has not yet confirmed a terminal state. The request is
    // durable on the server, so issuing it again would be a no-op at
    // best — and it would restart the reconciliation watch for nothing.
    // The backend is idempotent, so this is a courtesy guard, not a
    // correctness requirement.
    if (isAiJobCancellationPending(stateRef.current)) return null;

    isCancellingRef.current = true;

    setJobState((prev) => startAiJobCancel(prev));

    try {
      const response = await cancelAiGenerationJob(jobId);
      setJobState((prev) => succeedAiJobCancel(prev, response));

      // The request was accepted. The cancellation is **not** complete:
      // a processing job is only cancel-requested, and the upstream
      // request is still in flight. The reconciliation below keeps
      // watching until the job actually reaches a terminal state.
      reconcileAfterCancel(jobId);

      return response;
    } catch (apiError) {
      setJobState((prev) => failAiJobCancel(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to request the cancellation.'
      }));

      return null;
    } finally {
      isCancellingRef.current = false;
    }
  }, [reconcileAfterCancel]);

  /**
   * Retry the current job.
   *
   * A retry creates a **new** job with a new id, so the tracked job id
   * is replaced.
   *
   * The Steam identity of the **currently selected** game is forwarded
   * with it, so the replacement job is generated for the game the
   * administrator has selected rather than the game the replaced job
   * was generated for.
   *
   * @param {object} [source]
   * @param {string} [source.productName] The selected Steam title.
   * @param {number|null} [source.steamAppId] The selected Steam App ID.
   */
  const retryJob = useCallback(async (source = {}) => {
    const jobId = stateRef.current.jobId;
    if (!jobId) return null;

    setJobState((prev) => startAiJobSubmission(prev));

    try {
      const job = await retryAiGenerationJob(jobId, {
        productName: source.productName,
        steamAppId: source.steamAppId,
        // The identity's **intent** is stated explicitly. The retry
        // branch always means "the administrator wants a description for
        // the game currently selected", so the intent is `'identity'` —
        // the backend must never be asked to fall back to the replaced
        // job's game from this branch. A malformed or partial identity
        // is therefore **refused before dispatch** rather than being
        // sent as the legacy null/null payload.
        intent: AI_JOB_RETRY_IDENTITY_PRESENT
      });
      setJobState((prev) => succeedAiJobRetry(prev, job));
      return job;
    } catch (apiError) {
      setJobState((prev) => failAiJobRetry(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to retry the AI description generation.'
      }));
      return null;
    }
  }, []);

  /**
   * Start a generation through the **single** admin action.
   *
   * The admin UI exposes one generation control, and this is the one
   * place that decides which operation it performs. The decision is
   * `resolveAiJobGenerationActionForProduct`'s:
   *
   *   * no job at all → a fresh **create**;
   *   * a **completed** job that belongs to **this** product → a
   *     **retry**, which replaces the visible result and keeps the
   *     attempt chain readable;
   *   * a **completed** job that belongs to **another** product → a
   *     fresh **create**, because a replacement created through the
   *     retry endpoint would inherit the *other* product's identity;
   *   * a **failed** or **cancelled** job → a fresh **create**, because
   *     there is no result to replace — only an attempt to make again.
   *
   * The **failure** behaviour is uniform: the previous draft survives a
   * failed generation. `startAiJobSubmission` clears only the error,
   * and `failAiJobSubmission` / `failAiJobRetry` change nothing else,
   * so the last good translation is still on screen and still
   * applicable.
   *
   * @param {object} source
   * @param {string} source.productName
   * @param {number|null} source.steamAppId
   * @param {string} [source.operationType]
   * @param {string|null} [source.productId]
   * @returns {Promise<object|null>} The created job, or null.
   */
  const generateJob = useCallback(async ({
    productName,
    steamAppId,
    operationType: operation = AI_JOB_OPERATION_TYPES.Create,
    productId: targetProductId = null
  }) => {
    const action = resolveAiJobGenerationActionForProduct(
      stateRef.current,
      targetProductId,
      operation
    );

    // An active job, or an unconfirmed cancellation, occupies the
    // Admin's one-active-job slot. Nothing may be started.
    if (action === null) return null;

    // A replacement of a completed result goes through the retry
    // endpoint, which keeps the attempt chain readable.
    if (action === 'retry') {
      // The replacement job is generated for the Steam game the
      // administrator currently has selected, not the one the replaced
      // job was generated for. The identity is forwarded here so the
      // backend does not have to guess it.
      //
      // The App ID and the name travel together or not at all: a
      // half-supplied identity would be incoherent, and the backend
      // rejects an incoherent one.
      return retryJob({
        productName,
        steamAppId
      });
    }

    const validation = validateAiJobRequest({
      productName,
      steamAppId,
      operationType: operation,
      productId: targetProductId
    });

    if (!validation.ok) {
      setJobState((prev) => failAiJobSubmission(prev, {
        status: 400,
        message: validation.reason
      }));
      return null;
    }

    setJobState((prev) => startAiJobSubmission(prev));

    try {
      const job = await createAiGenerationJob({
        productName,
        steamAppId,
        operationType: operation,
        productId: targetProductId
      });

      setJobState((prev) => succeedAiJobSubmission(prev, job));
      return job;
    } catch (apiError) {
      setJobState((prev) => failAiJobSubmission(prev, {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to start the AI description generation.'
      }));
      return null;
    }
  }, [retryJob]);

  /**
   * Record the administrator's edit to the draft.
   *
   * The edit updates the local working copy and schedules the debounced
   * auto-save.
   *
   * @param {string} text
   */
  const editDraft = useCallback((text) => {
    setJobState((prev) => editAiJobDraft(prev, text));
    setDraftSaveExhausted(false);

    // A permanent discard is in flight: the draft is about to be
    // erased, so it must not be written back.
    if (isDiscardingRef.current) return;

    // The auto-save only runs for a completed job.
    if (!canSaveAiJobDraft(stateRef.current)) return;

    saveAttemptRef.current = 0;
    scheduleDraftSave();
  }, [scheduleDraftSave]);

  /**
   * Discard the draft.
   *
   * This is the **local** clear: it empties the panel and nothing else.
   * The persisted draft stays on the server, and it comes back when the
   * page is refreshed.
   *
   * The **permanent** discard is `discardDraftPermanently`, and the
   * Discard control uses that one.
   */
  const discardDraft = useCallback(() => {
    clearSaveTimers();
    saveAttemptRef.current = 0;
    saveTrailingRef.current = false;
    setDraftSaveExhausted(false);
    setJobState((prev) => discardAiJob(prev));
  }, [clearSaveTimers]);

  /**
   * Permanently discard the persisted draft.
   *
   * The draft is removed **on the server**: the generated result and
   * the Admin's edited draft are both cleared, so the translation does
   * not come back when the page is refreshed or reopened.
   *
   * The job record itself is preserved — its status, its timestamps, its
   * owner and its replacement link all survive — so the history stays
   * readable.
   *
   * ── The ordering that makes this safe ────────────────────────────────────
   * An in-flight auto-save is awaited first, and no new save is
   * scheduled while the discard runs. Without that, a save that started
   * before the delete could land *after* it and put the draft back on
   * the server.
   *
   * ── The failure behaviour ────────────────────────────────────────────────
   * The local state is cleared **only** after the server confirms the
   * discard. When the request fails, the draft stays on screen and the
   * error is reported: a rejected discard must never look like a
   * successful one.
   *
   * @returns {Promise<{ ok: boolean, job: object|null, error: object|null }>}
   *   `ok` is true only when the server confirmed the discard.
   */
  const discardDraftPermanently = useCallback(async () => {
    const jobId = stateRef.current.jobId;

    // Without a job there is nothing persisted to discard, so the
    // local clear is the whole operation.
    if (!jobId) {
      clearSaveTimers();
      saveAttemptRef.current = 0;
      saveTrailingRef.current = false;
      setDraftSaveExhausted(false);
      setJobState((prev) => discardAiJob(prev));
      return { ok: true, job: null, error: null };
    }

    // Block the auto-save for the duration of the discard, and let any
    // save that is already in flight finish first.
    isDiscardingRef.current = true;
    clearSaveTimers();
    saveAttemptRef.current = 0;
    saveTrailingRef.current = false;

    const pendingSave = savePromiseRef.current;
    if (pendingSave) {
      try {
        await pendingSave;
      } catch {
        // The save failed; the discard still proceeds.
      }
    }

    setJobState((prev) => startAiJobDraftDiscard(prev));

    try {
      const job = await discardAiGenerationJobDraft(jobId);

      setDraftSaveExhausted(false);
      setJobState((prev) => succeedAiJobDraftDiscard(prev, job));

      return { ok: true, job, error: null };
    } catch (apiError) {
      // The draft is retained: it is still on screen, and it is still
      // on the server.
      const error = {
        status: apiError?.status ?? 0,
        message: apiError?.message || 'Failed to discard the edited description.'
      };

      setJobState((prev) => failAiJobDraftDiscard(prev, error));

      return { ok: false, job: null, error };
    } finally {
      isDiscardingRef.current = false;
    }
  }, [clearSaveTimers]);

  /**
   * Invalidate the current job's applicability.
   *
   * Called when the product name or the Steam selection changes: the
   * job described a different product.
   */
  const invalidateApplicability = useCallback(() => {
    setJobState((prev) => invalidateAiJobApplicability(prev));
  }, []);

  /* ── The SignalR lifecycle ──────────────────────────────────────────────── */

  /**
   * Handle a notification.
   *
   * The payload is **metadata only**, so it is folded into the state
   * and then the job is fetched through REST. The REST fetch is the
   * authoritative update; the notification only says that one is due.
   */
  const handleNotification = useCallback((payload) => {
    setJobState((prev) => applyJobNotification(prev, payload));
    reconcileFromRest(stateRef.current.jobId);
  }, [reconcileFromRest]);

  /**
   * Handle a reconnect.
   *
   * The connection was lost and re-established, so the notifications
   * that arrived during the gap were missed. The active job is fetched
   * again.
   */
  const handleReconnected = useCallback(() => {
    reconcileFromRest(null);
  }, [reconcileFromRest]);

  /* ── The initial restoration ────────────────────────────────────────────── */

  useEffect(() => {
    setJobState((prev) => startAiJobRestore(prev));
    restoreFromRest();
  }, [restoreFromRest]);

  /* ── The polling fallback ───────────────────────────────────────────────── */

  /**
   * Whether the poll should currently be running.
   *
   * The poll runs while a job is active — **regardless of whether the
   * hub is connected**.
   *
   * ── Why the hub's connectivity is not part of the condition ─────────────
   * The design principle of this module is that **REST is authoritative
   * and SignalR is only a hint**. A notification says "something
   * changed"; the client answers that by fetching the job through REST.
   * The notification channel is therefore *not* allowed to be a
   * correctness dependency.
   *
   * The previous condition included `!hubConnectedRef.current`, which
   * made the poll a fallback for a **disconnected** hub only. That is a
   * strict inversion of the principle: the client would trust the
   * notification channel to be the source of truth precisely when it
   * could not be relied upon to deliver anything.
   *
   * The concrete failure was: the hub reports `Connected`, a single
   * notification is **lost** (a proxy drops the frame, the server
   * restarts, or the notification is published before the client's
   * subscription is established), and no poll is running. Nothing else
   * triggers a REST fetch — the notification is gone, the reconnect
   * never happens, and the job stays `Queued`/`Processing` in the UI
   * indefinitely. The administrator has to reload the page.
   *
   * ── A pending cancellation keeps the poll alive ─────────────────────────
   * A cancel-requested job is still `Processing`: the upstream request
   * has not returned, so the job has not reached a terminal state. The
   * poll therefore keeps running — which is exactly what lets the client
   * notice the moment the backend confirms the cancellation and restore
   * the correct button label.
   *
   * The condition is written in terms of the **job's** status, so it is
   * true for a cancel-requested job exactly as it is for any other
   * running one. The separate `isCancelling` flag (a request that is
   * still in flight) is deliberately not part of the condition: the
   * status is the authoritative fact, and it does not change until the
   * backend has acted.
   */
  const shouldPoll = useCallback(() =>
    stateRef.current.status === AI_JOB_STATUSES.Queued
      || stateRef.current.status === AI_JOB_STATUSES.Processing,
  []);

  /**
   * The poll's current interval, in milliseconds.
   *
   * The hub being connected makes the poll a **safety net** rather than
   * the only update path, so the interval is much slower then. The
   * disconnected interval stays the fast one, because there the poll
   * really is the only way the client learns anything.
   */
  const pollIntervalMs = hubConnected
    ? AI_JOB_POLL_INTERVAL_CONNECTED_MS
    : AI_JOB_POLL_INTERVAL_MS;

  /**
   * The single polling loop.
   *
   * There is exactly **one** interval at any time. It is recreated only
   * when the poll's own condition changes — the job's status, or the
   * hub's connectivity — so the effect re-run never leaves two loops
   * running.
   */
  useEffect(() => {
    if (!shouldPoll()) {
      return undefined;
    }

    const interval = setInterval(() => {
      if (shouldPoll()) {
        reconcileFromRest(null);
      }
    }, pollIntervalMs);

    pollTimerRef.current = interval;

    return () => {
      clearInterval(interval);
      if (pollTimerRef.current === interval) {
        pollTimerRef.current = null;
      }
    };
  }, [hubConnected, jobState.status, pollIntervalMs, shouldPoll, reconcileFromRest]);

  /* ── The SignalR connection ─────────────────────────────────────────────── */

  useEffect(() => {
    let disposed = false;
    // The index into `AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS`. It counts
    // the **initial** connection's failures only, and it is local to this
    // effect instance — so a remount starts a fresh sequence.
    let retryIndex = 0;

    /**
     * Start the hub connection.
     *
     * Exactly one connection is ever live. A second mount effect (React
     * StrictMode) must not start a second connection, and a scheduled
     * retry must not overlap an attempt that is already in flight.
     */
    const start = async () => {
      if (disposed) return;
      if (isConnectingRef.current || connectionRef.current) return;
      isConnectingRef.current = true;

      try {
        const connection = createAiJobHubConnection({
          onNotification: handleNotification,
          onReconnected: handleReconnected,
          onStateChange: (state) => {
            const connected = state === 'Connected' || state === 'Reconnected';
            hubConnectedRef.current = connected;
            setHubConnected(connected);
          }
        });

        connectionRef.current = connection;

        await connection.start();

        if (disposed) {
          // The provider unmounted while the handshake was in flight.
          await connection.stop().catch(() => {});
          return;
        }

        // The connection is established. The initial-connect retry
        // sequence is over, and the **established-connection** path —
        // `withAutomaticReconnect` — takes over from here.
        retryIndex = 0;

        hubConnectedRef.current = true;
        setHubConnected(true);
      } catch {
        // The hub is unavailable, or the handshake failed.
        //
        // This is **not** an error the administrator needs to see: the
        // REST polling fallback covers the gap.
        //
        // ── Why an explicit retry is needed ──────────────────────────────
        // `withAutomaticReconnect` applies to an **established**
        // connection that subsequently drops. A failed `start()` is not
        // that case: there is no established connection to reconnect, so
        // the automatic-reconnect policy never runs. Without an explicit
        // retry the connection would stay `Disconnected` for the lifetime
        // of the page, and the `onreconnected` reconciliation — the hook
        // that re-syncs after missed notifications — would be
        // unreachable.
        //
        // A failed attempt leaves a connection object behind, and it is
        // released here: the next attempt builds a fresh one. A
        // `HubConnection` cannot be restarted after a failed `start()`
        // anyway — the library rejects a `start()` on a connection that
        // is not in the `Disconnected` state.
        const failed = connectionRef.current;
        connectionRef.current = null;
        hubConnectedRef.current = false;
        setHubConnected(false);

        if (failed) {
          failed.stop().catch(() => {});
        }

        scheduleRetry();
      } finally {
        isConnectingRef.current = false;
      }
    };

    /**
     * Schedule the next initial-connect attempt.
     *
     * The sequence is **bounded**: when the delays run out, the client
     * stops trying and the REST polling fallback carries the feature on
     * its own. A server that is down for a long time therefore costs a
     * fixed number of attempts, not an unbounded stream of them.
     *
     * The timer is only scheduled while the provider is alive, and it is
     * cancelled by the effect's cleanup — so a retry can never fire
     * after the provider has unmounted. It is also cancelled when the
     * session expires, because a connection that can no longer be
     * authenticated must not be retried.
     *
     * @returns {boolean} True when an attempt was scheduled.
     */
    const scheduleRetry = () => {
      if (disposed) return false;

      const delay = AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS[retryIndex];
      if (delay === undefined) return false;

      retryIndex += 1;

      connectRetryTimerRef.current = setTimeout(() => {
        connectRetryTimerRef.current = null;
        start();
      }, delay);

      return true;
    };

    start();

    return () => {
      disposed = true;

      // A pending retry must not fire after the unmount.
      clearConnectRetryTimer();

      const connection = connectionRef.current;
      connectionRef.current = null;
      hubConnectedRef.current = false;

      if (connection) {
        // The connection is stopped exactly once, and the stop is not
        // awaited — the component is already unmounting.
        connection.stop().catch(() => {});
      }
    };
  }, [handleNotification, handleReconnected, clearConnectRetryTimer]);

  /* ── The auth-expired event ─────────────────────────────────────────────── */

  useEffect(() => {
    /**
     * The session expired.
     *
     * The connection is stopped, because it can no longer be
     * authenticated, and the existing `AuthContext` logout flow runs.
     *
     * A pending **initial connection** retry is cancelled with it: the
     * retry would only fail the same way, because the session it needs
     * is gone.
     */
    const handleAuthExpired = () => {
      clearConnectRetryTimer();

      const connection = connectionRef.current;
      connectionRef.current = null;
      hubConnectedRef.current = false;

      if (connection) {
        connection.stop().catch(() => {});
      }
    };

    window.addEventListener(AUTH_EXPIRED_LISTENER, handleAuthExpired);

    return () => {
      window.removeEventListener(AUTH_EXPIRED_LISTENER, handleAuthExpired);
    };
  }, [clearConnectRetryTimer]);

  /* ── The unload warning ─────────────────────────────────────────────────── */

  useEffect(() => {
    /**
     * Warn before an unsaved edit is lost to a navigation.
     */
    const handleBeforeUnload = (event) => {
      if (!stateRef.current.editedDraftDirty) return;

      event.preventDefault();
      // The modern browsers require `returnValue` to be set for the
      // prompt to appear.
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  /* ── The cleanup on unmount ─────────────────────────────────────────────── */

  useEffect(() => {
    return () => {
      clearSaveTimers();
      saveAttemptRef.current = 0;
      saveTrailingRef.current = false;
      isSavingDraftRef.current = false;
    };
  }, [clearSaveTimers]);

  /* ── The context value ──────────────────────────────────────────────────── */

  const value = useMemo(() => ({
    ...jobState,
    draftSaveExhausted,
    submitJob,
    cancelJob,
    retryJob,
    generateJob,
    editDraft,
    discardDraft,
    discardDraftPermanently,
    invalidateApplicability,
    reconcileFromRest
  }), [
    jobState,
    draftSaveExhausted,
    submitJob,
    cancelJob,
    retryJob,
    generateJob,
    editDraft,
    discardDraft,
    discardDraftPermanently,
    invalidateApplicability,
    reconcileFromRest
  ]);

  return (
    <AiJobContext.Provider value={value}>
      {children}
    </AiJobContext.Provider>
  );
};

import { useMemo } from 'react';
import {
  Sparkles,
  RefreshCw,
  Check,
  X,
  AlertTriangle,
  Info,
  Loader2,
  Monitor,
  CalendarDays,
  Trash2
} from 'lucide-react';
import {
  extractAiDescriptionMeta,
  extractAiDescriptionPlatformValues,
  extractAiDescriptionRequirements,
  extractAiDescriptionReleaseDate,
  hasAiDescriptionRequirementValues,
  joinAiDescriptionPlatformValues
} from '../../utils/aiDescriptionMapping';
import { resolveAiJobGenerationButton } from '../../utils/aiJobState';
import './AiDescriptionDraftSection.css';

/**
 * Review panel for the AI description translation draft.
 *
 * This component is strictly presentational: it renders the job state
 * and the draft, and reports the administrator's intent through
 * callbacks. It never touches the product form, and it never persists
 * anything.
 *
 * ── What this panel reviews ─────────────────────────────────────────────────
 * The result is not a draft composed from scattered facts — it is a
 * *translation* of an existing Steam store description. The review UI
 * therefore shows what an administrator actually needs in order to
 * accept the result:
 *
 *   * the translated text itself, editable;
 *   * the **release date** and the **Windows / PC requirements**, both
 *     stated as "unknown" rather than invented when Steam omits them;
 *   * the **platform availability** retrieved from Steam.
 *
 * ── Technical metadata is deliberately absent ──────────────────────────────
 * The translation-status banner, the "Translation source" panel and the
 * **warnings block** are **not** rendered. They described the
 * *pipeline's* internals — which Steam fields were translated, whether
 * the source was truncated, the source token count, and the upstream
 * service's own diagnostic codes — which are engineering diagnostics
 * rather than product information. The underlying metadata is still
 * carried by the response, so removing these blocks removes no
 * information the rest of the application depends on.
 *
 * ── Platform availability is read-only ─────────────────────────────────────
 * Steam is the source of platform information, so the retrieved list is
 * authoritative. The panel therefore shows it and **offers no control
 * to change it**: there is no platform selection, and the administrator
 * is never asked to decide. The list is joined into the product form's
 * single platform field automatically on apply, using the form's own
 * existing separator.
 *
 * ── The asynchronous job states ─────────────────────────────────────────────
 * The generation is asynchronous: the browser submits a job and the
 * backend performs the generation later. The panel therefore renders the
 * job's own state — queued, processing, failed, cancelled — and shows
 * the **backend's** progress message verbatim.
 *
 * Two rules govern the wording, and both are load-bearing:
 *
 *   * **No percentage is ever invented.** The backend cannot supply
 *     one, so the panel does not fabricate one.
 *   * **The panel never claims that model inference has begun.** While
 *     the backend's stage is `FetchingData`, the panel shows the
 *     backend's own progress message and substitutes no wording of its
 *     own. Claiming "Generating…" there would be a lie about work the
 *     model has not started.
 */

/**
 * The requirement tier rows, in display order.
 */
const REQUIREMENT_ROWS = [
  { key: 'os', label: 'OS' },
  { key: 'processor', label: 'Processor' },
  { key: 'memory', label: 'Memory' },
  { key: 'graphics', label: 'Graphics' },
  { key: 'storage', label: 'Storage' },
  { key: 'notes', label: 'Notes' }
];

/**
 * The stage labels.
 *
 * `FetchingData` is the only stage the Phase 1 backend writes. The
 * other two are reserved, and the panel renders them defensively so a
 * future backend that emits them is already handled.
 */
const STAGE_LABELS = {
  FetchingData: 'Fetching source data',
  Generating: 'Generating',
  Regenerating: 'Regenerating'
};

/**
 * The message shown while a job is queued and has never been attempted.
 */
const QUEUED_MESSAGE = 'Waiting for the generation worker.';

/**
 * The message shown once a job has been cancelled.
 */
const CANCELLED_MESSAGE = 'The generation was cancelled.';

/**
 * The explanation shown when the draft editor is read-only.
 *
 * The backend refuses a draft save for a job that is not `Completed`, so
 * an edit made under a `Failed` or `Cancelled` job could never be
 * stored. The editor says so plainly, and points at the action that
 * *can* recover the situation.
 */
const DRAFT_READ_ONLY_MESSAGE =
  'Editing is unavailable: this generation did not complete successfully, so edits cannot be saved. Use "Regenerate Translation" to generate a new translation.';

/**
 * The explanation shown when a permanent discard failed.
 *
 * The wording is explicit that the draft is still there: a rejected
 * discard must never look like a successful one.
 */
const DISCARD_FAILED_MESSAGE =
  'The translation could not be discarded, so it is still saved on the server.';

/**
 * The message shown when a cancellation has been requested but the
 * backend has not yet confirmed a terminal cancellation.
 *
 * The wording is deliberate: the upstream request is **still being
 * awaited**. It must never imply that the inference has already
 * stopped, because it has not.
 */
const CANCEL_REQUESTED_MESSAGE =
  'Cancellation requested. Waiting for the current AI request to finish before the job is marked cancelled.';

/**
 * The warning shown once the draft save has exhausted its retries.
 */
const DRAFT_NOT_SAVED_MESSAGE = 'Not saved — copy your text before leaving';

/**
 * Render one requirement tier.
 *
 * A tier with no supplied value is shown as "not stated" rather than
 * being hidden: the administrator needs to know that the requirement is
 * **unknown**, which is different from "there is no requirement".
 *
 * @param {object} props
 * @param {object} props.tier The sparse tier object.
 * @param {string} props.title The tier's title.
 */
const RequirementTier = ({ tier, title }) => {
  const hasValues = hasAiDescriptionRequirementValues(tier);

  return (
    <div className="ai-description-req-tier">
      <h5 className="ai-description-req-tier-title">{title}</h5>

      {!hasValues ? (
        <p className="ai-review-note">
          Not stated by Steam. This stays unknown — no value has been invented for it.
        </p>
      ) : (
        <dl className="ai-description-req-list">
          {REQUIREMENT_ROWS.map((row) => {
            const value = tier?.[row.key];
            const isKnown = typeof value === 'string' && value.trim().length > 0;

            return (
              <div className="ai-description-req-row" key={row.key}>
                <dt className="ai-description-req-label">{row.label}</dt>
                <dd className="ai-description-req-value">
                  {isKnown ? value : <span className="ai-description-unknown">Unknown</span>}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
};

/**
 * Format a timestamp for display.
 *
 * The timestamp is the backend's own; nothing is invented. An
 * unparsable value is returned verbatim so no information is lost.
 *
 * @param {string|null|undefined} value
 * @returns {string}
 */
const formatTimestamp = (value) => {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return String(value);
  return new Date(parsed).toLocaleString();
};

export const AiDescriptionDraftSection = ({
  isGenerating,
  error,
  translation,
  draftText,
  onDraftTextChange,
  onRegenerate,
  onApply,
  onDismiss,
  canApply,
  hasSteamSelection = false,
  /**
   * The Steam game the **draft** was generated from.
   *
   * The draft belongs to one specific Steam game, and the administrator
   * may have pointed the selection at a different game since. This
   * carries the draft's **own** source game — the job's recorded App ID
   * and title — so the panel can state which game the reviewed text
   * actually describes.
   *
   * When it is absent the panel states nothing about the source game, so
   * a standalone rendering is unaffected.
   */
  draftSourceAppId = null,
  draftSourceName = '',
  /**
   * Whether the currently selected Steam game differs from the draft's
   * source game.
   *
   * It is true when the administrator has since selected a different
   * game. The panel then says so explicitly, so the draft can never
   * silently appear to belong to the newly selected game.
   */
  draftSourceDiffersFromSelection = false,
  hasEditedDraft = false,
  isConfirmingReplace = false,
  isConfirmingDiscard = false,
  onRequestReplace,
  onConfirmReplace,
  onCancelReplace,
  onRequestDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  isDisabled = false,
  jobStatus = null,
  jobStage = null,
  jobProgressMessage = '',
  jobAttemptCount = 0,
  jobNextAttemptAt = null,
  jobCancelRequested = false,
  jobErrorCode = null,
  jobErrorMessage = null,
  draftSaveState = 'idle',
  draftSaveExhausted = false,
  isDraftEditable = true,
  isDiscarding = false,
  discardError = null,
  onCancelJob,
  /**
   * Whether a new generation may be started at all.
   *
   * It is false while a job occupies the Admin's one-active-job slot,
   * and while a cancellation is still awaiting the backend's terminal
   * confirmation.
   */
  canGenerate = true,
  isCancelling = false,
  /**
   * The derived label of the single generation control.
   *
   * The label is **derived** by the state module from the actual
   * translation and job lifecycle state, and it is passed in rather
   * than recomputed here: the panel is presentational, and the rules
   * that decide between "Generate Translation", "Regenerate
   * Translation", "Translating..." and "Cancelling..." live in one
   * place — `resolveAiJobGenerationButton`.
   *
   * When it is absent the panel falls back to its own derivation, so a
   * standalone rendering still behaves correctly.
   */
  generationButtonLabel = null,
  /**
   * Whether the single generation control is disabled by the lifecycle
   * state itself — running, or a cancellation that has not been
   * confirmed terminal.
   */
  generationButtonDisabled = false,
  /**
   * Whether this panel is rendered inside the merged
   * "Steam Game Search & AI Description" card.
   *
   * When it is embedded, the panel drops its own card boundary and its
   * own heading: the merged card owns the heading, and a second border
   * inside the card would break the single-card silhouette the redesign
   * asks for. The panel's *content* is unchanged either way.
   */
  embedded = false
}) => {
  const meta = useMemo(() => extractAiDescriptionMeta(translation), [translation]);
  const platforms = useMemo(() => extractAiDescriptionPlatformValues(translation), [translation]);
  const requirements = useMemo(() => extractAiDescriptionRequirements(translation), [translation]);
  const releaseDate = useMemo(() => extractAiDescriptionReleaseDate(translation), [translation]);

  const hasTranslation = Boolean(translation);

  /**
   * Whether the panel is in a busy state.
   *
   * The asynchronous job states are busy: the administrator is waiting.
   * The legacy `isGenerating` prop remains supported so the panel can
   * still be rendered standalone.
   */
  const isBusy = Boolean(isGenerating)
    || jobStatus === 'Queued'
    || jobStatus === 'Processing';

  /**
   * Whether the job is waiting for a backoff-delayed retry.
   */
  const isAwaitingRetry = jobStatus === 'Queued'
    && Number(jobAttemptCount) > 0
    && Boolean(jobNextAttemptAt);

  /**
   * The single generation control's own view of the lifecycle.
   *
   * The label is **derived**, never guessed from the job status alone:
   *
   *   * a cancellation that has **not** been confirmed terminal reads
   *     "Cancelling..." — the upstream request is still in flight;
   *   * a running job reads "Translating...";
   *   * a job that is idle, failed or cancelled reads "Generate
   *     Translation" when no successful translation exists, and
   *     "Regenerate Translation" when one does.
   *
   * The last case is the subtle one. A failed or cancelled
   * **regeneration** keeps the previous successful translation, so the
   * label must still say "Regenerate"; a failed or cancelled **first**
   * generation leaves nothing behind, so it must say "Generate".
   * Deriving that from the job status alone gets it wrong.
   *
   * The derivation lives in `resolveAiJobGenerationButton`, in the state
   * module. It is computed here as a **fallback** for a standalone
   * rendering; the context supplies the authoritative answer.
   */
  const derivedButton = useMemo(() => resolveAiJobGenerationButton({
    status: jobStatus,
    cancelRequested: jobCancelRequested,
    translation,
    lastSuccessfulTranslation: translation ?? null
  }), [jobStatus, jobCancelRequested, translation]);

  const buttonLabel = generationButtonLabel ?? derivedButton.label;
  const buttonDisabledByState = generationButtonDisabled || derivedButton.disabled;

  /**
   * The platform string that is persisted when the administrator applies
   * the result.
   *
   * Steam is the source of platform information, so the retrieved list is
   * authoritative and is joined automatically. The product form's single
   * platform field holds the joined list, using the form's own existing
   * separator (", "), so no platform is discarded and no new format is
   * introduced.
   *
   * `null` means "Steam stated no platform": the platform field is then
   * left exactly as it was, because nothing has been established that
   * could replace it.
   */
  const resolvedPlatform = useMemo(() => {
    if (platforms.length === 0) return null;
    return joinAiDescriptionPlatformValues(platforms);
  }, [platforms]);

  /**
   * The single generation click.
   *
   * There is exactly **one** generation action in the admin UI, and it
   * is labelled "Regenerate Translation" whether the administrator is
   * asking for a first translation, for a replacement of a successful
   * one, or for another attempt after a failure.
   *
   * The one thing it still asks about is the administrator's **own
   * edits**: replacing them is real work being thrown away, so the
   * confirmation is requested first — exactly as it always was.
   */
  const handleRegenerateClick = () => {
    // An edited draft must never be replaced silently: the
    // administrator's edits are real work, and losing them silently is
    // the worst possible outcome.
    if (hasEditedDraft) {
      onRequestReplace();
      return;
    }

    onRegenerate();
  };

  /**
   * The discard click.
   *
   * The discard is permanent: it deletes the saved translation from the
   * server, and it cannot be undone. It is therefore confirmed, and the
   * confirmation says exactly what is lost and what is kept.
   */
  const handleDiscardClick = () => {
    if (onRequestDiscard) {
      onRequestDiscard();
      return;
    }

    onDismiss();
  };

  /**
   * The visible save-state line.
   *
   * @returns {string|null} The line, or null when there is nothing to say.
   */
  const saveStateLine = (() => {
    if (draftSaveExhausted) return DRAFT_NOT_SAVED_MESSAGE;
    if (draftSaveState === 'saving') return 'Saving…';
    if (draftSaveState === 'saved') return 'Saved';
    if (draftSaveState === 'error') return 'Could not save — retrying';
    return null;
  })();

  /**
   * The panel's own heading.
   *
   * The merged card carries the single heading for both panels, so the
   * embedded rendering drops this one.
   */
  const header = embedded ? null : (
    <div className="ai-draft-header">
      <h3 className="form-card-title ai-draft-title">
        <Sparkles size={15} aria-hidden="true" />
        Translated Description
      </h3>
    </div>
  );

  const panel = (
    <>
      {header}

      {/* ── Controls ─────────────────────────────────────────────────────── */}
      <div className="ai-draft-controls">
        {/* ── The single generation control ────────────────────────────────
            There is exactly ONE generation action in this panel. Its
            **label** is derived from the actual translation and job
            lifecycle state:

              * no successful translation, idle → "Generate Translation";
              * a successful translation exists → "Regenerate Translation";
              * a generation running            → "Translating...";
              * a cancellation pending          → "Cancelling...".

            The context decides which operation it performs, so no
            second control is needed — and no second control is shown,
            so there is never a second visible way to start an
            equivalent generation request. */}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={handleRegenerateClick}
          disabled={isBusy || buttonDisabledByState || isDisabled || !canGenerate}
          title="Starts a new translation for the selected Steam game. A successful result replaces the current translation."
        >
          {isBusy || buttonDisabledByState ? (
            <Loader2 size={14} className="ai-spin" aria-hidden="true" />
          ) : (
            <RefreshCw size={14} aria-hidden="true" />
          )}
          {buttonLabel}
        </button>

        {/* The permanent discard. It uses the destructive styling, so it
            can never be mistaken for the neutral Cancel control, and it
            is hidden while a job is running — a discard that cannot stop
            the running job would be misleading. */}
        {hasTranslation && !isBusy && (
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDiscardClick}
            disabled={isDisabled || isDiscarding}
            title="Permanently deletes the saved translation from the server. The job record stays in the job history."
          >
            {isDiscarding ? (
              <Loader2 size={14} className="ai-spin" aria-hidden="true" />
            ) : (
              <Trash2 size={14} aria-hidden="true" />
            )}
            {isDiscarding ? 'Discarding...' : 'Discard translation'}
          </button>
        )}

        {/* The cancellation control. It is offered while a job is
            running, and it is disabled while the cancellation request
            is in flight. It stops the *job*; it never deletes
            anything, which is what separates it from the Discard
            control. */}
        {jobStatus && jobStatus !== 'Completed' && jobStatus !== 'Failed' && jobStatus !== 'Cancelled' && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onCancelJob}
            disabled={isCancelling || jobCancelRequested || isDisabled}
            title="Stops the running generation. It does not delete the translation."
          >
            <X size={14} aria-hidden="true" />
            {jobCancelRequested ? 'Cancellation requested' : 'Cancel'}
          </button>
        )}
      </div>

      {/* ── The busy state ───────────────────────────────────────────────── */}
      {isBusy && (
        <p className="ai-draft-status" role="status" aria-live="polite">
          <Loader2 size={14} className="ai-spin" aria-hidden="true" />
          {jobStatus === 'Queued'
            ? (isAwaitingRetry
              ? `The provider did not respond in time. Retrying — next attempt at ${formatTimestamp(jobNextAttemptAt)}.`
              : QUEUED_MESSAGE)
            : (jobStatus === 'Processing'
              ? (jobCancelRequested
                ? CANCEL_REQUESTED_MESSAGE
                : `${STAGE_LABELS[jobStage] || 'Working'}${jobProgressMessage ? ` — ${jobProgressMessage}` : ''}${jobStage === 'Regenerating' && Number(jobAttemptCount) > 0 ? ` (attempt ${jobAttemptCount})` : ''}`)
              : 'Translating the Steam description. Please wait.')}
        </p>
      )}

      {/* ── The waiting-for-a-retry detail ──────────────────────────────── */}
      {isAwaitingRetry && (
        <p className="ai-draft-status" role="status" aria-live="polite">
          <Info size={14} aria-hidden="true" />
          {`Attempt ${jobAttemptCount} so far. Next attempt at ${formatTimestamp(jobNextAttemptAt)}.`}
        </p>
      )}

      {/* ── The cancellation-requested detail ───────────────────────────── */}
      {jobCancelRequested && jobStatus === 'Processing' && (
        <p className="ai-draft-status" role="status" aria-live="polite">
          <Info size={14} aria-hidden="true" />
          {CANCEL_REQUESTED_MESSAGE}
        </p>
      )}

      {/* ── The cancelled state ─────────────────────────────────────────── */}
      {jobStatus === 'Cancelled' && (
        <p className="ai-draft-status" role="status" aria-live="polite">
          <Info size={14} aria-hidden="true" />
          {CANCELLED_MESSAGE}
        </p>
      )}

      {/* The read-only explanation is also shown when there is no
          translation to review, so the administrator is always told why
          the editor is unavailable. */}
      {!isDraftEditable && !hasTranslation && (jobStatus === 'Failed' || jobStatus === 'Cancelled') && (
        <p className="ai-draft-status ai-draft-readonly-note" role="status" aria-live="polite">
          <Info size={14} aria-hidden="true" />
          {DRAFT_READ_ONLY_MESSAGE}
        </p>
      )}

      {/* ── The failed state ────────────────────────────────────────────── */}
      {jobStatus === 'Failed' && (
        <div className="ai-draft-error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            {jobErrorCode && (
              <p className="ai-draft-error-detail">
                {`Error code: ${jobErrorCode}`}
              </p>
            )}
            <p className="ai-draft-error-message">
              {jobErrorMessage || 'The AI description generation failed.'}
            </p>
          </div>
        </div>
      )}

      {/* ── Error ────────────────────────────────────────────────────────── */}
      {error && !isBusy && !jobStatus && (
        <div className="ai-draft-error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            <p className="ai-draft-error-message">{error.message}</p>
            {error.status === 400 && (
              <p className="ai-draft-error-detail">
                The request was rejected. Select a Steam game and check the product name.
              </p>
            )}
            {error.status === 404 && (
              <p className="ai-draft-error-detail">
                Steam has no store description for this App ID. It may be the wrong game, or the
                game may publish no description.
              </p>
            )}
            {error.status === 409 && (
              <p className="ai-draft-error-detail">
                The Steam App ID belongs to a different game. Clear it or select the right one,
                then regenerate.
              </p>
            )}
            {error.status === 429 && (
              <p className="ai-draft-error-detail">
                The translation service is rate-limiting requests. Wait a moment and try again.
              </p>
            )}
            {error.status === 502 && (
              <p className="ai-draft-error-detail">
                The AI returned an invalid or incomplete response, or Steam could not be reached.
                You can try again — nothing was changed.
              </p>
            )}
            {error.status === 503 && (
              <p className="ai-draft-error-detail">
                AI translation may be switched off on the server. Ask an administrator to check
                the AI configuration.
              </p>
            )}
            {error.status === 504 && (
              <p className="ai-draft-error-detail">
                The translation did not finish in time. You can try again — nothing was changed.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── Empty state ──────────────────────────────────────────────────── */}
      {!hasTranslation && !isBusy && !error && !jobStatus && (
        <p className="ai-draft-status">
          <Info size={14} aria-hidden="true" />
          Search Steam above and select a game, then translate its store description into
          Vietnamese. Nothing is saved until you apply it and save the product.
        </p>
      )}

      {/* ── Steam retrieval hint ────────────────────────────────────────── */}
      {/*!hasTranslation && !isBusy && !error && !jobStatus && !hasSteamSelection && (
        <p className="ai-draft-status ai-draft-steam-hint">
          <Info size={14} aria-hidden="true" />
          No Steam game is selected. A translation needs the Steam store description as its
          source, so select a game above first.
        </p>
      )*/}

      {/* ── The discard failure ─────────────────────────────────────────── */}
      {discardError && (
        <div className="ai-draft-error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            <p className="ai-draft-error-message">{discardError.message}</p>
            <p className="ai-draft-error-detail">{DISCARD_FAILED_MESSAGE}</p>
          </div>
        </div>
      )}

      {/* ── Regenerate confirmation ──────────────────────────────────────── */}
      {isConfirmingReplace && (
        <div className="ai-description-confirm" role="alertdialog" aria-label="Replace edited translation">
          <AlertTriangle size={15} aria-hidden="true" />
          <div className="ai-description-confirm-body">
            <p className="ai-description-confirm-title">Replace your edited translation?</p>
            <p className="ai-description-confirm-text">
              You edited the translated text. Regenerating replaces it with a fresh translation
              and your edits are lost.
            </p>
            <div className="ai-description-confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onCancelReplace}
                disabled={isBusy || isDisabled}
              >
                Keep My Edit
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={onConfirmReplace}
                disabled={isBusy || isDisabled}
              >
                Replace It
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── The permanent discard confirmation ───────────────────────────── */}
      {isConfirmingDiscard && (
        <div className="ai-description-confirm ai-description-confirm-danger" role="alertdialog" aria-label="Discard the saved translation">
          <AlertTriangle size={15} aria-hidden="true" />
          <div className="ai-description-confirm-body">
            <p className="ai-description-confirm-title">Discard the saved translation?</p>
            <p className="ai-description-confirm-text">
              This permanently deletes the translated text and your edits from the server. It
              will not come back when you reload this page. The job itself stays in your job
              history with its status and timestamps.
            </p>
            <div className="ai-description-confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onCancelDiscard}
                disabled={isBusy || isDisabled}
              >
                Keep It
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={onConfirmDiscard}
                disabled={isBusy || isDisabled}
              >
                Discard permanently
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Translation review ───────────────────────────────────────────── */}
      {hasTranslation && (
        <div className="ai-draft-body">
          {/* ── The draft's source game ───────────────────────────────────────
              The draft is a translation of one specific Steam game. The
              administrator may have pointed the selection at a different
              game since, so the panel states which game the reviewed text
              is actually about. Without this, an old draft could appear
              to belong to the newly selected game. */}
          {draftSourceName && (
            <div className="ai-review-block ai-review-group">
              <h4 className="ai-review-title">
                <Info size={14} aria-hidden="true" />
                Generated from
              </h4>

              <div className="ai-review-item">
                <span className="ai-review-item-label">Steam game</span>
                <span className="ai-review-item-value">
                  {draftSourceName}
                  {Number.isInteger(Number(draftSourceAppId)) && Number(draftSourceAppId) > 0
                    ? ` (App ID ${Number(draftSourceAppId)})`
                    : ''}
                </span>
              </div>

              {draftSourceDiffersFromSelection && (
                <p className="ai-review-note">
                  This translation was generated for the Steam game above. The current Steam
                  selection is different, so the translation still describes the game it was
                  generated from.
                </p>
              )}
            </div>
          )}

          {/* The translated description — the main content area once a
              result exists. */}
          <div className="form-field form-field-full">
            <label className="input-label" htmlFor="ai-description-draft-text">
              Translated Description
            </label>
            <textarea
              id="ai-description-draft-text"
              className="form-textarea ai-draft-textarea"
              value={draftText}
              onChange={(event) => onDraftTextChange(event.target.value)}
              rows={10}
              disabled={isBusy}
              readOnly={!isDraftEditable}
              aria-readonly={!isDraftEditable}
            />

            {/* The editor is read-only when the current job cannot
                accept a draft update. The reason is stated plainly, and
                the recovery action is named. */}
            {!isDraftEditable && (
              <p className="ai-draft-status ai-draft-readonly-note" role="status" aria-live="polite">
                <Info size={14} aria-hidden="true" />
                {DRAFT_READ_ONLY_MESSAGE}
              </p>
            )}

            {/* The save-state line. It is a polite live region, so a
                screen reader announces the change without interrupting
                the administrator's typing. */}
            {saveStateLine && (
              <p className="ai-draft-status" role="status" aria-live="polite">
                {saveStateLine}
              </p>
            )}

            {/* After the retries are exhausted the warning is
                persistent: the text is still unsaved, and it must be
                copied before the administrator leaves. */}
            {draftSaveExhausted && (
              <p className="ai-draft-error-message" role="alert">
                {DRAFT_NOT_SAVED_MESSAGE}
              </p>
            )}

            {/* The word count is the one piece of metadata that has
                practical value here: it tells the administrator how much
                text there is without them having to count it.

                The language is **not** shown — Vietnamese is what this
                feature always produces, so stating it teaches nothing.
                The generation target is not shown either: it is an
                internal quality guideline, not an administrator-facing
                requirement, and presenting it as anything else would
                make a perfectly good description look defective. */}
            <span className="input-hint">
              {`${meta.wordCount} words`}
            </span>
          </div>

          {/* ── The Steam-derived product metadata ──────────────────────────
              These three facts all come from the same Steam store page
              and are applied to the same product, so they are presented
              as one group rather than as three independent diagnostic
              panels. The border is kept around the group, and the
              individual facts are separated by whitespace alone. */}
          <div className="ai-review-block ai-review-group">
            <h4 className="ai-review-title">
              <Info size={14} aria-hidden="true" />
              Steam details
            </h4>

            {/* Release date */}
            <div className="ai-review-item">
              <span className="ai-review-item-label">
                <CalendarDays size={13} aria-hidden="true" />
                Release date
              </span>
              <span className="ai-review-item-value">
                {releaseDate || 'Not stated by Steam'}
              </span>
            </div>

            {/* Platforms — read-only; Steam is the source of truth. */}
            <div className="ai-review-item">
              <span className="ai-review-item-label">Platform availability</span>
              {platforms.length === 0 ? (
                <span className="ai-review-item-value">Not stated by Steam</span>
              ) : (
                <ul className="ai-chip-list">
                  {platforms.map((platform) => (
                    <li key={platform} className="ai-chip">
                      {platform}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Windows / PC requirements */}
            <div className="ai-review-item">
              <span className="ai-review-item-label">
                <Monitor size={13} aria-hidden="true" />
                Windows / PC requirements
              </span>
              <div className="ai-review-item-body">
                <RequirementTier tier={requirements.minimum} title="Minimum" />
                <RequirementTier tier={requirements.recommended} title="Recommended" />
              </div>
            </div>
          </div>

          {/* Apply */}
          <div className="ai-draft-controls ai-draft-apply-row">
            <button
              type="button"
              className="btn btn-primary ai-draft-apply-button"
              onClick={() => onApply(resolvedPlatform)}
              disabled={isBusy || isDisabled || !canApply}
            >
              <Check size={14} aria-hidden="true" />
              Apply to Form
            </button>
          </div>
        </div>
      )}
    </>
  );

  if (embedded) {
    return <div className="ai-draft-embedded">{panel}</div>;
  }

  return (
    <section className="form-card ai-description-draft-card">
      {panel}
    </section>
  );
};

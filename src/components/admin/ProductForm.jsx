import React, { useEffect, useMemo, useState, useRef, useCallback } from 'react';
import { Plus, X, GripVertical, Image as ImageIcon, Layout, Flag, Images, Search, ChevronDown, Check, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { getCategories, getTags, uploadProductImage, uploadBulkProductImages } from '../../services/productService';
import { getPublishers } from '../../services/publisherService';
import { getDevelopers } from '../../services/developerService';
import { searchSteamGames } from '../../services/steamSearchService';
import {
  buildAiDescriptionApplyPatch,
  mergeAiDescriptionRequirements
} from '../../utils/aiDescriptionMapping';
import {
  cancelAiDescriptionDiscardConfirmation,
  cancelAiDescriptionReplaceConfirmation,
  confirmAiDescriptionDiscard,
  confirmAiDescriptionReplace,
  createAiDescriptionState,
  discardAiDescription,
  editAiDescriptionText,
  requestAiDescriptionDiscardConfirmation,
  requestAiDescriptionReplaceConfirmation
} from '../../utils/aiDescriptionState';
import {
  AI_JOB_OPERATION_TYPES,
  validateAiJobRequest
} from '../../utils/aiJobRequest';
import {
  canEditAiJobDraft,
  canSubmitAiJob,
  hasEditedAiJobDraft,
  isAiJobDraftApplicableToProduct,
  readAiJobProductName,
  resolveAiJobGenerationButton,
  shouldHideSteamSearchResults
} from '../../utils/aiJobState';
import { useAiJobs } from '../../hooks/useAiJobs';
import {
  canSearchSteam,
  selectedAppId
} from '../../utils/steamSearchRequest';
import {
  clearSteamSearchForNewName,
  createSteamSearchState,
  failSteamSearch,
  isStaleSteamResponse,
  resetSteamSearch,
  startSteamSearch,
  succeedSteamSearch,
  toggleSteamCandidate
} from '../../utils/steamSearchState';
import { SteamAiDescriptionSection } from './SteamAiDescriptionSection';
import './ProductForm.css';

const createInitialErrors = () => ({
  name: '',
  description: '',
  price: '',
  publisherIds: '',
  developerIds: '',
  platform: '',
  cardImage: '',
  categoryId: '',
  discountPercentage: ''
});

const createEmptyRequirementSpec = () => ({
  os: '',
  processor: '',
  memory: '',
  graphics: '',
  storage: '',
  notes: ''
});

const normalizeRequirementSpec = (spec) => {
  const fallback = createEmptyRequirementSpec();
  return {
    os: spec?.os ?? fallback.os,
    processor: spec?.processor ?? fallback.processor,
    memory: spec?.memory ?? fallback.memory,
    graphics: spec?.graphics ?? fallback.graphics,
    storage: spec?.storage ?? fallback.storage,
    notes: spec?.notes ?? fallback.notes
  };
};

const normalizeImageEntry = (image) => {
  if (typeof image === 'string') return { id: null, url: image };
  return {
    id: image?.id ?? image?.Id ?? null,
    url: image?.url ?? image?.Url ?? image?.imageUrl ?? image?.ImageUrl ?? ''
  };
};

const normalizeTagIds = (ids) => (Array.isArray(ids) ? ids.filter(Boolean) : []);

/**
 * Normalizes a multi-value selection to a de-duplicated array of ids.
 * Used for PublisherIds / DeveloperIds so the request payload can never
 * carry the same id twice.
 */
const normalizeIdList = (ids) =>
  Array.from(new Set((Array.isArray(ids) ? ids : []).filter(Boolean)));

const createInitialImagesData = (initialData) => {
  const rawImages = normalizeImageEntries(initialData?.images, initialData?.imageUrls);

  return {
    cardImage: rawImages.find((_, i) => i === 0) || null,
    heroImage: rawImages.find((_, i) => i === 1) || null,
    galleryImages: rawImages.slice(2)
  };
};

const normalizeImageEntries = (images = [], fallbackUrls = []) => {
  const source = Array.isArray(images) && images.length > 0 ? images : fallbackUrls;
  return source
    .map(normalizeImageEntry)
    .map((image) => ({
      id: image.id || null,
      url: typeof image.url === 'string' ? image.url : ''
    }))
    .filter((image) => image.url.trim().length > 0);
};

const createInitialData = (initialData) => ({
  name: '',
  description: '',
  price: '',
  discountPercentage: '',
  publisherIds: [],
  developerIds: [],
  releaseDate: '',
  platform: '',
  categoryId: '',
  tagIds: [],
  systemRequirements: {
    minimum: createEmptyRequirementSpec(),
    recommended: createEmptyRequirementSpec()
  },
  ...initialData,
  ...createInitialImagesData(initialData),
  systemRequirements: {
    minimum: normalizeRequirementSpec(initialData?.systemRequirements?.minimum),
    recommended: normalizeRequirementSpec(initialData?.systemRequirements?.recommended)
  }
});

const ImageUploadSlot = ({
  image,
  onUpload,
  onRemove,
  isUploading,
  uploadError,
  disabled,
  label,
  helperText,
  aspectRatio = 'square',
  accent = false
}) => {
  const inputRef = useRef(null);

  const handleFileChange = (event) => {
    const file = event.target.files?.[0] || null;
    if (file) onUpload(file);
    event.target.value = '';
  };

  return (
    <div className={`image-slot ${image ? 'has-image' : ''} ${aspectRatio === 'banner' ? 'banner-slot' : ''} ${accent ? 'accent-slot' : ''}`}>
      <input
        ref={inputRef}
        id={`file-input-${label.replace(/\s+/g, '-').toLowerCase()}`}
        className="file-input-hidden"
        type="file"
        accept="image/jpeg,image/jpg,image/png,image/webp"
        onChange={handleFileChange}
        disabled={disabled || isUploading}
      />

      {image ? (
        <div className="image-slot-preview">
          <img src={image.url} alt={label} />
          <div className="image-slot-actions">
            <button
              type="button"
              className="image-slot-action-btn replace-btn"
              onClick={() => inputRef.current?.click()}
              disabled={disabled || isUploading}
              title="Replace image"
            >
              Replace
            </button>
            <button
              type="button"
              className="image-slot-action-btn remove-btn"
              onClick={onRemove}
              disabled={disabled || isUploading}
              title="Remove image"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`image-slot-placeholder ${isUploading ? 'uploading' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => {
            if (disabled || isUploading) return;
            inputRef.current?.click();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (!disabled && !isUploading) inputRef.current?.click();
            }
          }}
        >
          {isUploading ? (
            <div className="tile-spinner" />
          ) : (
            <>
              <Plus size={20} className="slot-icon" />
              <span className="slot-label">Upload Image</span>
            </>
          )}
        </div>
      )}

      {uploadError && <span className="input-error-message slot-error">{uploadError}</span>}
    </div>
  );
};

const GalleryImageTile = ({
  image,
  index,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  isDragging,
  disabled
}) => {
  const handleDragStart = (e) => {
    e.dataTransfer.effectAllowed = 'move';
    onDragStart(index);
  };

  return (
    <div
      className={`gallery-tile ${isDragging ? 'dragging' : ''}`}
      draggable
      onDragStart={handleDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <img src={image.url} alt={`Gallery image ${index + 1}`} />
      <div className="gallery-tile-overlay">
        <button
          type="button"
          className="gallery-drag-handle"
          title="Drag to reorder"
          tabIndex={-1}
        >
          <GripVertical size={14} />
        </button>
        <button
          type="button"
          className="gallery-remove-btn"
          onClick={() => onRemove(index)}
          disabled={disabled}
          title="Remove image"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
};

export const ProductForm = ({
  mode,
  initialData,
  onSubmit,
  onCancel,
  isSubmitting = false,
  operationType = AI_JOB_OPERATION_TYPES.Create,
  productId = null
}) => {
  const [formData, setFormData] = useState(createInitialData(initialData));
  const [errors, setErrors] = useState(createInitialErrors());
  const [categories, setCategories] = useState([]);
  const [tags, setTags] = useState([]);
  const [publishers, setPublishers] = useState([]);
  const [developers, setDevelopers] = useState([]);
  const [isLookupLoading, setIsLookupLoading] = useState(true);
  const [lookupError, setLookupError] = useState('');

  const [uploadingSlot, setUploadingSlot] = useState(null);
  const [uploadErrors, setUploadErrors] = useState({});

  const [bulkUploadProgress, setBulkUploadProgress] = useState({ active: false, done: 0, total: 0, failed: [] });

  const [galleryDragIndex, setGalleryDragIndex] = useState(null);

  const [galleryInputKey, setGalleryInputKey] = useState(0);
  const galleryFileInputRef = useRef(null);
  const galleryBulkFileInputRef = useRef(null);

  const [isCategoryMenuOpen, setIsCategoryMenuOpen] = useState(false);
  const [categorySearchTerm, setCategorySearchTerm] = useState('');
  const [isTagsMenuOpen, setIsTagsMenuOpen] = useState(false);
  const [tagSearchTerm, setTagSearchTerm] = useState('');
  const [isPublisherMenuOpen, setIsPublisherMenuOpen] = useState(false);
  const [publisherSearchTerm, setPublisherSearchTerm] = useState('');
  const [isDeveloperMenuOpen, setIsDeveloperMenuOpen] = useState(false);
  const [developerSearchTerm, setDeveloperSearchTerm] = useState('');

  // ── AI translation draft state ─────────────────────────────────────────
  // A *translation*, held apart from `formData`. It reaches the product
  // form only through an explicit Apply.
  //
  // The transitions live in `utils/aiDescriptionState.js` as pure
  // functions, so the lifecycle rules are verifiable without a DOM.
  const [aiDescription, setAiDescription] = useState(createAiDescriptionState);
  // Monotonic request id. A response whose id is not the latest one is
  // discarded, so a slow translation can never overwrite a newer draft,
  // and a response for a previous product name or Steam selection can
  // never replace the current draft.
  const aiDescriptionRequestIdRef = useRef(0);
  // A synchronous in-flight flag. It closes the window in which two
  // clicks in the same tick would both issue a request: React has not
  // re-rendered yet, so the state flag would still read `false`.
  const aiDescriptionInFlightRef = useRef(false);

  // ── The asynchronous generation job ────────────────────────────────────
  // The generation is asynchronous: the browser submits a job and the
  // backend performs the generation later. The job state, the SignalR
  // connection, the REST reconciliation and the debounced draft
  // auto-save all live in the admin-scoped `AiJobContext`.
  const jobContext = useAiJobs();

  const {
    status: jobStatus,    stage: jobStage,
    progressMessage: jobProgressMessage,
    attemptCount: jobAttemptCount,
    cancelRequested: jobCancelRequested,
    lastSuccessfulTranslation: jobLastSuccessfulTranslation,
    nextAttemptAt: jobNextAttemptAt,
    errorCode: jobErrorCode,
    errorMessage: jobErrorMessage,
    error: jobError,
    translation: jobTranslation,
    editedDraft: jobEditedDraft,
    draftSaveState,
    draftSaveExhausted,
    isSubmitting: isJobSubmitting,
    isCancelling: isJobCancelling,
    isDiscardingDraft: isJobDiscardingDraft,
    discardError: jobDiscardError,
    // The job's own identity. The context spreads the job state, so it
    // already carries the job's `operationType` and `productId`. They are
    // aliased here because the form has props of the same name, and the
    // two meanings must never be confused: the **props** describe the
    // product being edited, the **job's** describe the product the job
    // was created for.
    operationType: jobOperationType,
    productId: jobProductId,
    cancelJob,
    generateJob,
    editDraft,
    discardDraft,
    discardDraftPermanently,
    invalidateApplicability
  } = jobContext;

  /**
   * Whether the job's draft belongs to **this** product.
   *
   * ── Why this check exists ────────────────────────────────────────────────
   * The `AiJobProvider` is mounted once around the admin `Outlet`, so
   * the job context is shared across every admin page and it survives
   * product navigation. The provider also restores the Admin's most
   * recent job on mount — and it deliberately restores a `Completed`
   * one, because that job may carry a persisted draft.
   *
   * The consequence is that the job on screen can describe a
   * **different** product from the one the form is editing. Applying
   * such a draft writes the other product's description — and, when the
   * name field is blank, the other product's Steam title — into this
   * product's form. That is a data-integrity defect.
   *
   * The rule itself lives in `utils/aiJobState.js` as the pure
   * predicate `isAiJobDraftApplicableToProduct`, so it is verifiable
   * without a DOM.
   */
  const jobDraftAppliesToThisProduct = isAiJobDraftApplicableToProduct(
    { operationType: jobOperationType, productId: jobProductId },
    productId,
    operationType
  );

  /**
   * The draft the panel shows.
   *
   * The job's draft is authoritative once the job has produced a
   * result. Before that — while the job is queued or processing — the
   * legacy translation state holds the draft, so the panel keeps
   * rendering it.
   *
   * ── The product scope ───────────────────────────────────────────────────
   * A draft that belongs to a **different** product is not shown at
   * all. It is not "shown but not applicable": it is not shown, because
   * rendering another product's translation inside this product's form
   * is itself the confusion the check exists to prevent.
   *
   * The job itself is **not** touched by this. The job keeps its
   * identity, its status and its saved server-side draft, and the
   * administrator can still cancel it or retry it. Only the *applicability
   * of its result to this form* is withdrawn.
   */
  const hasJobResult = Boolean(jobTranslation) && jobDraftAppliesToThisProduct;
  const panelTranslation = hasJobResult ? jobTranslation : aiDescription.translation;
  const panelDraftText = hasJobResult ? jobEditedDraft : aiDescription.text;

  /**
   * Whether the administrator has edited the draft.
   *
   * The comparison is against the *generated* text, so an edit that
   * happens to restore the original text is not reported as an edit.
   *
   * ── One implementation ──────────────────────────────────────────────────
   * The predicate is the **shared** `hasEditedAiJobDraft` from
   * `utils/aiJobState.js`, not a second copy of it. It is the predicate
   * that decides whether the administrator's edits are real work — the
   * predicate behind the "replace your edited translation?"
   * confirmation, i.e. the guard against silently destroying work. The
   * implementation that runs in the browser therefore has to be the one
   * the test suite exercises.
   *
   * The shared predicate also settles the **empty-draft** case: an empty
   * draft is never an edit. The previous inline copy compared `''`
   * against the generated text and therefore reported an empty draft as
   * "edited" whenever a translation existed — which raised a spurious
   * confirmation dialog for a draft nobody had touched.
   */
  const hasEditedDraft = hasJobResult
    ? hasEditedAiJobDraft({ editedDraft: jobEditedDraft, translation: jobTranslation })
    : hasEditedAiJobDraft({
      editedDraft: aiDescription.text,
      translation: aiDescription.translation
    });

  /**
   * Whether the draft editor may accept input.
   *
   * The backend refuses a draft save for a job that is not `Completed`,
   * so a `Failed` or `Cancelled` job's draft can never be persisted.
   * The editor is therefore read-only in those states: silently
   * accepting text that could never be saved would be the worst
   * possible outcome.
   *
   * A `Completed` job keeps the normal editing and the debounced
   * auto-save.
   */
  const isDraftEditable = canEditAiJobDraft({
    jobId: jobContext.jobId,
    status: jobStatus
  });

  /**
   * Whether a new job may be submitted.
   *
   * The rule is the backend's own one-active-job rule, plus the
   * unacknowledged-cancellation window: a cancel-requested processing
   * job still holds the upstream request, so the Generate control stays
   * disabled until the cancellation is confirmed terminal.
   */
  const canGenerate = canSubmitAiJob({
    status: jobStatus,
    isCancelling: isJobCancelling,
    cancelRequested: jobCancelRequested
  }) && !isJobSubmitting;

  /**
   * The single generation control's derived label.
   *
   * The label is derived from the **actual** translation and job
   * lifecycle state, never from the latest job's status alone:
   *
   *   * no successful translation; idle → "Generate Translation";
   *   * a successful translation exists → "Regenerate Translation";
   *   * a generation running → "Translating...";
   *   * a cancellation pending → "Cancelling...";
   *   * a first generation that failed or was cancelled → "Generate
   *     Translation" (nothing succeeded, so there is nothing to
   *     replace);
   *   * a regeneration that failed or was cancelled → "Regenerate
   *     Translation" (the previous successful translation survives).
   *
   * The remembered `lastSuccessfulTranslation` is what makes the last
   * two cases distinguishable from each other.
   */
  const generationButton = resolveAiJobGenerationButton({
    status: jobStatus,
    cancelRequested: jobCancelRequested,
    translation: jobTranslation,
    lastSuccessfulTranslation: jobLastSuccessfulTranslation
  });

  /**
   * Whether the Steam search results list is hidden.
   *
   * The list is the only control that changes the **selected Steam
   * game**, and the selected game is the *source* of a running
   * generation. Changing it while a generation is in flight would be
   * incoherent, so the list is hidden for the duration of the operation.
   *
   * The visibility is **derived from the actual job lifecycle state** —
   * never from a timeout. A pending cancellation is still an active
   * operation: the upstream request is still in flight, so the list
   * stays hidden until the backend confirms a terminal state.
   *
   * A terminal state — `Completed`, `Failed` or `Cancelled` — restores
   * the list in every case, including the two where there is no
   * successful draft: the administrator may well want to pick a
   * different game and try again.
   */
  const hideSteamResults = shouldHideSteamSearchResults({
    status: jobStatus,
    cancelRequested: jobCancelRequested,
    isCancelling: isJobCancelling
  });

  /**
   * The Steam game the **draft** was generated from.
   *
   * The job recorded the App ID of the game it was generated for, and
   * that never changes afterwards. The App ID is the authoritative
   * association: it is the one field the backend always records from the
   * request, for every operation type.
   *
   * The **title** travels with the draft itself. The backend stamps the
   * product name into the draft's own persisted payload when the
   * generation succeeds, so the title is read from the draft rather
   * than from the browser's transient selection — which is empty after a
   * refresh, a navigation, or a logout and a later login.
   *
   * The values that depend on the *selection* are derived further down,
   * once the Steam search state has been declared.
   */
  const draftSourceAppId = hasJobResult ? jobContext.steamAppId : null;

  /**
   * The product name the draft was generated for.
   *
   * It is read from the **draft's own payload**, so it is the name that
   * belongs to the translated description on screen. It is never taken
   * from the current Steam selection, so changing — or clearing — the
   * selection cannot change which game the draft describes.
   *
   * A draft persisted before the name was stored carries none, and the
   * name is then simply unknown — it is never invented.
   */
  const draftProductName = hasJobResult
    ? readAiJobProductName(jobTranslation)
    : '';

  // ── Steam game search state ──────────────────────────────────────────
  // The selected Steam candidate is deliberately held outside
  // `formData`, so it can never reach the product payload and can never
  // be written to the product database. It is transient request context
  // for the AI translation endpoint only.
  //
  // The transitions live in `utils/steamSearchState.js` as pure
  // functions, so the lifecycle rules are verifiable without a DOM.
  const [steamSearch, setSteamSearch] = useState(createSteamSearchState);
  // Monotonic request id. A response whose id is not the latest one is
  // discarded, so a slow search can never overwrite newer results.
  const steamSearchRequestIdRef = useRef(0);

  /**
   * Whether the currently selected candidate is the draft's source game.
   *
   * It is derived **after** the Steam search state is declared, because
   * it reads the current selection.
   */
  const draftSelectionIsSource = Boolean(
    hasJobResult
    && steamSearch.selected
    && Number(steamSearch.selected.appId) === Number(draftSourceAppId)
  );

  /**
   * The draft's source-game title, when it is known.
   *
   * It is the name the **draft itself** carries — the one the backend
   * stamped into the draft's persisted payload when the generation
   * succeeded. It therefore survives a refresh, a navigation, and a
   * logout and a later login, and it always belongs to the translated
   * description that is on screen.
   *
   * When the draft carries no name — a legacy draft persisted before
   * the name was stored — the title is unknown and it is left blank
   * rather than invented.
   */
  const draftSourceName = draftProductName;

  /**
   * Whether the current selection differs from the draft's source game.
   *
   * It is true only when a game is currently selected and it is not the
   * draft's source game. The panel then says so explicitly.
   */
  const draftSourceDiffersFromSelection = Boolean(
    hasJobResult
    && steamSearch.selected
    && !draftSelectionIsSource
  );

  // ── The Steam search query ────────────────────────────────────────────
  //
  // The query is held **apart from `formData`**, and it is deliberately
  // *not* the product's name.
  //
  // The page carries two product-name inputs:
  //
  //   * `Product Name (Search)` — this value. It is only the term typed
  //     into the Steam search, and it never reaches the product payload.
  //   * `Product Name (Basic Information)` — `formData.name`. It is the
  //     product's actual name.
  //
  // The two are **not** synchronised. The query is a request term for
  // Steam, while the product name is a fact about the product: Steam
  // titles and storefront names routinely differ, and copying one into
  // the other would silently rename the product. So typing in one never
  // writes into the other.
  const [steamSearchQuery, setSteamSearchQuery] = useState('');

  /**
   * The product-name context sent with an AI generation job.
   *
   * The AI job's product name is **not** the product's own name: the
   * backend uses it as the *identity context* for the Steam title it
   * fetched, and the worker compares it against that title. The Steam
   * search query is therefore the right context, because it is the term
   * that produced the selected candidate.
   *
   * The candidate's own title is preferred when it is available, because
   * it is exactly the title the backend will compare against; the query
   * is the fallback for the case where the candidate does not carry a
   * usable name.
   *
   * The Basic Information product name (`formData.name`) is deliberately
   * **not** used here: it is the name of the HotWaterGas product, not a
   * Steam title, and it must never gate the Steam search or the AI
   * generation.
   */
  const aiProductNameContext = useMemo(() => {
    const candidateName = typeof steamSearch.selected?.name === 'string'
      ? steamSearch.selected.name.trim()
      : '';

    if (candidateName) return candidateName;

    return typeof steamSearchQuery === 'string' ? steamSearchQuery.trim() : '';
  }, [steamSearch.selected, steamSearchQuery]);

  const categoryMenuRef = useRef(null);
  const tagsMenuRef = useRef(null);
  const publisherMenuRef = useRef(null);
  const developerMenuRef = useRef(null);

  const discountPercentage = Number(formData.discountPercentage || 0);

  const pricePreview = useMemo(() => {
    const basePrice = Number(formData.price || 0);
    if (!basePrice || Number.isNaN(basePrice)) return 0;
    const pct = discountPercentage;
    if (!pct || Number.isNaN(pct) || pct <= 0) return basePrice;
    return Math.max(0, basePrice - (basePrice * pct / 100));
  }, [formData.price, discountPercentage]);

  const discountSavings = useMemo(() => {
    const base = Number(formData.price || 0);
    if (!base || Number.isNaN(base)) return 0;
    return base - pricePreview;
  }, [formData.price, pricePreview]);

  const selectedCategory = useMemo(
    () => categories.find((category) => category.id === formData.categoryId) || null,
    [categories, formData.categoryId]
  );

  const selectedPublisherIds = useMemo(
    () => normalizeIdList(formData.publisherIds),
    [formData.publisherIds]
  );

  const selectedDeveloperIds = useMemo(
    () => normalizeIdList(formData.developerIds),
    [formData.developerIds]
  );

  const selectedPublishers = useMemo(
    () => publishers.filter((publisher) => selectedPublisherIds.includes(publisher.id)),
    [publishers, selectedPublisherIds]
  );

  const selectedDevelopers = useMemo(
    () => developers.filter((developer) => selectedDeveloperIds.includes(developer.id)),
    [developers, selectedDeveloperIds]
  );

  const filteredCategories = useMemo(() => {
    const keyword = categorySearchTerm.trim().toLowerCase();
    if (!keyword) return categories;
    return categories.filter((category) =>
      category.name?.toLowerCase().includes(keyword) || category.slug?.toLowerCase().includes(keyword)
    );
  }, [categories, categorySearchTerm]);

  const filteredPublishers = useMemo(() => {
    const keyword = publisherSearchTerm.trim().toLowerCase();
    if (!keyword) return publishers;
    return publishers.filter((publisher) =>
      publisher.name?.toLowerCase().includes(keyword) || publisher.slug?.toLowerCase().includes(keyword)
    );
  }, [publishers, publisherSearchTerm]);

  const filteredDevelopers = useMemo(() => {
    const keyword = developerSearchTerm.trim().toLowerCase();
    if (!keyword) return developers;
    return developers.filter((developer) =>
      developer.name?.toLowerCase().includes(keyword) || developer.slug?.toLowerCase().includes(keyword)
    );
  }, [developers, developerSearchTerm]);

  const selectedTagIds = useMemo(() => normalizeTagIds(formData.tagIds), [formData.tagIds]);

  const filteredTags = useMemo(() => {
    const keyword = tagSearchTerm.trim().toLowerCase();
    if (!keyword) return tags;
    return tags.filter((tag) =>
      tag.name?.toLowerCase().includes(keyword) || tag.slug?.toLowerCase().includes(keyword)
    );
  }, [tags, tagSearchTerm]);

  const selectedTags = useMemo(
    () => tags.filter((tag) => selectedTagIds.includes(tag.id)),
    [tags, selectedTagIds]
  );

  useEffect(() => {
    const fresh = createInitialData(initialData);
    setFormData(fresh);
    setErrors(createInitialErrors());
    setUploadErrors({});
    setGalleryInputKey((prev) => prev + 1);

    // A different product was loaded. The translation belongs to the
    // previous product, so it is discarded rather than left to be
    // applied to the new one.
    aiDescriptionRequestIdRef.current += 1;
    aiDescriptionInFlightRef.current = false;
    setAiDescription(discardAiDescription);

    // The same applies to the Steam selection: one product's selected
    // App ID must never leak into another product's form session. The
    // pending search is invalidated too, so its late response cannot
    // repopulate the candidates for the wrong product.
    steamSearchRequestIdRef.current += 1;
    setSteamSearch(resetSteamSearch);

    // The search query belongs to the Steam panel, so it is reset with
    // it. It is **not** seeded from the product name: the query and the
    // product name are independent, and the Edit page must not silently
    // start a search for a name the administrator never typed.
    setSteamSearchQuery('');
  }, [initialData]);
  useEffect(() => {
    const loadLookups = async () => {
      setIsLookupLoading(true);
      setLookupError('');
      try {
        const [categoryResult, tagResult, publisherResult, developerResult] = await Promise.all([
          getCategories(),
          getTags(),
          getPublishers(),
          getDevelopers()
        ]);
        setCategories(categoryResult || []);
        setTags(tagResult || []);
        setPublishers(publisherResult || []);
        setDevelopers(developerResult || []);
      } catch (apiError) {
        setLookupError(apiError.message || 'Failed to load form data.');
      } finally {
        setIsLookupLoading(false);
      }
    };
    loadLookups();
  }, []);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(event.target)) {
        setIsCategoryMenuOpen(false);
      }
      if (tagsMenuRef.current && !tagsMenuRef.current.contains(event.target)) {
        setIsTagsMenuOpen(false);
      }
      if (publisherMenuRef.current && !publisherMenuRef.current.contains(event.target)) {
        setIsPublisherMenuOpen(false);
      }
      if (developerMenuRef.current && !developerMenuRef.current.contains(event.target)) {
        setIsDeveloperMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  /**
   * Search the Steam Store for candidates matching the search query.
   *
   * The request is guarded by a monotonic id, so a slow response for an
   * older query can never replace newer results.
   *
   * The query is the **search query**, not the product name. The two are
   * separate fields now, and the Steam search is driven by the query the
   * administrator typed into the Steam section.
   */
  const handleSearchSteam = async () => {
    if (!canSearchSteam({
      productName: steamSearchQuery,
      isSearching: steamSearch.isSearching
    })) {
      return;
    }

    const requestId = steamSearchRequestIdRef.current + 1;
    steamSearchRequestIdRef.current = requestId;

    setSteamSearch(startSteamSearch);

    try {
      const result = await searchSteamGames(steamSearchQuery);

      // A newer search has started in the meantime, or the query
      // changed: discard this response rather than letting a stale one
      // overwrite fresher state.
      if (isStaleSteamResponse(requestId, steamSearchRequestIdRef.current)) return;

      setSteamSearch((prev) => succeedSteamSearch(prev, result));
    } catch (apiError) {
      if (isStaleSteamResponse(requestId, steamSearchRequestIdRef.current)) return;

      // A failed search does NOT clear an existing selection: the admin
      // may have selected a candidate already, and losing it because a
      // later search failed would be surprising. Only an explicit clear
      // or a search-query change removes the selection.
      setSteamSearch((prev) => failSteamSearch(
        prev,
        apiError?.message || 'Failed to search Steam. Please try again.'
      ));
    }
  };

  /**
   * The search query changed.
   *
   * The candidates on screen describe a different game, so the selection
   * and the results are cleared and the administrator must search again.
   * Otherwise a stale App ID could be sent to the translation endpoint
   * for a product it does not belong to.
   *
   * The **product name** is deliberately *not* touched: the two fields
   * are independent, and changing the search term never renames the
   * product.
   *
   * ── The draft survives a query change ───────────────────────────────────
   * The draft describes the game it was generated *from*, and a change of
   * search term does not change that. The draft therefore stays exactly
   * where it is, with its own source-game association intact.
   *
   * This is the same rule the selection change follows: the selected
   * Steam game and the generated draft are separate pieces of state, and
   * the draft is only removed by an explicit discard, a draft
   * invalidation, or a product switch.
   */
  const handleSteamSearchQueryChange = (value) => {
    setSteamSearchQuery(value);

    // The query changed, so the old candidates describe a different
    // game: clear the selection and the results, and invalidate any
    // pending search so its late response is discarded.
    steamSearchRequestIdRef.current += 1;
    setSteamSearch(clearSteamSearchForNewName);

    // A pending translation was made for the old query and the old
    // Steam selection, so it can no longer describe this product.
    aiDescriptionRequestIdRef.current += 1;

    // The in-flight flag is released: no request is outstanding for the
    // old query any more.
    aiDescriptionInFlightRef.current = false;

    // The settled draft is deliberately **kept**. It belongs to the game
    // it was generated from, and that association does not change when
    // the search term changes.
  };

  /**
   * Select or unselect a Steam candidate.
   *
   * The results list is the **single** place the administrator selects
   * and deselects a game: clicking a candidate toggles the selection, so
   * clicking the selected candidate again clears it. There is deliberately
   * no separate "Clear" control — two ways to clear a selection are two
   * ways to disagree about what is selected.
   *
   * The selection is transient: it is request context for the AI
   * translation endpoint, and it is never part of the product payload.
   *
   * ── The draft is NOT invalidated here ────────────────────────────────────
   * The selected Steam game and the generated draft are **separate pieces
   * of state**. The draft describes the game it was generated *from*, and
   * that association does not change when the administrator later points
   * the selection at a different game.
   *
   * So changing — or clearing — the selection leaves the draft exactly
   * where it is. The draft keeps its own source-game association (the
   * job's `steamAppId` and `productName`), which is what makes it
   * impossible for the draft to silently appear to belong to the newly
   * selected game.
   *
   * Only an explicit discard, a draft invalidation, or a product switch
   * removes a draft.
   */
  const handleSelectSteamCandidate = (candidate) => {
    if (!candidate) return;

    // Selecting invalidates any pending search response, so a late
    // response cannot replace the candidate list the admin is choosing
    // from.
    steamSearchRequestIdRef.current += 1;

    // The same applies to a pending translation: the response would
    // describe the previously selected game, so it must not replace the
    // current draft.
    aiDescriptionRequestIdRef.current += 1;

    setSteamSearch((prev) => toggleSteamCandidate(prev, candidate));
  };

  const handleChange = (event) => {
    const { name, value } = event.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => ({ ...prev, [name]: '' }));

    // The Steam search query is a **separate field** now, so a change to
    // the product name no longer touches the Steam candidates or the
    // selection. The Steam section owns that lifecycle, through
    // `handleSteamSearchQueryChange`.
    //
    // The AI job, however, is still bound to the product: a translation
    // generated for the previous name describes a different product, so
    // the settled draft is discarded and the job's applicability is
    // invalidated. The job's identity is preserved, so it can still be
    // cancelled or retried.
    if (name === 'name') {
      aiDescriptionRequestIdRef.current += 1;
      aiDescriptionInFlightRef.current = false;
      setAiDescription(discardAiDescription);

      invalidateApplicability();
    }
  };

  const handleCategoryChange = (event) => {
    setFormData((prev) => ({ ...prev, categoryId: event.target.value }));
    setErrors((prev) => ({ ...prev, categoryId: '' }));
  };

  const handleSelectCategory = (categoryId) => {
    setFormData((prev) => ({ ...prev, categoryId }));
    setErrors((prev) => ({ ...prev, categoryId: '' }));
    setIsCategoryMenuOpen(false);
    setCategorySearchTerm('');
  };

  const handleToggleCategoryMenu = () => {
    setIsCategoryMenuOpen((prev) => !prev);
    setIsTagsMenuOpen(false);
    setCategorySearchTerm('');
  };

  const handleToggleTagsMenu = () => {
    setIsTagsMenuOpen((prev) => !prev);
    setIsCategoryMenuOpen(false);
    setTagSearchTerm('');
  };

  /**
   * Toggle one publisher in the multi-select.
   * The menu stays open on purpose: the administrator usually picks
   * several values in a row.
   */
  const handleTogglePublisher = (publisherId) => {
    setFormData((prev) => {
      const current = normalizeIdList(prev.publisherIds);
      const next = current.includes(publisherId)
        ? current.filter((id) => id !== publisherId)
        : [...current, publisherId];
      return { ...prev, publisherIds: next };
    });
    setErrors((prev) => ({ ...prev, publisherIds: '' }));
  };

  const handleRemovePublisher = (publisherId) => handleTogglePublisher(publisherId);

  const handleTogglePublisherMenu = () => {
    setIsPublisherMenuOpen((prev) => !prev);
    setIsCategoryMenuOpen(false);
    setIsTagsMenuOpen(false);
    setIsDeveloperMenuOpen(false);
    setPublisherSearchTerm('');
  };

  /**
   * Toggle one developer in the multi-select, keeping the menu open.
   */
  const handleToggleDeveloper = (developerId) => {
    setFormData((prev) => {
      const current = normalizeIdList(prev.developerIds);
      const next = current.includes(developerId)
        ? current.filter((id) => id !== developerId)
        : [...current, developerId];
      return { ...prev, developerIds: next };
    });
    setErrors((prev) => ({ ...prev, developerIds: '' }));
  };

  const handleRemoveDeveloper = (developerId) => handleToggleDeveloper(developerId);

  const handleToggleDeveloperMenu = () => {
    setIsDeveloperMenuOpen((prev) => !prev);
    setIsCategoryMenuOpen(false);
    setIsTagsMenuOpen(false);
    setIsPublisherMenuOpen(false);
    setDeveloperSearchTerm('');
  };

  const handleRemoveTag = (tagId) => {
    setFormData((prev) => ({
      ...prev,
      tagIds: normalizeTagIds(prev.tagIds).filter((id) => id !== tagId)
    }));
  };

  const handleToggleTag = (tagId) => {
    setFormData((prev) => {
      const current = normalizeTagIds(prev.tagIds);
      const next = current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId];
      return { ...prev, tagIds: next };
    });
  };

  const handleSystemRequirementChange = (tier, field, value) => {
    setFormData((prev) => ({
      ...prev,
      systemRequirements: {
        ...prev.systemRequirements,
        [tier]: { ...prev.systemRequirements[tier], [field]: value }
      }
    }));
  };

  /* ── AI generation job handlers ─────────────────────────────────────── */

  /**
   * Start an asynchronous AI description generation.
   *
   * This never saves anything and it never awaits the generation. It
   * validates the request, starts the job, and returns as soon as the
   * backend has written the row. The job's `Queued` state, its stage and
   * its eventual result all arrive afterwards — through the REST
   * reconciliation the context performs.
   *
   * ── One control, three situations ────────────────────────────────────────
   * This is the single generation entry point behind the one
   * "Regenerate Translation" button. The context decides which
   * operation it performs:
   *
   *   * no job yet → a fresh **create**;
   *   * a **completed** job → a **retry**, which replaces the visible
   *     result and keeps the attempt chain readable;
   *   * a **failed** or **cancelled** job → a fresh **create**.
   *
   * The administrator is never asked to discard the previous
   * translation first: the new result replaces it automatically.
   *
   * The Steam App ID is transient request context: it is sent with the
   * job request and never becomes part of the product payload.
   */
  const handleGenerateAiDescription = async () => {
    // A duplicate request is refused before it is issued.
    //
    // The guard is a **ref**, not the state flag: two clicks in the same
    // tick would both read the same stale value, because React has not
    // re-rendered yet. The ref is updated synchronously, so the second
    // click sees it immediately.
    if (aiDescriptionInFlightRef.current) return;

    // The backend enforces the one-active-job rule too, but the UI must
    // not issue a doomed request in the first place.
    if (!canGenerate) return;

    const appId = selectedAppId(steamSearch.selected);

    // The product-name context is the Steam-side identity (the selected
    // candidate's title, or the search query that produced it) — **not**
    // `formData.name`. The Basic Information product name is the name of
    // the HotWaterGas product and must never gate the AI generation.
    const validation = validateAiJobRequest({
      productName: aiProductNameContext,
      steamAppId: appId,
      operationType,
      productId
    });

    if (!validation.ok) {
      toast.error(validation.reason);
      return;
    }

    aiDescriptionInFlightRef.current = true;

    try {
      await generateJob({
        productName: aiProductNameContext,
        steamAppId: appId,
        operationType,
        productId
      });
    } finally {
      aiDescriptionInFlightRef.current = false;
    }
  };

  /**
   * Request the cancellation of the current job.
   *
   * The Generate control stays disabled until the backend confirms a
   * terminal cancellation, because a cancel-requested processing job
   * still holds the upstream request.
   */
  const handleCancelAiJob = async () => {
    await cancelJob();
  };

  /**
   * The permanent discard.
   *
   * The translation is removed **on the server**: the generated result
   * and the Admin's edited draft are both cleared, so the translation
   * does not come back when the page is refreshed or reopened. The job
   * record itself is preserved — its status, its timestamps, its owner
   * and its replacement link all survive.
   *
   * The local state is cleared **only** after the server confirms the
   * discard. When the request fails the draft stays on screen and the
   * error is reported: a rejected discard must never look like a
   * successful one.
   *
   * The product form is left exactly as it was.
   */
  const handleDismissAiDescription = async () => {
    // Invalidate any in-flight request so its response is discarded.
    aiDescriptionRequestIdRef.current += 1;
    aiDescriptionInFlightRef.current = false;

    setAiDescription(discardAiDescription);

    const result = await discardDraftPermanently();

    if (!result.ok) {
      // The server refused the discard. The draft is still there, and
      // it is still on the server.
      toast.error(
        result.error?.message
          || 'The translation could not be discarded. It is still saved.'
      );
      return;
    }

    toast.success('The translation was discarded and removed from the server.');
  };

  /**
   * Ask for confirmation before the translation is permanently
   * discarded.
   */
  const handleRequestAiDescriptionDiscard = () => {
    setAiDescription(requestAiDescriptionDiscardConfirmation);
  };

  /**
   * Keep the translation. The confirmation is dismissed and nothing is
   * deleted.
   */
  const handleCancelAiDescriptionDiscard = () => {
    setAiDescription(cancelAiDescriptionDiscardConfirmation);
  };

  /**
   * Confirm the permanent discard. The request is sent, and the draft
   * is removed from the server.
   */
  const handleConfirmAiDescriptionDiscard = async () => {
    setAiDescription(confirmAiDescriptionDiscard);
    await handleDismissAiDescription();
  };

  /**
   * The administrator edited the translated text.
   *
   * The edit lives in the job state, not in the product form, so editing
   * can never modify the form prematurely. When a job result is present
   * the edit also schedules the debounced auto-save.
   */
  const handleeditAiDescriptionText = (text) => {
    if (hasJobResult) {
      editDraft(text);
      return;
    }

    setAiDescription((prev) => editAiDescriptionText(prev, text));
  };

  /**
   * Ask for confirmation before an edited translation is replaced.
   *
   * The administrator's edits are real work. Replacing them without
   * asking would be the one failure mode this whole feature exists to
   * avoid.
   */
  const handleRequestAiDescriptionReplace = () => {
    setAiDescription(requestAiDescriptionReplaceConfirmation);
  };

  /**
   * Keep the edited translation. The confirmation is dismissed and
   * nothing else changes.
   */
  const handleCancelAiDescriptionReplace = () => {
    setAiDescription(cancelAiDescriptionReplaceConfirmation);
  };

  /**
   * Confirm the replacement. The edited text is replaced by the fresh
   * translation.
   */
  const handleconfirmAiDescriptionReplace = () => {
    setAiDescription(confirmAiDescriptionReplace);
    handleGenerateAiDescription();
  };

  /**
   * Apply the reviewed translation to the form fields.
   *
   * This is a deliberate action. It fills form fields only — it never
   * saves, and the product is persisted solely by the form's own save
   * action.
   *
   * `platform` is the platform string the panel resolved from the
   * Steam-retrieved platform list. It is `null` when Steam stated no
   * platform, and then the platform field is left untouched: nothing
   * has been established that could replace it.
   *
   * The **product name** is filled in from the draft's own product
   * name, but only when the Basic Information name is still blank. A
   * name the administrator typed is never overwritten.
   *
   * ── The name comes from the DRAFT, not from the current selection ────────
   * The draft is a translation of one specific Steam game, and the
   * administrator may have pointed the selection at a different game
   * since. Applying the draft must therefore name **the draft's own
   * source game**, never the currently selected one — otherwise the
   * product would be renamed to a game the translation does not
   * describe.
   *
   * The draft's name is the one the backend stored inside the draft's
   * own persisted payload, so it survives a refresh, a navigation, and a
   * logout and a later login. The search **query** is never used: it is
   * only the term that was typed to find the game.
   *
   * When the draft carries no name — a legacy draft persisted before
   * the name was stored — the name field is simply left alone: the
   * patch builder never invents a product name.
   */
  const handleApplyAiDescription = (platform) => {
    // The job's translation is authoritative once the job has produced
    // a result; before that the legacy translation state holds it.
    const translation = hasJobResult ? jobTranslation : aiDescription.translation;
    const text = hasJobResult ? jobEditedDraft : aiDescription.text;

    if (!translation) return;

    // ── The product-scope guard ─────────────────────────────────────────
    //
    // This is the one place where the draft reaches the product form, so
    // it is the one place where the product identity has to be checked.
    //
    // The job context is shared across every admin page, so the job on
    // screen can describe a **different** product. Applying it would
    // write that other product's description — and, when the name field
    // is blank, that other product's Steam title — into this product's
    // form.
    //
    // The guard applies to the **job's** draft only. The legacy local
    // draft is cleared whenever the product changes, so it is already
    // scoped to this form by construction.
    //
    // The guard is a **refusal**, not a repair: the draft is not
    // re-targeted, and nothing is discarded. The job and its saved
    // server-side draft are left exactly as they are.
    if (jobTranslation && !jobDraftAppliesToThisProduct) {
      toast.error(
        'This translation belongs to a different product and cannot be applied here. '
        + 'Generate a new translation for this product.'
      );
      return;
    }

    // The draft's own product name.
    //
    // It is read from the draft's persisted payload, so it is the name
    // that belongs to the translated description being applied — never
    // the currently selected Steam result, and never the search query.
    const draftSteamTitle = hasJobResult
      ? readAiJobProductName(jobTranslation)
      : readAiJobProductName(aiDescription.translation);

    const patch = buildAiDescriptionApplyPatch(translation, {
      descriptionText: text,
      platform,
      currentProductName: formData.name,
      steamTitle: draftSteamTitle
    });
    if (Object.keys(patch).length === 0) {
      toast.error('There is nothing in the translation to apply.');
      return;
    }

    setFormData((prev) => {
      const next = { ...prev };

      if (typeof patch.description === 'string') {
        next.description = patch.description;
      }

      if (typeof patch.name === 'string') {
        next.name = patch.name;
      }

      if (typeof patch.platform === 'string') {
        next.platform = patch.platform;
      }

      if (typeof patch.releaseDate === 'string') {
        next.releaseDate = patch.releaseDate;
      }

      if (patch.minimum || patch.recommended) {
        next.systemRequirements = mergeAiDescriptionRequirements(prev.systemRequirements, patch);
      }

      return next;
    });

    // The applied fields are now the form's own; the translation's job
    // is done.
    setAiDescription(discardAiDescription);
    discardDraft();

    toast.success('Translation applied to the form. Review it, then save the product.');
  };

  const uploadImage = async (file, slotKey) => {
    setUploadingSlot(slotKey);
    setUploadErrors((prev) => ({ ...prev, [slotKey]: '' }));
    try {
      const uploadedUrl = await uploadProductImage(file);
      if (!uploadedUrl) throw new Error('Upload returned an empty URL.');
      return uploadedUrl;
    } catch (apiError) {
      setUploadErrors((prev) => ({ ...prev, [slotKey]: apiError.message || 'Failed to upload image.' }));
      return null;
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleCardImageUpload = async (file) => {
    const url = await uploadImage(file, 'cardImage');
    if (url) {
      setFormData((prev) => ({ ...prev, cardImage: { id: null, url } }));
      setErrors((prev) => ({ ...prev, cardImage: '' }));
    }
  };

  const handleCardImageRemove = () => {
    setFormData((prev) => ({ ...prev, cardImage: null }));
  };

  const handleHeroImageUpload = async (file) => {
    const url = await uploadImage(file, 'heroImage');
    if (url) {
      setFormData((prev) => ({ ...prev, heroImage: { id: null, url } }));
    }
  };

  const handleHeroImageRemove = () => {
    setFormData((prev) => ({ ...prev, heroImage: null }));
  };

  const handleGalleryFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const url = await uploadImage(file, 'gallery');
    if (url) {
      setFormData((prev) => ({
        ...prev,
        galleryImages: [...prev.galleryImages, { id: null, url }]
      }));
    }
    event.target.value = '';
  };

  const handleGalleryBulkFileChange = async (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;

    setBulkUploadProgress({ active: true, done: 0, total: files.length, failed: [] });

    const { uploaded, failed } = await uploadBulkProductImages(files);

    setFormData((prev) => ({
      ...prev,
      galleryImages: [...prev.galleryImages, ...uploaded]
    }));

    setBulkUploadProgress({ active: false, done: files.length, total: files.length, failed });
    event.target.value = '';
  };

  const handleRemoveGalleryImage = (index) => {
    setFormData((prev) => ({
      ...prev,
      galleryImages: prev.galleryImages.filter((_, i) => i !== index)
    }));
  };

  const handleGalleryDragStart = (index) => {
    setGalleryDragIndex(index);
  };

  const handleGalleryDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleGalleryDrop = (e, dropIndex) => {
    e.preventDefault();
    if (galleryDragIndex === null || galleryDragIndex === dropIndex) {
      setGalleryDragIndex(null);
      return;
    }
    setFormData((prev) => {
      const updated = [...prev.galleryImages];
      const [moved] = updated.splice(galleryDragIndex, 1);
      updated.splice(dropIndex, 0, moved);
      return { ...prev, galleryImages: updated };
    });
    setGalleryDragIndex(null);
  };

  const validate = () => {
    const nextErrors = createInitialErrors();
    if (!formData.name.trim()) nextErrors.name = 'Name is required.';
    if (!formData.description.trim()) nextErrors.description = 'Description is required.';

    const priceValue = Number(formData.price);
    if (formData.price === '' || Number.isNaN(priceValue)) {
      nextErrors.price = 'Price is required.';
    } else if (priceValue < 0) {
      nextErrors.price = 'Price must be 0 or greater.';
    }

    const discountPct = Number(formData.discountPercentage);
    if (formData.discountPercentage !== '' && !Number.isNaN(discountPct)) {
      if (discountPct < 0) {
        nextErrors.discountPercentage = 'Discount cannot be negative.';
      } else if (discountPct > 100) {
        nextErrors.discountPercentage = 'Discount cannot exceed 100%.';
      }
    }

    if (normalizeIdList(formData.publisherIds).length === 0) {
      nextErrors.publisherIds = 'At least one publisher is required.';
    }
    if (normalizeIdList(formData.developerIds).length === 0) {
      nextErrors.developerIds = 'At least one developer is required.';
    }
    if (!formData.platform.trim()) nextErrors.platform = 'Platform is required.';

    if (!formData.cardImage) nextErrors.cardImage = 'Product Card Image is required.';
    if (!formData.categoryId) nextErrors.categoryId = 'Please select a category.';

    setErrors(nextErrors);
    return !Object.values(nextErrors).some(Boolean);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!validate()) return;

    const tagIds = normalizeTagIds(formData.tagIds);
    // The junction selections are authoritative. They are de-duplicated so
    // the payload can never repeat an id, and the first selected entity is
    // mirrored into the legacy scalar fields the backend still accepts.
    const publisherIds = normalizeIdList(formData.publisherIds);
    const developerIds = normalizeIdList(formData.developerIds);
    const discountPct = Number(formData.discountPercentage);
    const finalDiscountPercentage = formData.discountPercentage !== '' && !Number.isNaN(discountPct) && discountPct > 0
      ? discountPct
      : null;

    const builtImages = [];
    if (formData.cardImage) {
      builtImages.push({ id: formData.cardImage.id || null, url: formData.cardImage.url.trim() });
    }
    if (formData.heroImage) {
      builtImages.push({ id: formData.heroImage.id || null, url: formData.heroImage.url.trim() });
    }
    for (const img of formData.galleryImages) {
      if (img.url.trim()) {
        builtImages.push({ id: img.id || null, url: img.url.trim() });
      }
    }

    const payload = {
      name: formData.name.trim(),
      description: formData.description.trim(),
      price: Number(formData.price),
      discountPercentage: finalDiscountPercentage,
      images: builtImages,
      imageUrls: builtImages.map((item) => item.url),
      categoryId: formData.categoryId || null,
      tagIds,
      publisherIds,
      developerIds,
      // Legacy scalars, kept for backward compatibility only. The backend
      // derives its own representative value from the id arrays.
      publisherId: publisherIds[0] || null,
      developerId: developerIds[0] || null,
      metadata: {
        releaseDate: formData.releaseDate || null,
        platform: formData.platform.trim()
      },
      systemRequirements: {
        minimum: {
          os: formData.systemRequirements.minimum.os.trim(),
          processor: formData.systemRequirements.minimum.processor.trim(),
          memory: formData.systemRequirements.minimum.memory.trim(),
          graphics: formData.systemRequirements.minimum.graphics.trim(),
          storage: formData.systemRequirements.minimum.storage.trim(),
          notes: formData.systemRequirements.minimum.notes.trim()
        },
        recommended: {
          os: formData.systemRequirements.recommended.os.trim(),
          processor: formData.systemRequirements.recommended.processor.trim(),
          memory: formData.systemRequirements.recommended.memory.trim(),
          graphics: formData.systemRequirements.recommended.graphics.trim(),
          storage: formData.systemRequirements.recommended.storage.trim(),
          notes: formData.systemRequirements.recommended.notes.trim()
        }
      }
    };
    await onSubmit(payload);
  };

  if (isLookupLoading) {
    return <p className="product-form-message">Loading form data...</p>;
  }
  if (lookupError) {
    return <p className="product-form-message error">{lookupError}</p>;
  }

  const hasActiveDiscount = discountPercentage > 0;
  const showPricingPreview = Number(formData.price) > 0;

  return (
    <form className="product-form" onSubmit={handleSubmit}>

      {/* ── 1. Steam Game Search & AI Description ─────────────────────── */}
      {/*
        The Steam search and the AI translation live in one card, and the
        card owns the Steam *query* field. The product's own name lives
        in Basic Information, below — the two are independent.
      */}
      <SteamAiDescriptionSection
        searchQuery={steamSearchQuery}
        onSearchQueryChange={handleSteamSearchQueryChange}
        canSearch={canSearchSteam({
          productName: steamSearchQuery,
          isSearching: steamSearch.isSearching
        })}
        isSearching={steamSearch.isSearching}
        candidates={steamSearch.candidates}
        selectedCandidate={steamSearch.selected}
        steamErrorMessage={steamSearch.error}
        steamEmptyMessage={steamSearch.emptyMessage}
        hasSearched={steamSearch.hasSearched}
        onSearch={handleSearchSteam}
        onSelectCandidate={handleSelectSteamCandidate}
        hideResults={hideSteamResults}
        isDisabled={isSubmitting}
        aiPanelProps={{
          isGenerating: isJobSubmitting,
          error: jobError,
          translation: panelTranslation,
          draftText: panelDraftText,
          onDraftTextChange: handleeditAiDescriptionText,
          onGenerate: handleGenerateAiDescription,
          onRegenerate: handleGenerateAiDescription,
          onApply: handleApplyAiDescription,
          onDismiss: handleDismissAiDescription,
          canApply: Boolean(panelTranslation) && panelDraftText.trim().length > 0,
          hasSteamSelection: Boolean(steamSearch.selected),
          draftSourceAppId,
          draftSourceName,
          draftSourceDiffersFromSelection,
          hasEditedDraft: hasEditedDraft,
          isConfirmingReplace: aiDescription.isConfirmingReplace,
          isConfirmingDiscard: aiDescription.isConfirmingDiscard,
          onRequestReplace: handleRequestAiDescriptionReplace,
          onConfirmReplace: handleconfirmAiDescriptionReplace,
          onCancelReplace: handleCancelAiDescriptionReplace,
          onRequestDiscard: handleRequestAiDescriptionDiscard,
          onConfirmDiscard: handleConfirmAiDescriptionDiscard,
          onCancelDiscard: handleCancelAiDescriptionDiscard,
          isDraftEditable: isDraftEditable,
          isDiscarding: isJobDiscardingDraft,
          discardError: jobDiscardError,
          jobStatus: jobStatus,
          jobStage: jobStage,
          jobProgressMessage: jobProgressMessage,
          jobAttemptCount: jobAttemptCount,
          jobNextAttemptAt: jobNextAttemptAt,
          jobCancelRequested: jobCancelRequested,
          jobErrorCode: jobErrorCode,
          jobErrorMessage: jobErrorMessage,
          draftSaveState: draftSaveState,
          draftSaveExhausted: draftSaveExhausted,
          onCancelJob: handleCancelAiJob,
          canGenerate: canGenerate,
          isCancelling: isJobCancelling,
          // The derived label and the lifecycle's own disabled state.
          // The panel renders what the state module derived; it does
          // not re-derive anything of its own.
          generationButtonLabel: generationButton.label,
          generationButtonDisabled: generationButton.disabled
        }}
      />

      {/* ── 2. Basic Information ─────────────────────────────────────── */}
      <section className="form-card">
        <h3 className="form-card-title">Basic Information</h3>
        <div className="form-grid">
          <div className="form-field form-field-full">
            <label className="input-label" htmlFor="field-name">Product Name (Basic Information)</label>
            <input
              id="field-name"
              className={`form-input ${errors.name ? 'error' : ''}`}
              type="text"
              name="name"
              value={formData.name}
              onChange={handleChange}
              placeholder="Enter product name"
              disabled={isSubmitting}
            />
            {errors.name && <span className="input-error-message">{errors.name}</span>}
          </div>

          <div className="form-field form-field-full">
            <label className="input-label" htmlFor="field-desc">Full Description</label>
            <textarea
              id="field-desc"
              className={`form-textarea ${errors.description ? 'error' : ''}`}
              name="description"
              value={formData.description}
              onChange={handleChange}
              rows={5}
              placeholder="Complete product description"
              disabled={isSubmitting}
            />
            {errors.description && <span className="input-error-message">{errors.description}</span>}
          </div>
        </div>
      </section>

      {/* ── 3. Pricing ───────────────────────────────────────────────── */}
      <section className="form-card">
        <h3 className="form-card-title">Pricing</h3>
        <div className="form-grid">
          <div className="form-field">
            <label className="input-label" htmlFor="field-price">Base Price</label>
            <input
              id="field-price"
              className={`form-input ${errors.price ? 'error' : ''}`}
              type="number"
              name="price"
              value={formData.price}
              onChange={handleChange}
              placeholder="0"
              disabled={isSubmitting}
            />
            {errors.price && <span className="input-error-message">{errors.price}</span>}
          </div>

          <div className="form-field">
            <label className="input-label" htmlFor="field-discount">Discount Percentage (%)</label>
            <input
              id="field-discount"
              className={`form-input ${errors.discountPercentage ? 'error' : ''}`}
              type="number"
              name="discountPercentage"
              value={formData.discountPercentage}
              onChange={handleChange}
              placeholder="0"
              min="0"
              max="100"
              step="0.01"
              disabled={isSubmitting}
            />
            <span className="input-hint">Enter 0 or leave blank for no discount.</span>
            {errors.discountPercentage && <span className="input-error-message">{errors.discountPercentage}</span>}
          </div>
        </div>

        {showPricingPreview && (
          <div className="pricing-preview">
            <div className="pricing-preview-row">
              <span className="pricing-preview-label">Original Price</span>
              <span className="pricing-preview-value pricing-original">
                {Number(formData.price || 0).toLocaleString()}
              </span>
            </div>
            {hasActiveDiscount && (
              <div className="pricing-preview-row">
                <span className="pricing-preview-label">Discount</span>
                <span className="pricing-preview-value pricing-discount">
                  -{discountPercentage}%
                </span>
              </div>
            )}
            <div className="pricing-preview-divider" />
            <div className="pricing-preview-row">
              <span className="pricing-preview-label">Final Price</span>
              <span className={`pricing-preview-value pricing-final ${hasActiveDiscount ? 'has-discount' : ''}`}>
                {pricePreview.toLocaleString()}
              </span>
            </div>
            {hasActiveDiscount && discountSavings > 0 && (
              <p className="pricing-preview-savings">
                Customers save {discountSavings.toLocaleString()}
              </p>
            )}
          </div>
        )}
      </section>

      {/* ── 4. Images ─────────────────────────────────────────────────── */}
      <section className="form-card">
        <h3 className="form-card-title">Images</h3>

        {/* ── Product Card Image ── */}
        <div className="image-role-section">
          <div className="image-role-header">
            <div className="image-role-icon card-icon">
              <Layout size={14} />
            </div>
            <div className="image-role-text">
              <span className="image-role-title">Product Card Image</span>
              <span className="image-role-badge required">Required</span>
            </div>
          </div>
          <p className="image-role-helper">Used for product cards throughout the store.</p>

          <ImageUploadSlot
            image={formData.cardImage}
            onUpload={handleCardImageUpload}
            onRemove={handleCardImageRemove}
            isUploading={uploadingSlot === 'cardImage'}
            uploadError={uploadErrors.cardImage || ''}
            disabled={isSubmitting}
            label="Product Card Image"
            accent
          />
          {errors.cardImage && <span className="input-error-message slot-error">{errors.cardImage}</span>}
        </div>

        <div className="image-role-divider" />

        {/* ── Hero Banner Image ── */}
        <div className="image-role-section">
          <div className="image-role-header">
            <div className="image-role-icon hero-icon">
              <Flag size={14} />
            </div>
            <div className="image-role-text">
              <span className="image-role-title">Hero Banner Image</span>
              <span className="image-role-badge optional">Optional</span>
            </div>
          </div>
          <p className="image-role-helper">Used for homepage featured banners.</p>

          <ImageUploadSlot
            image={formData.heroImage}
            onUpload={handleHeroImageUpload}
            onRemove={handleHeroImageRemove}
            isUploading={uploadingSlot === 'heroImage'}
            uploadError={uploadErrors.heroImage || ''}
            disabled={isSubmitting}
            label="Hero Banner Image"
            aspectRatio="banner"
          />
        </div>

        <div className="image-role-divider" />

        {/* ── Gallery Images ── */}
        <div className="image-role-section">
          <div className="image-role-header">
            <div className="image-role-icon gallery-icon">
              <Images size={14} />
            </div>
            <div className="image-role-text">
              <span className="image-role-title">Gallery Images</span>
              <span className="image-role-badge optional">Optional</span>
            </div>
          </div>
          <p className="image-role-helper">Additional screenshots shown on the product detail page. Drag to reorder.</p>

          {formData.galleryImages.length > 0 && (
            <div className="gallery-grid">
              {formData.galleryImages.map((image, index) => (
                <GalleryImageTile
                  key={`gallery-${image.id || index}-${index}`}
                  image={image}
                  index={index}
                  onRemove={handleRemoveGalleryImage}
                  onDragStart={handleGalleryDragStart}
                  onDragOver={(e) => handleGalleryDragOver(e, index)}
                  onDrop={(e) => handleGalleryDrop(e, index)}
                  isDragging={galleryDragIndex === index}
                  disabled={isSubmitting || uploadingSlot === 'gallery'}
                />
              ))}
            </div>
          )}

          <div className="gallery-add-area">
            <input
              ref={galleryFileInputRef}
              id={`gallery-file-input-${galleryInputKey}`}
              key={galleryInputKey}
              className="file-input-hidden"
              type="file"
              accept="image/jpeg,image/jpg,image/png,image/webp"
              onChange={handleGalleryFileChange}
              disabled={isSubmitting || uploadingSlot === 'gallery' || bulkUploadProgress.active}
            />
            <input
              ref={galleryBulkFileInputRef}
              id={`gallery-bulk-file-input-${galleryInputKey}`}
              key={`bulk-${galleryInputKey}`}
              className="file-input-hidden"
              type="file"
              accept="image/jpeg,image/jpg,image/png,image/webp"
              multiple
              onChange={handleGalleryBulkFileChange}
              disabled={isSubmitting || uploadingSlot === 'gallery' || bulkUploadProgress.active}
            />

            <div className="gallery-add-actions">
              <button
                type="button"
                className={`gallery-add-btn ${uploadingSlot === 'gallery' ? 'uploading' : ''}`}
                onClick={() => galleryFileInputRef.current?.click()}
                disabled={isSubmitting || uploadingSlot === 'gallery' || bulkUploadProgress.active}
              >
                {uploadingSlot === 'gallery' ? (
                  <div className="tile-spinner" />
                ) : (
                  <>
                    <Plus size={15} />
                    Add Gallery Image
                  </>
                )}
              </button>

              <button
                type="button"
                className={`gallery-bulk-btn ${bulkUploadProgress.active ? 'uploading' : ''}`}
                onClick={() => galleryBulkFileInputRef.current?.click()}
                disabled={isSubmitting || uploadingSlot === 'gallery' || bulkUploadProgress.active}
                title="Select multiple images at once"
              >
                {bulkUploadProgress.active ? (
                  <div className="tile-spinner" />
                ) : (
                  <>
                    <Upload size={14} />
                    Bulk Import
                  </>
                )}
              </button>
            </div>

            {bulkUploadProgress.active && (
              <div className="bulk-upload-progress">
                <span className="bulk-upload-label">
                  Uploading {bulkUploadProgress.total} images...
                </span>
              </div>
            )}

            {!bulkUploadProgress.active && bulkUploadProgress.total > 0 && (
              <div className="bulk-upload-summary">
                {bulkUploadProgress.failed.length === 0 ? (
                  <span className="bulk-upload-success">
                    {bulkUploadProgress.total} image{bulkUploadProgress.total !== 1 ? 's' : ''} imported successfully.
                  </span>
                ) : (
                  <span className="bulk-upload-partial">
                    {bulkUploadProgress.total - bulkUploadProgress.failed.length} of {bulkUploadProgress.total} images imported.
                    {bulkUploadProgress.failed.length > 0 && (
                      <span className="bulk-upload-failed-list">
                        {' '}Failed: {bulkUploadProgress.failed.map((f) => f.fileName).join(', ')}
                      </span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Category & Tags */}
      <section className="form-card">
        <h3 className="form-card-title">Organization</h3>
        <div className="form-grid">
          <div className="form-field">
            <label className="input-label" htmlFor="field-category-search">Category</label>
            <div
              className={`search-select ${errors.categoryId ? 'error' : ''} ${isCategoryMenuOpen ? 'open' : ''}`}
              ref={categoryMenuRef}
            >
              <button
                type="button"
                id="field-category-search"
                className="search-select-trigger"
                onClick={handleToggleCategoryMenu}
                disabled={isSubmitting || isLookupLoading}
                aria-expanded={isCategoryMenuOpen}
              >
                <span className={`search-select-trigger-text ${selectedCategory ? '' : 'placeholder'}`}>
                  {selectedCategory?.name || 'Select a category'}
                </span>
                <ChevronDown size={16} className="search-select-trigger-icon" />
              </button>

              {isCategoryMenuOpen && (
                <div className="search-select-menu" role="listbox">
                  <div className="search-select-search">
                    <Search size={14} className="search-select-search-icon" />
                    <input
                      type="text"
                      className="search-select-search-input"
                      value={categorySearchTerm}
                      onChange={(event) => setCategorySearchTerm(event.target.value)}
                      placeholder="Search category..."
                      autoFocus
                    />
                  </div>

                  <div className="search-select-options">
                    <button
                      type="button"
                      className={`search-select-option ${!formData.categoryId ? 'selected' : ''}`}
                      onClick={() => handleSelectCategory('')}
                    >
                      <span>Unassigned</span>
                      {!formData.categoryId && <Check size={14} className="search-select-check" />}
                    </button>

                    {filteredCategories.map((category) => {
                      const selected = formData.categoryId === category.id;
                      return (
                        <button
                          key={category.id}
                          type="button"
                          className={`search-select-option ${selected ? 'selected' : ''}`}
                          onClick={() => handleSelectCategory(category.id)}
                        >
                          <span>{category.name}</span>
                          {selected && <Check size={14} className="search-select-check" />}
                        </button>
                      );
                    })}

                    {filteredCategories.length === 0 && (
                      <div className="search-select-empty">No categories found.</div>
                    )}
                  </div>
                </div>
              )}
            </div>
            {errors.categoryId && <span className="input-error-message">{errors.categoryId}</span>}
          </div>

          <div className="form-field form-field-full">
            <label className="input-label" htmlFor="field-tags-search">Tags <span className="optional-label">(optional)</span></label>
            <div
              className={`search-select multi ${isTagsMenuOpen ? 'open' : ''}`}
              ref={tagsMenuRef}
            >
              <button
                type="button"
                id="field-tags-search"
                className="search-select-trigger multi"
                onClick={handleToggleTagsMenu}
                disabled={isSubmitting || isLookupLoading}
                aria-expanded={isTagsMenuOpen}
              >
                <span className={`search-select-trigger-text ${selectedTags.length > 0 ? '' : 'placeholder'}`}>
                  {selectedTags.length > 0 ? `${selectedTags.length} tag${selectedTags.length > 1 ? 's' : ''} selected` : 'Select tags'}
                </span>
                <ChevronDown size={16} className="search-select-trigger-icon" />
              </button>

              {isTagsMenuOpen && (
                <div className="search-select-menu" role="listbox">
                  <div className="search-select-search">
                    <Search size={14} className="search-select-search-icon" />
                    <input
                      type="text"
                      className="search-select-search-input"
                      value={tagSearchTerm}
                      onChange={(event) => setTagSearchTerm(event.target.value)}
                      placeholder="Search tags..."
                      autoFocus
                    />
                  </div>

                  <div className="search-select-options">
                    {filteredTags.map((tag) => {
                      const selected = selectedTagIds.includes(tag.id);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          className={`search-select-option ${selected ? 'selected' : ''}`}
                          onClick={() => handleToggleTag(tag.id)}
                        >
                          <span>{tag.name}</span>
                          {selected && <Check size={14} className="search-select-check" />}
                        </button>
                      );
                    })}

                    {filteredTags.length === 0 && (
                      <div className="search-select-empty">No tags found.</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedTags.length > 0 ? (
              <div className="selected-tags-chips">
                {selectedTags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    className="selected-tag-chip"
                    onClick={() => handleRemoveTag(tag.id)}
                    disabled={isSubmitting}
                    title={`Remove ${tag.name}`}
                  >
                    <span>{tag.name}</span>
                    <X size={12} />
                  </button>
                ))}
              </div>
            ) : (
              <span className="input-hint">No tags selected.</span>
            )}
          </div>
        </div>
      </section>

      {/* Product Details */}
      <section className="form-card">
        <h3 className="form-card-title">Product Details</h3>
        <div className="form-grid">
          <div className="form-field">
            <label className="input-label" htmlFor="field-publisher-search">Publisher</label>
            <div
              className={`search-select multi ${errors.publisherIds ? 'error' : ''} ${isPublisherMenuOpen ? 'open' : ''}`}
              ref={publisherMenuRef}
            >
              <button
                type="button"
                id="field-publisher-search"
                className="search-select-trigger multi"
                onClick={handleTogglePublisherMenu}
                disabled={isSubmitting || isLookupLoading}
                aria-expanded={isPublisherMenuOpen}
                aria-haspopup="listbox"
              >
                <span className={`search-select-trigger-text ${selectedPublishers.length > 0 ? '' : 'placeholder'}`}>
                  {selectedPublishers.length > 0
                    ? `${selectedPublishers.length} publisher${selectedPublishers.length > 1 ? 's' : ''} selected`
                    : 'Select publishers'}
                </span>
                <ChevronDown size={16} className="search-select-trigger-icon" />
              </button>

              {isPublisherMenuOpen && (
                <div className="search-select-menu">
                  <div className="search-select-search">
                    <Search size={14} className="search-select-search-icon" />
                    <input
                      type="text"
                      className="search-select-search-input"
                      value={publisherSearchTerm}
                      onChange={(event) => setPublisherSearchTerm(event.target.value)}
                      placeholder="Search publisher..."
                      autoFocus
                    />
                  </div>

                  <div className="search-select-options" role="listbox" aria-multiselectable="true">
                    {filteredPublishers.map((publisher) => {
                      const selected = selectedPublisherIds.includes(publisher.id);
                      return (
                        <button
                          key={publisher.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`search-select-option ${selected ? 'selected' : ''}`}
                          onClick={() => handleTogglePublisher(publisher.id)}
                        >
                          <span className="search-select-option-checkbox" aria-hidden="true">
                            {selected && <Check size={12} />}
                          </span>
                          <span>{publisher.name}</span>
                        </button>
                      );
                    })}

                    {filteredPublishers.length === 0 && (
                      <div className="search-select-empty">No publishers found.</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedPublishers.length > 0 ? (
              <div className="selected-tags-chips">
                {selectedPublishers.map((publisher) => (
                  <button
                    key={publisher.id}
                    type="button"
                    className="selected-tag-chip"
                    onClick={() => handleRemovePublisher(publisher.id)}
                    disabled={isSubmitting}
                    title={`Remove ${publisher.name}`}
                  >
                    <span>{publisher.name}</span>
                    <X size={12} />
                  </button>
                ))}
              </div>
            ) : (
              <span className="input-hint">No publishers selected.</span>
            )}
            {errors.publisherIds && <span className="input-error-message">{errors.publisherIds}</span>}
          </div>

          <div className="form-field">
            <label className="input-label" htmlFor="field-developer-search">Developer</label>
            <div
              className={`search-select multi ${errors.developerIds ? 'error' : ''} ${isDeveloperMenuOpen ? 'open' : ''}`}
              ref={developerMenuRef}
            >
              <button
                type="button"
                id="field-developer-search"
                className="search-select-trigger multi"
                onClick={handleToggleDeveloperMenu}
                disabled={isSubmitting || isLookupLoading}
                aria-expanded={isDeveloperMenuOpen}
                aria-haspopup="listbox"
              >
                <span className={`search-select-trigger-text ${selectedDevelopers.length > 0 ? '' : 'placeholder'}`}>
                  {selectedDevelopers.length > 0
                    ? `${selectedDevelopers.length} developer${selectedDevelopers.length > 1 ? 's' : ''} selected`
                    : 'Select developers'}
                </span>
                <ChevronDown size={16} className="search-select-trigger-icon" />
              </button>

              {isDeveloperMenuOpen && (
                <div className="search-select-menu">
                  <div className="search-select-search">
                    <Search size={14} className="search-select-search-icon" />
                    <input
                      type="text"
                      className="search-select-search-input"
                      value={developerSearchTerm}
                      onChange={(event) => setDeveloperSearchTerm(event.target.value)}
                      placeholder="Search developer..."
                      autoFocus
                    />
                  </div>

                  <div className="search-select-options" role="listbox" aria-multiselectable="true">
                    {filteredDevelopers.map((developer) => {
                      const selected = selectedDeveloperIds.includes(developer.id);
                      return (
                        <button
                          key={developer.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`search-select-option ${selected ? 'selected' : ''}`}
                          onClick={() => handleToggleDeveloper(developer.id)}
                        >
                          <span className="search-select-option-checkbox" aria-hidden="true">
                            {selected && <Check size={12} />}
                          </span>
                          <span>{developer.name}</span>
                        </button>
                      );
                    })}

                    {filteredDevelopers.length === 0 && (
                      <div className="search-select-empty">No developers found.</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedDevelopers.length > 0 ? (
              <div className="selected-tags-chips">
                {selectedDevelopers.map((developer) => (
                  <button
                    key={developer.id}
                    type="button"
                    className="selected-tag-chip"
                    onClick={() => handleRemoveDeveloper(developer.id)}
                    disabled={isSubmitting}
                    title={`Remove ${developer.name}`}
                  >
                    <span>{developer.name}</span>
                    <X size={12} />
                  </button>
                ))}
              </div>
            ) : (
              <span className="input-hint">No developers selected.</span>
            )}
            {errors.developerIds && <span className="input-error-message">{errors.developerIds}</span>}
          </div>

          <div className="form-field">
            <label className="input-label" htmlFor="field-release-date">Release Date <span className="optional-label">(optional)</span></label>
            <input
              id="field-release-date"
              className="form-input"
              type="date"
              name="releaseDate"
              value={formData.releaseDate}
              onChange={handleChange}
              disabled={isSubmitting}
            />
          </div>

          <div className="form-field">
            <label className="input-label" htmlFor="field-platform">Platform</label>
            <input
              id="field-platform"
              className={`form-input ${errors.platform ? 'error' : ''}`}
              type="text"
              name="platform"
              value={formData.platform}
              onChange={handleChange}
              placeholder="Windows, macOS, Linux"
              disabled={isSubmitting}
            />
            {errors.platform && <span className="input-error-message">{errors.platform}</span>}
          </div>
        </div>
      </section>

      {/* System Requirements */}
      <section className="form-card">
        <h3 className="form-card-title">System Requirements</h3>
        <div className="requirements-grid">
          <div className="req-card">
            <h4 className="req-card-title">Minimum</h4>
            <div className="form-grid">
              <div className="form-field">
                <label className="input-label" htmlFor="req-min-os">OS</label>
                <input id="req-min-os" className="form-input" type="text"
                  value={formData.systemRequirements.minimum.os}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'os', e.target.value)}
                  placeholder="Windows 10 64-bit" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-min-proc">Processor</label>
                <input id="req-min-proc" className="form-input" type="text"
                  value={formData.systemRequirements.minimum.processor}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'processor', e.target.value)}
                  placeholder="Intel Core i5-4460" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-min-mem">Memory</label>
                <input id="req-min-mem" className="form-input" type="text"
                  value={formData.systemRequirements.minimum.memory}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'memory', e.target.value)}
                  placeholder="8 GB RAM" maxLength={100} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-min-gfx">Graphics</label>
                <input id="req-min-gfx" className="form-input" type="text"
                  value={formData.systemRequirements.minimum.graphics}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'graphics', e.target.value)}
                  placeholder="NVIDIA GTX 960" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-min-sto">Storage</label>
                <input id="req-min-sto" className="form-input" type="text"
                  value={formData.systemRequirements.minimum.storage}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'storage', e.target.value)}
                  placeholder="50 GB" maxLength={100} disabled={isSubmitting} />
              </div>
              <div className="form-field form-field-full">
                <label className="input-label" htmlFor="req-min-notes">Notes <span className="optional-label">(optional)</span></label>
                <textarea id="req-min-notes" className="form-textarea"
                  value={formData.systemRequirements.minimum.notes}
                  onChange={(e) => handleSystemRequirementChange('minimum', 'notes', e.target.value)}
                  rows={2} maxLength={500} placeholder="Additional notes"
                  disabled={isSubmitting} />
              </div>
            </div>
          </div>

          <div className="req-card">
            <h4 className="req-card-title">Recommended</h4>
            <div className="form-grid">
              <div className="form-field">
                <label className="input-label" htmlFor="req-rec-os">OS</label>
                <input id="req-rec-os" className="form-input" type="text"
                  value={formData.systemRequirements.recommended.os}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'os', e.target.value)}
                  placeholder="Windows 11 64-bit" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-rec-proc">Processor</label>
                <input id="req-rec-proc" className="form-input" type="text"
                  value={formData.systemRequirements.recommended.processor}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'processor', e.target.value)}
                  placeholder="Intel Core i7-9700K" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-rec-mem">Memory</label>
                <input id="req-rec-mem" className="form-input" type="text"
                  value={formData.systemRequirements.recommended.memory}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'memory', e.target.value)}
                  placeholder="16 GB RAM" maxLength={100} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-rec-gfx">Graphics</label>
                <input id="req-rec-gfx" className="form-input" type="text"
                  value={formData.systemRequirements.recommended.graphics}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'graphics', e.target.value)}
                  placeholder="NVIDIA RTX 3060" maxLength={300} disabled={isSubmitting} />
              </div>
              <div className="form-field">
                <label className="input-label" htmlFor="req-rec-sto">Storage</label>
                <input id="req-rec-sto" className="form-input" type="text"
                  value={formData.systemRequirements.recommended.storage}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'storage', e.target.value)}
                  placeholder="60 GB SSD" maxLength={100} disabled={isSubmitting} />
              </div>
              <div className="form-field form-field-full">
                <label className="input-label" htmlFor="req-rec-notes">Notes <span className="optional-label">(optional)</span></label>
                <textarea id="req-rec-notes" className="form-textarea"
                  value={formData.systemRequirements.recommended.notes}
                  onChange={(e) => handleSystemRequirementChange('recommended', 'notes', e.target.value)}
                  rows={2} maxLength={500} placeholder="Additional notes"
                  disabled={isSubmitting} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Actions */}
      <div className="form-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary btn-create-product"
          disabled={isSubmitting}
        >
          {isSubmitting ? 'Saving...' : mode === 'edit' ? 'Save Changes' : 'Create Product'}
        </button>
      </div>
    </form>
  );
};

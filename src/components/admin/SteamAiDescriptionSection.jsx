import { Search, Loader2 } from 'lucide-react';
import { AiDescriptionDraftSection } from './AiDescriptionDraftSection';
import { SteamGameSearchSection } from './SteamGameSearchSection';
import './SteamAiDescriptionSection.css';

/**
 * The merged "Steam Game Search & AI Description" card.
 *
 * ── Why this component exists ───────────────────────────────────────────────
 * The Create Product page and the Edit Product page must show the *same*
 * arrangement, so the arrangement lives here rather than being written
 * twice. The two panels it contains were already separate components; this
 * card gives them one heading, one subtitle and one boundary, without
 * changing either panel's behaviour.
 *
 * ── What this component does NOT do ─────────────────────────────────────────
 * It owns **no** business logic:
 *
 *   * it never calls the backend;
 *   * it never touches the product form;
 *   * it never persists anything.
 *
 * Every value it renders is passed in, and every intent it receives is
 * reported back through a callback. The Steam search, the game selection,
 * the AI generation job and the draft editor all keep their existing
 * owners.
 *
 * ── The two product names ───────────────────────────────────────────────────
 * The page carries **two** product-name inputs, and this card holds the
 * search one:
 *
 *   * `Product Name (Search)` — the query typed into the Steam search.
 *     It belongs to the search, so it is held here and reported upwards as
 *     `onSearchQueryChange`.
 *   * `Product Name (Basic Information)` — the product's actual name.
 *     It belongs to the Basic Information section, which lives *below*
 *     this card.
 *
 * The two are **not** synchronised. The search query is a request term for
 * Steam; the product name is a fact about the product. Typing one never
 * writes into the other, and this component never introduces such a link.
 */

/**
 * The accessible name of the embedded search control.
 *
 * The control carries an icon rather than a visible caption, so the
 * caption has to live in the accessible name instead.
 */
const SEARCH_BUTTON_LABEL = 'Search Steam';

export const SteamAiDescriptionSection = ({
  // ── The Steam search query ────────────────────────────────────────────────
  searchQuery,
  onSearchQueryChange,

  // ── The Steam search ──────────────────────────────────────────────────────
  canSearch,
  isSearching,
  candidates,
  selectedCandidate,
  steamErrorMessage,
  steamEmptyMessage,
  hasSearched,
  onSearch,
  onSelectCandidate,

  // ── The AI panel ──────────────────────────────────────────────────────────
  aiPanelProps,

  // ── The shared busy state ─────────────────────────────────────────────────
  isDisabled = false,

  /**
   * Whether the Steam search results list must be hidden.
   *
   * It is hidden while an AI generation is active, and it is derived from
   * the job lifecycle state by the caller — never from a timeout.
   */
  hideResults = false
}) => {
  /**
   * The query is owned by the parent.
   *
   * The parent holds it in one place, so the field stays controlled and
   * a product switch (the Edit page loading another product) repopulates
   * it through the same path that reset it. No local copy is kept, so
   * the field can never drift out of step with the state that the Steam
   * search actually reads.
   */
  const handleQueryChange = (event) => {
    onSearchQueryChange?.(event.target.value);
  };

  const handleKeyDown = (event) => {
    // The Enter key submits the search, exactly as it did when the
    // search control was a standalone button. The key never submits the
    // surrounding product form.
    if (event.key !== 'Enter') return;

    event.preventDefault();
    if (!canSearch || isDisabled) return;
    onSearch?.();
  };

  const trimmedQuery = typeof searchQuery === 'string' ? searchQuery.trim() : '';

  const isSearchDisabled = !canSearch || isDisabled;

  return (
    <section className="form-card steam-ai-card">
      {/* ── The card heading ──────────────────────────────────────────────── */}
      <div className="steam-ai-header">
        <h3 className="form-card-title steam-ai-title">
          <Search size={15} aria-hidden="true" />
          Steam Game Search &amp; AI Description
        </h3>
      </div>

      {/* ── The search query ──────────────────────────────────────────────── */}
      <div className="form-field form-field-full steam-ai-query-field">
        <label className="input-label" htmlFor="field-steam-search-query">
          Product Name (Search)
        </label>

        {/* The wrapper mirrors the *field's* own state, not the search
            button's. An empty query or a running search disables the
            button only — the field the administrator types into stays
            editable, so it must not be dimmed or given a prohibited
            cursor. */}
        <div className={`steam-search-input-wrap ${isDisabled ? 'is-disabled' : ''}`}>
          <input
            id="field-steam-search-query"
            className="form-input steam-search-input"
            type="text"
            value={searchQuery ?? ''}
            onChange={handleQueryChange}
            onKeyDown={handleKeyDown}
            placeholder="Enter a game name to search Steam"
            disabled={isDisabled}
            autoComplete="off"
          />

          {/* The search control lives *inside* the field. It is borderless
              and has no background of its own, so the field's own border
              is the only border the administrator sees. */}
          <button
            type="button"
            className="steam-search-input-btn"
            onClick={() => {
              if (isSearchDisabled) return;
              onSearch?.();
            }}
            disabled={isSearchDisabled}
            aria-label={SEARCH_BUTTON_LABEL}
            title={SEARCH_BUTTON_LABEL}
          >
            {isSearching ? (
              <Loader2 size={15} className="ai-spin" aria-hidden="true" />
            ) : (
              <Search size={15} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* ── The Steam search panel ───────────────────────────────────────── */}
      <SteamGameSearchSection
        embedded
        productName={trimmedQuery}
        canSearch={canSearch}
        isSearching={isSearching}
        candidates={candidates}
        selectedCandidate={selectedCandidate}
        errorMessage={steamErrorMessage}
        emptyMessage={steamEmptyMessage}
        hasSearched={hasSearched}
        onSearch={onSearch}
        onSelect={onSelectCandidate}
        hideResults={hideResults}
        isDisabled={isDisabled}
      />

      {/* ── The AI panel ──────────────────────────────────────────────────── */}
      <AiDescriptionDraftSection
        embedded
        {...aiPanelProps}
        isDisabled={isDisabled || aiPanelProps?.isDisabled}
      />
    </section>
  );
};

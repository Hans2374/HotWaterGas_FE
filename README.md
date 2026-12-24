# HotWaterGas Frontend (React + Vite)

The React admin and storefront front end for the HotWaterGas e-commerce
platform. It is a Vite project using React 19 with the React Compiler
enabled.

The admin product form includes an **AI description translation**
feature: the administrator picks a Steam game, and the platform
translates that game's English Steam store description into Vietnamese
for review before anything is saved to the product.

---

## Requirements

* **Node.js** `^20.19.0 || >=22.12.0` (the range Vite 8 requires) and the
  npm that ships with it.
* A running **ASP.NET Core 8 backend** (`HotWaterGas_BE`) for every API
  call. The frontend never talks to the Python AI service, to Steam, to
  GroqCloud, or to Ollama directly.

---

## Configuration

The frontend reads configuration from environment variables at build
time. Only one variable is needed:

| Variable | Required | Notes |
| --- | --- | --- |
| `VITE_API_BASE_URL` | yes | Absolute base URL of the .NET backend, e.g. `https://localhost:7140`. **Must not** end with `/api` — the API calls already carry their own `/api/...` prefix. This value is baked into the static bundle at build time, so it must be set for the target backend before `npm run build` and cannot be changed at runtime without rebuilding and redeploying. |

Copy `.env.example` to `.env.local` and adjust the value for your
machine. `.env.local` is git-ignored; `.env.example` is committed and
contains placeholders only.

In development, `vite.config.js` also proxies `/api` to
`https://localhost:7140`, so the app can run on plain HTTP while the
backend runs on HTTPS. `/auth` and `/auth/google/*` are deliberately
**not** proxied — those are frontend routes handled by React Router.

Every API call goes through the shared axios client in
`src/api/axiosClient.js`, which attaches the admin bearer token,
converts PascalCase response keys to camelCase, and performs the
silent token refresh on a 401.

---

## AI description translation

### Architecture

```text
React/Vite Frontend (this project)
        |
        v
ASP.NET Core Backend
        |
        v
FastAPI AI Service
        |
        +------> GroqCloud (production LLM)
        |
        +------> Steam retrieval
```

**The browser only ever calls the .NET backend** (`/api/admin/products/...`
and `/api/admin/ai-generation-jobs/...`). The Python service, GroqCloud,
Steam, and the internal service token are reachable from the backend alone;
the frontend contains no Python route, no Steam URL, no Groq endpoint, and no
Ollama port. Production generation uses **GroqCloud** via the backend and AI
service; local development may instead configure the AI service with Ollama
(see `HotWaterGas_AI/README.md`). No LLM provider is selected or contacted by
the browser.

### Endpoints used

| Route | Purpose |
| --- | --- |
| `POST /api/admin/products/search-steam-games` | Search the Steam Store for candidates matching the product name. |
| `/api/admin/ai-generation-jobs` (create, read, cancel, retry, draft) and the SignalR job notifications | Start and track asynchronous AI description generation and review/save the draft. |

Both routes are admin-only and go through `src/api/axiosClient.js`.

### The flow

1. **Type the product name.** The name is also the Steam search query,
   so it must be present before a search can start.
2. **Search Steam and select a candidate.** The panel deliberately shows
   only the thumbnail, the title and the App ID — never a price, a
   metascore or a platform, and never Steam's `type` field as proof
   that the candidate is a full game. A candidate is a *pointer* to a
   store app, not a verified fact.
3. **Translate.** The backend queues an AI generation job and the Python
   service retrieves the English store description from Steam and translates
   it with the configured provider (GroqCloud in production; optionally local
   Ollama in development). The request body is deliberately minimal —
   `{ productName, steamAppId }` — so a caller cannot smuggle an instruction
   into the source text.
4. **Review.** The panel shows the translated text (editable), the
   warnings **by their stable code**, the description-source metadata
   (which Steam fields were translated, whether the source was
   truncated, whether it carried enough material), the release date,
   the platform list and the Windows/PC requirements.
5. **Apply to Form.** This is explicit and deliberate. It fills the
   form fields only — it never saves, and the product is persisted
   solely by the form's own save action.

### Rules the feature enforces

* **A Steam game selection is required.** Without an App ID there is no
  English source, so there is nothing to translate. The frontend
  rejects the request before it is made, and the backend rejects it too.
* **The Steam App ID is asserted, never inferred.** It is never derived
  from the product name, because an inferred App ID would silently
  attach another game's description to the product.
* **The App ID never reaches the product.** It is transient request
  context and is held outside `formData`, so it can never be written to
  the product payload or the database.
* **A translation is not a fact set.** The description is labelled
  *unverified* by construction — the pipeline translates, it does not
  check — and the panel never labels it verified or fact-checked.
* **Nothing is invented.** An absent, null, empty or "unknown" value
  never overwrites what the administrator has already typed.
* **The platform list is never joined automatically.** The product form
  has a single platform field, so the administrator must explicitly
  choose what to persist. Until they do, the field is left untouched.
* **Generating is not saving.** The translation lives apart from the
  form and reaches it only through an explicit Apply.
* **Regeneration never destroys work.** A failed translation preserves
  the existing draft and the administrator's edits to it, and an edited
  draft is never replaced without a confirmation.
* **Stale responses are discarded.** A slow response for an old product
  name or an old Steam selection can never replace the current draft.

### Module layout

```
src/
├── api/axiosClient.js                       # shared authenticated client
├── components/admin/
│   ├── AiDescriptionDraftSection.jsx        # review panel
│   ├── AiDescriptionDraftSection.css
│   ├── SteamGameSearchSection.jsx           # search-and-select panel
│   └── SteamGameSearchSection.css
├── services/
│   ├── aiDescriptionService.js              # transport only
│   └── steamSearchService.js
└── utils/
    ├── aiDescriptionRequest.js              # request shaping + error mapping
    ├── aiDescriptionMapping.js              # response → form mapping
    ├── aiDescriptionState.js                # pure lifecycle transitions
    ├── steamSearchRequest.js
    └── steamSearchState.js
```

The three `aiDescription*` utility modules are **dependency-free** and
contain only pure functions, so the whole lifecycle can be exercised
offline by the test suite without a bundler, a browser, or a network.
The React components are strictly presentational: they render and report
intent through callbacks, and they never call the backend themselves.

---

## Operational considerations

The frontend is a static SPA (built with `npm run build` and deployed as
static assets); it has no server-side process of its own. Generation latency
and availability are determined by the backend, the AI service, and their
dependencies — see `HotWaterGas_BE/README.md` and `HotWaterGas_AI/README.md`.

* **Cold starts.** On hosting plans that sleep idle web services, the first
  admin request of a session can be slow or fail while the backend and AI
  service wake up. `VITE_API_BASE_URL` is fixed at build time, so if the
  backend address changes the bundle must be rebuilt and redeployed.
* **Timeouts and error messages.** The frontend imposes **no client-side
  timeout** on AI job requests; the backend enforces the deadline and returns
  controlled statuses. Error messages are mapped from HTTP status codes with
  generic fallbacks (for example `502`, `503`, `504`, and network status `0`),
  so a transient cold-start or upstream failure can show a generic "service
  unavailable / took too long / check your backend connection" message rather
  than a provider-specific cause. This is deliberate: upstream details are
  not exposed to the browser.

---

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server. |
| `npm run build` | Build the production bundle into `dist/`. |
| `npm run preview` | Serve the production bundle locally. |
| `npm run lint` | Run ESLint over the project. |
| `npm test` | Run the offline test suite (`node --test`). |

### Tests

```powershell
npm test
```

The suite runs on Node's built-in test runner and needs no browser, no
DOM and no network. The component tests load the real JSX through
Vite's own SSR module loader — the same transformer the production
build uses — so the markup under test is the transformed component
rather than a re-implementation.

| File | Covers |
| --- | --- |
| `tests/aiDescription.test.js` | Request shaping, validation, error classification, response mapping, apply patch. |
| `tests/aiDescriptionLifecycle.test.js` | The pure state transitions of the translation draft. |
| `tests/aiDescriptionSection.test.js` | Rendered output of the review panel. |
| `tests/aiDescriptionRegression.test.js` | Cross-module guarantees, including that the App ID never reaches the product payload. |
| `tests/steamSearch.test.js` | Steam search request and state behaviour. |
| `tests/steamSearchSection.test.js` | Rendered output of the search panel. |

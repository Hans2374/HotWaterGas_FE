import { createContext } from 'react';

/**
 * The AI generation job context — its identity, and the tunables the
 * provider honours.
 *
 * The context object lives in its own module so that
 * `AiJobContext.jsx` exports **only** a component. The
 * `react-refresh` rule requires that, and the split keeps the fast
 * refresh boundary honest: editing the provider does not invalidate the
 * context object's identity.
 */
export const AiJobContext = createContext(null);

/**
 * The debounce window for the draft auto-save, in milliseconds.
 *
 * The save runs 800 ms after the **last** keystroke, so a burst of
 * typing produces exactly one save.
 */
export const AI_JOB_DRAFT_SAVE_DEBOUNCE_MS = 800;

/**
 * The polling interval while a job is active, in milliseconds.
 *
 * ── Two intervals, not one ──────────────────────────────────────────────────
 * The poll is a **safety net**, and a safety net that runs at the same
 * rate whether or not the notification channel is healthy is wasteful.
 * The two rates are:
 *
 *   * `AI_JOB_POLL_INTERVAL_MS` — the hub is **not** connected, so the
 *     poll is the only way the client learns anything at all;
 *   * `AI_JOB_POLL_INTERVAL_CONNECTED_MS` — the hub **is** connected, so
 *     the poll only has to cover the notifications that are *missed*.
 *
 * The connected rate is deliberately much slower. It exists so that a
 * single dropped notification cannot strand the UI forever — it is a
 * backstop, not the primary update path.
 */
export const AI_JOB_POLL_INTERVAL_MS = 5000;

/**
 * The polling interval while a job is active **and** the hub is
 * connected, in milliseconds.
 *
 * This is the **safety-net** interval. The notification channel is the
 * primary path; this interval only guarantees that a missed
 * notification is eventually reconciled through REST.
 */
export const AI_JOB_POLL_INTERVAL_CONNECTED_MS = 30000;

/**
 * The backoff, in milliseconds, for retrying a **failed initial**
 * SignalR connection.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * `withAutomaticReconnect` applies to an **established** connection that
 * subsequently drops. When `connection.start()` itself fails — the
 * server is down, the hub route is briefly unavailable, the TLS
 * handshake fails — there is no established connection to reconnect, so
 * the automatic-reconnect policy never runs. The connection would then
 * stay `Disconnected` for the lifetime of the page.
 *
 * These delays give the initial connection its own bounded retry
 * sequence. The sequence is **bounded**: after the last delay the client
 * stops trying, and the REST polling fallback carries the feature on
 * its own. The delays grow, so a server that is down is not hammered.
 */
export const AI_JOB_INITIAL_CONNECT_RETRY_DELAYS_MS = [
  2000,
  5000,
  10000,
  30000,
  60000
];

/**
 * The maximum number of auto-save attempts after a failure.
 */
export const AI_JOB_DRAFT_SAVE_MAX_ATTEMPTS = 3;

/**
 * The delay between the auto-save retries, in milliseconds.
 */
export const AI_JOB_DRAFT_SAVE_RETRY_DELAY_MS = 2000;

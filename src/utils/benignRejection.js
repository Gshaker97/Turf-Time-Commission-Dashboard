// ============================================================
// Unhandled rejections that are NOT errors.
//
// `main.jsx` reports every unhandled promise rejection to `client_errors`, and
// the Watchdog warns on anything that lands there. That is right for real
// faults and wrong for one case: a STOLEN AUTH LOCK.
//
// Supabase serialises token refreshes behind a Web Locks lock and deliberately
// STEALS one that looks stuck, to recover from an orphaned holder. The browser
// then rejects whoever was holding it. Nothing is lost — the winning refresh
// completes and the read retries — and a refresh that genuinely fails raises
// the "session expired" banner instead. So the recovery was being filed as a
// frontend error, hourly.
//
// TWO WORDINGS, because which one you get depends on the auth-js version and
// which branch of its lock handling the rejection takes:
//   • the browser's own DOMException, raw;
//   • the typed error newer auth-js converts it to.
//
// MATCHED NARROWLY, on purpose. Do not widen this to "anything mentioning a
// lock" — a real deadlock or a failure in our own code must still report. This
// is a named exception for one known-benign recovery, not a mute button.
// ============================================================
const STOLEN_AUTH_LOCK =
  /Lock broken by another request with the 'steal' option|was released because another request stole it/i

export function isBenignRejection(message) {
  return STOLEN_AUTH_LOCK.test(String(message ?? ''))
}
